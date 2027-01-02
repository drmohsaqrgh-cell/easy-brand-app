// جرد قريب الصلاحية (Near Expiry Stock Taking — Firestore collection ne_stock/{branch}).
// One document per branch (`ne_stock/{branch}`) holds a map `items` keyed by `<safeCode>__<YYYY-MM>`:
//   - Only 1 Firestore read when a branch opens the screen (5 reads for management) — saves >99% reads.
//   - Natural duplicate prevention per (branch, item code, expiry month YYYY-MM).
//   - Concurrent edits to different items in the same branch merge safely via setDoc({merge:true}) / updateDoc(deleteField).
// Demo mode (?demo=1) keeps branch inventories in this browser only (localStorage eb_demo_ne_stock).
import { auth, db, fs } from "./common.js";
import { cleanName } from "./item-name.js";
import { onSnapshot, deleteField } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const safeSeg = s => String(s || "").trim().replace(/[^\u0600-\u06FFa-zA-Z0-9_-]/g, "_").slice(0, 40) || "x";

export const neKey = (code, exp) =>
  String(code || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_") + "__" + String(exp || "").trim();

export const srevKey = (day, code, ph) =>
  String(day || "").trim().replace(/[^0-9-]/g, "")
  + "__" + String(code || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_")
  + (ph ? "__p_" + safeSeg(ph) : "");

export const phmKey = (ym, ph) =>
  String(ym || "").trim().replace(/[^0-9-]/g, "") + "__" + safeSeg(ph);

export const trOutKey = (vNo, code) =>
  "tro__" + safeSeg(vNo) + "__" + String(code || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");

export const trInKey = (fromBr, vNo, code, exp) =>
  "tri__" + safeSeg(fromBr) + "__" + safeSeg(vNo) + "__" + String(code || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_") + "__" + String(exp || "").trim().replace(/[^0-9-]/g, "");

export const trInChkKey = (fromBr, vNo, code) =>
  "tric__" + safeSeg(fromBr) + "__" + safeSeg(vNo) + "__" + String(code || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");

export const histCodeKey = code =>
  String(code || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "x";

const rq2 = v => Math.round(Number(v) * 100) / 100;
const toMs = t => (t && t.toMillis ? t.toMillis() : typeof t === "number" ? t : null);

function mergeBatches(prev, add) {
  const m = new Map();
  for (const b of [...(Array.isArray(prev) ? prev : []), ...(Array.isArray(add) ? add : [])]) {
    if (!b || !b.exp) continue;
    const q = rq2(b.qty || 0);
    if (!(q > 0)) continue;
    m.set(String(b.exp), rq2((m.get(String(b.exp)) || 0) + q));
  }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([exp, qty]) => ({ exp, qty }));
}

function unpackSrev(data) {
  const raw = (data && data.srev && typeof data.srev === "object") ? data.srev : {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== "object" || !v.day || !v.code) continue;
    const kind = v.kind === "tro" ? "tro" : v.kind === "tri" ? "tri" : v.kind === "tric" ? "tric" : "sale";
    const row = {
      id: k,
      kind,
      day: String(v.day),
      code: String(v.code),
      name: cleanName(v.name || v.code),
      reviewed: rq2(v.reviewed || 0),
      ded: rq2(v.ded || 0),
      far: rq2(v.far || 0),
      ph: String(v.ph || ""),
      byName: String(v.byName || ""),
      at: toMs(v.at),
    };
    if (kind === "tro") {
      row.no = String(v.no || "");
      row.to = String(v.to || "");
      row.toBr = !!v.toBr;
      row.bc = String(v.bc || "");
      row.cat = String(v.cat || "");
      row.qty = rq2(v.qty || 0);
      row.batches = mergeBatches(v.batches, []);
    } else if (kind === "tri" || kind === "tric") {
      row.from = String(v.from || "");
      row.no = String(v.no || "");
      row.exp = String(v.exp || "");
      row.confirmed = rq2(v.confirmed || 0);
      row.accepted = rq2(v.accepted || 0);
      row.ignored = rq2(v.ignored || 0);
    }
    out[k] = row;
  }
  return out;
}

function unpackHist(data) {
  const raw = (data && data.hist && typeof data.hist === "object") ? data.hist : {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== "object" || !v.code) continue;
    const exps = {};
    if (v.exps && typeof v.exps === "object") {
      for (const [ym, q] of Object.entries(v.exps)) {
        if (/^\d{4}-(0[1-9]|1[0-2])$/.test(ym) && Number(q) > 0) exps[ym] = rq2(q);
      }
    }
    const vals = Object.entries(exps).sort((a, b) => a[0].localeCompare(b[0]));
    if (!vals.length) continue;
    out[k] = {
      id: k,
      code: String(v.code),
      name: cleanName(v.name || v.code),
      bc: String(v.bc || ""),
      cat: String(v.cat || ""),
      exps,
      cnt: vals.length,
      totQty: rq2(vals.reduce((a, [, q]) => a + q, 0)),
      sold: rq2(v.sold || 0),
      wh: rq2(v.wh || 0),
      trOut: rq2(v.trOut || 0),
      del: rq2(v.del || 0),
      firstAt: toMs(v.firstAt) || toMs(v.lastAt) || 0,
      lastAt: toMs(v.lastAt) || 0,
      lastExp: vals[vals.length - 1][0],
    };
  }
  return out;
}

function mergeHistRec(prev, entry) {
  const exps = { ...((prev && prev.exps && typeof prev.exps === "object") ? prev.exps : {}) };
  if (entry.exp && /^\d{4}-(0[1-9]|1[0-2])$/.test(entry.exp) && Number(entry.qty) > 0) {
    exps[entry.exp] = rq2(Math.max(rq2(exps[entry.exp] || 0), rq2(entry.qty)));
  }
  const at = entry.upd || entry.at || Date.now();
  return {
    code: entry.code,
    name: entry.name || (prev && prev.name) || entry.code,
    bc: entry.bc || (prev && prev.bc) || "",
    cat: entry.cat || (prev && prev.cat) || "",
    exps,
    sold: rq2((prev && prev.sold) || 0),
    wh: rq2((prev && prev.wh) || 0),
    trOut: rq2((prev && prev.trOut) || 0),
    del: rq2((prev && prev.del) || 0),
    firstAt: (prev && prev.firstAt) ? Math.min(prev.firstAt, at) : at,
    lastAt: Math.max((prev && prev.lastAt) || 0, at),
    lastExp: entry.exp || (prev && prev.lastExp) || "",
  };
}

function cloneHistRec(rec) {
  return rec ? { ...rec, exps: { ...(rec.exps || {}) } } : null;
}

function addHistOutcome(prev, info, field, qty, batches) {
  const exps = { ...((prev && prev.exps && typeof prev.exps === "object") ? prev.exps : {}) };
  for (const b of (Array.isArray(batches) ? batches : [])) {
    if (b && b.exp && /^\d{4}-(0[1-9]|1[0-2])$/.test(b.exp) && Number(b.qty) > 0) {
      exps[b.exp] = rq2(Math.max(rq2(exps[b.exp] || 0), rq2(b.qty)));
    }
  }
  if (info && info.exp && /^\d{4}-(0[1-9]|1[0-2])$/.test(info.exp) && Number(info.qty) > 0) {
    exps[info.exp] = rq2(Math.max(rq2(exps[info.exp] || 0), rq2(info.qty)));
  }
  const at = Date.now();
  const keys = Object.keys(exps).sort();
  const out = {
    code: String((info && info.code) || (prev && prev.code) || ""),
    name: (info && info.name) || (prev && prev.name) || String((info && info.code) || ""),
    bc: (info && info.bc) || (prev && prev.bc) || "",
    cat: (info && info.cat) || (prev && prev.cat) || "",
    exps,
    sold: rq2((prev && prev.sold) || 0),
    wh: rq2((prev && prev.wh) || 0),
    trOut: rq2((prev && prev.trOut) || 0),
    del: rq2((prev && prev.del) || 0),
    firstAt: (prev && prev.firstAt) ? Math.min(prev.firstAt, at) : at,
    lastAt: Math.max((prev && prev.lastAt) || 0, at),
    lastExp: (prev && prev.lastExp) || (info && info.exp) || (keys.length ? keys[keys.length - 1] : ""),
  };
  if (field && Number(qty) > 0) out[field] = rq2((out[field] || 0) + rq2(qty));
  return out;
}

function unpackPhm(data) {
  const raw = (data && data.phm && typeof data.phm === "object") ? data.phm : {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== "object" || !v.ym || !v.ph) continue;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(v.ym))) continue;
    out[k] = {
      id: k,
      ym: String(v.ym),
      ph: String(v.ph),
      nearQty: rq2(v.nearQty || 0),
      nearVal: rq2(v.nearVal || 0),
      nearCnt: Math.max(0, Math.round(Number(v.nearCnt || 0))),
      farQty: rq2(v.farQty || 0),
      farCnt: Math.max(0, Math.round(Number(v.farCnt || 0))),
      upd: toMs(v.upd) || 0,
    };
  }
  return out;
}

function clonePhmRec(rec) {
  return rec ? { ...rec } : null;
}

function addPhmRecord(prev, ym, ph, dedQty, farQty, unitPrice) {
  const dq = rq2(Math.max(0, Number(dedQty) || 0));
  const fq = rq2(Math.max(0, Number(farQty) || 0));
  const up = Math.max(0, Number(unitPrice) || 0);
  return {
    ym: String(ym).slice(0, 7),
    ph: String(ph).trim().slice(0, 80),
    nearQty: rq2(((prev && prev.nearQty) || 0) + dq),
    nearVal: rq2(((prev && prev.nearVal) || 0) + rq2(dq * up)),
    nearCnt: Math.max(0, Math.round(Number((prev && prev.nearCnt) || 0))) + (dq > 0 ? 1 : 0),
    farQty: rq2(((prev && prev.farQty) || 0) + fq),
    farCnt: Math.max(0, Math.round(Number((prev && prev.farCnt) || 0))) + (fq > 0 ? 1 : 0),
    upd: Date.now(),
  };
}

function pruneCutoffDay(baseDay, daysBack = 14) {
  let d = new Date();
  if (/^\d{4}-\d{2}-\d{2}$/.test(baseDay || "")) {
    const [y, m, dd] = baseDay.split("-").map(Number);
    const bd = new Date(y, m - 1, dd);
    if (bd < d) d = bd;
  }
  d.setDate(d.getDate() - daysBack);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function computeFefoDeduction(itemsMap, code, dedQty, preferId) {
  const matches = Object.entries(itemsMap || {})
    .filter(([, v]) => v && String(v.code) === String(code) && Number(v.qty) > 0)
    .sort((a, b) => {
      if (preferId && a[0] === preferId) return -1;
      if (preferId && b[0] === preferId) return 1;
      return String(a[1].exp || "").localeCompare(String(b[1].exp || ""));
    });
  let rem = rq2(dedQty);
  const changed = {}, prevItems = {}, dedBatches = [];
  let actualDed = 0;
  for (const [k, v] of matches) {
    if (!(rem > 0.005)) break;
    const cur = rq2(v.qty);
    const take = rq2(Math.min(cur, rem));
    if (!(take > 0)) continue;
    prevItems[k] = { ...v };
    const left = rq2(cur - take);
    changed[k] = left > 0.005 ? { ...v, qty: left, upd: Date.now() } : null;
    if (v.exp) dedBatches.push({ exp: String(v.exp), qty: take });
    rem = rq2(rem - take);
    actualDed = rq2(actualDed + take);
  }
  let remNeLeft = 0;
  for (const [k, v] of matches) {
    if (k in changed) { if (changed[k]) remNeLeft = rq2(remNeLeft + rq2(changed[k].qty)); }
    else remNeLeft = rq2(remNeLeft + rq2(v.qty));
  }
  return { changed, prevItems, actualDed, dedBatches: mergeBatches(dedBatches, []), remNeLeft };
}

function unpackBranchDoc(branch, data) {
  const items = (data && data.items && typeof data.items === "object") ? data.items : {};
  const out = [];
  for (const [k, v] of Object.entries(items)) {
    if (!v || typeof v !== "object" || !v.code || !v.exp) continue;
    const qty = Number(v.qty);
    if (!(qty > 0)) continue;
    out.push({
      id: k,
      br: branch,
      code: String(v.code),
      name: cleanName(v.name || v.code),
      bc: String(v.bc || ""),
      cat: String(v.cat || ""),
      exp: String(v.exp), // canonical YYYY-MM
      qty,
      note: String(v.note || ""),
      by: String(v.by || ""),
      byName: String(v.byName || ""),
      at: toMs(v.at),
      upd: toMs(v.upd),
    });
  }
  return out;
}

function cleanEntry(d, uid) {
  const exp = String(d.exp || "").trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(exp)) throw new Error("invalid exp");
  const qty = Math.round(Number(d.qty) * 100) / 100;
  if (!(isFinite(qty) && qty > 0 && qty <= 100000)) throw new Error("invalid qty");
  const now = Date.now();
  return {
    code: String(d.code || "").trim().slice(0, 40),
    name: String(d.name || d.code || "").trim().slice(0, 200),
    bc: String(d.bc || "").trim().slice(0, 40),
    cat: String(d.cat || "").trim().slice(0, 40),
    exp,
    qty,
    note: String(d.note || "").trim().slice(0, 300),
    by: String(d.by || uid || "").slice(0, 80),
    byName: String(d.byName || "").trim().slice(0, 80),
    at: typeof d.at === "number" && d.at > 0 ? d.at : now,
    upd: now,
  };
}

// ---------- demo: this browser only (seeded with realistic sample entries on first visit) ----------
const DK = "eb_demo_ne_stock";
const demoUid = () => { try { return sessionStorage.getItem("eb_demo_user") || "demo"; } catch (e) { return "demo"; } };
const ymOff = m => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + m);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

function dSeed() {
  const now = Date.now();
  const mk = (br, code, name, bc, cat, mOff, qty, note, byName) => {
    const exp = ymOff(mOff);
    return [br, neKey(code, exp), { code, name, bc, cat, exp, qty, note, by: "demo", byName, at: now - 3 * 86400000 - Math.abs(mOff) * 36e5, upd: now }];
  };
  const rows = [
    mk("الزاهر", "9999999", "DEMO PANADOL-LIKE EXTRA 24 TAB", "6280000099999", "دواء", 1, 2, "رف 3", "فرع الزاهر"),
    mk("الزاهر", "9999999", "DEMO PANADOL-LIKE EXTRA 24 TAB", "6280000099999", "دواء", 2, 4, "تاريخ تاني مختلف", "فرع الزاهر"),
    mk("الزاهر", "9000098", "DEMO BROno 5 MG 60 GEL", "6281000000518", "دواء", 3, 1, "", "فرع الزاهر"),
    mk("الزاهر", "9001099", "DEMO SOde 60 CAP", "6281000005809", "مستلزمات", 2, 3, "", "فرع الزاهر"),
    mk("الزاهر", "9000014", "DEMO CIri 10 CAP", "6281000000074", "حليب", 4, 2, "قريب صلاحية", "فرع الزاهر"),
    mk("جعرانة", "9000063", "DEMO TOso 500 MG 30 CAP", "6281000000333", "دواء", 1, 3, "", "فرع جعرانة"),
    mk("الشرايع", "9000049", "DEMO DEpen 250 MG 10 SYRUP", "6281000000259", "دواء", 2, 2, "", "فرع الشرايع"),
    mk("العمرة", "9000028", "DEMO DEtra 100 MG 30 DROPS", "6281000000148", "شركات", 3, 5, "", "فرع العمرة"),
    mk("بطحاء", "9000084", "DEMO MOmo 1 G 10 DROPS", "6281000000444", "شركات", 1, 2, "", "فرع بطحاء"),
  ];
  const map = {};
  for (const [br, k, v] of rows) {
    if (!map[br]) map[br] = { items: {}, hist: {}, upd: now };
    map[br].items[k] = v;
    const hk = histCodeKey(v.code);
    map[br].hist[hk] = mergeHistRec(map[br].hist[hk], v);
  }
  // Sample cleared historical records so History tab shows sold, repeat & warehouse-return loss cases in demo
  const pastYm1 = ymOff(-1), pastYm2 = ymOff(-2);
  if (map["الزاهر"]) {
    map["الزاهر"].hist[histCodeKey("9000049")] = {
      code: "9000049", name: "DEMO DEpen 250 MG 10 SYRUP", bc: "6281000000259", cat: "دواء",
      exps: { [pastYm2]: 3, [pastYm1]: 2 }, sold: 5, wh: 0, trOut: 0, del: 0,
      firstAt: now - 45 * 86400000, lastAt: now - 12 * 86400000, lastExp: pastYm1,
    };
  }
  if (map["جعرانة"]) {
    map["جعرانة"].hist[histCodeKey("9999999")] = {
      code: "9999999", name: "DEMO PANADOL-LIKE EXTRA 24 TAB", bc: "6280000099999", cat: "دواء",
      exps: { [pastYm1]: 3 }, sold: 0, wh: 3, trOut: 0, del: 0,
      firstAt: now - 25 * 86400000, lastAt: now - 18 * 86400000, lastExp: pastYm1,
    };
  }
  if (map["العمرة"]) {
    map["العمرة"].hist[histCodeKey("9000021")] = {
      code: "9000021", name: "DEMO AMox 500 MG 20 CAP", bc: "6281000000111", cat: "دواء",
      exps: { [pastYm2]: 2 }, sold: 0, wh: 2, trOut: 0, del: 0,
      firstAt: now - 55 * 86400000, lastAt: now - 30 * 86400000, lastExp: pastYm2,
    };
  }
  seedDemoPhm(map, now);
  try { localStorage.setItem(DK, JSON.stringify(map)); } catch (e) {}
  return map;
}

function seedDemoPhm(map, now) {
  const curYm = ymOff(0), pastYm1 = ymOff(-1);
  const seedPhm = [
    ["الزاهر", curYm, "صيدلي 1-1 (تجريبي)", 14, 980, 9, 1, 1],
    ["الزاهر", curYm, "صيدلي 1-2 (تجريبي)", 8, 540, 6, 2, 2],
    ["الزاهر", curYm, "صيدلي 1-3 (تجريبي)", 3, 195, 2, 4, 3],
    ["الزاهر", pastYm1, "صيدلي 1-1 (تجريبي)", 11, 740, 8, 1, 1],
    ["الزاهر", pastYm1, "صيدلي 1-2 (تجريبي)", 9, 610, 6, 1, 1],
    ["جعرانة", curYm, "صيدلي 2-1 (تجريبي)", 10, 670, 7, 1, 1],
    ["جعرانة", curYm, "صيدلي 2-2 (تجريبي)", 4, 290, 3, 3, 2],
    ["الشرايع", curYm, "صيدلي 3-1 (تجريبي)", 12, 860, 8, 0, 0],
    ["الشرايع", curYm, "صيدلي 3-2 (تجريبي)", 5, 320, 4, 2, 2],
    ["العمرة", curYm, "صيدلي 4-1 (تجريبي)", 7, 450, 5, 1, 1],
    ["بطحاء", curYm, "صيدلي 5-1 (تجريبي)", 9, 590, 6, 1, 1],
  ];
  for (const [br, ym, ph, nearQty, nearVal, nearCnt, farQty, farCnt] of seedPhm) {
    if (!map[br]) map[br] = { items: {}, srev: {}, hist: {}, phm: {}, upd: now };
    if (!map[br].phm) map[br].phm = {};
    map[br].phm[phmKey(ym, ph)] = { ym, ph, nearQty, nearVal, nearCnt, farQty, farCnt, upd: now - 3600000 };
  }
}

function dLoad() {
  try {
    const raw = localStorage.getItem(DK);
    if (raw) {
      const m = JSON.parse(raw) || {};
      const hasPhm = Object.values(m).some(d => d && d.phm && Object.keys(d.phm).length);
      if (!hasPhm && Object.keys(m).length) {
        seedDemoPhm(m, Date.now());
        try { localStorage.setItem(DK, JSON.stringify(m)); } catch (e) {}
      }
      return m;
    }
  } catch (e) {}
  return dSeed();
}
function dSave(m) {
  try { localStorage.setItem(DK, JSON.stringify(m)); } catch (e) {}
  dispatchEvent(new Event("eb_ne_stock"));
}

const DEMO = {
  neKey,
  srevKey,
  phmKey,
  trOutKey,
  trInKey,
  trInChkKey,
  histCodeKey,
  watch(scope, cb) {
    const go = () => {
      const m = dLoad(), out = [], srev = {}, hist = {}, phm = {};
      for (const [br, doc] of Object.entries(m)) {
        if (scope !== "all" && br !== scope) continue;
        out.push(...unpackBranchDoc(br, doc));
        srev[br] = unpackSrev(doc);
        hist[br] = unpackHist(doc);
        phm[br] = unpackPhm(doc);
      }
      cb(out, srev, hist, phm);
    };
    addEventListener("eb_ne_stock", go);
    addEventListener("storage", go);
    setTimeout(go);
    return () => { removeEventListener("eb_ne_stock", go); removeEventListener("storage", go); };
  },
  async getAllOnce() {
    const m = dLoad(), out = [];
    for (const [br, doc] of Object.entries(m)) out.push(...unpackBranchDoc(br, doc));
    return out;
  },
  async upsert(br, d) {
    const m = dLoad();
    const entry = cleanEntry(d, demoUid());
    const k = neKey(entry.code, entry.exp);
    const hk = histCodeKey(entry.code);
    if (!m[br]) m[br] = { items: {}, srev: {}, hist: {}, upd: Date.now() };
    if (!m[br].items) m[br].items = {};
    if (!m[br].hist) m[br].hist = {};
    m[br].items[k] = entry;
    m[br].hist[hk] = mergeHistRec(m[br].hist[hk], entry);
    m[br].upd = Date.now();
    dSave(m);
    return k;
  },
  async remove(br, key) {
    const m = dLoad();
    if (m[br] && m[br].items && key in m[br].items) {
      const cur = m[br].items[key];
      if (!m[br].hist) m[br].hist = {};
      if (cur && cur.code) {
        const hk = histCodeKey(cur.code);
        m[br].hist[hk] = addHistOutcome(m[br].hist[hk], cur, "del", cur.qty);
      }
      delete m[br].items[key];
      m[br].upd = Date.now();
      dSave(m);
    }
  },
  async reviewSale(br, { day, code, name, sold, dedQty = 0, farQty = 0, batchId = "", byName = "", ph = "", unitPrice = 0 }) {
    const m = dLoad();
    if (!m[br]) m[br] = { items: {}, srev: {}, hist: {}, phm: {}, upd: Date.now() };
    if (!m[br].items) m[br].items = {};
    if (!m[br].srev) m[br].srev = {};
    if (!m[br].hist) m[br].hist = {};
    if (!m[br].phm) m[br].phm = {};
    const phClean = String(ph || "").trim().slice(0, 80);
    const sk = srevKey(day, code, phClean);
    const prevSrev = m[br].srev[sk] ? { ...m[br].srev[sk] } : null;
    const { changed, prevItems, actualDed, dedBatches } = dedQty > 0
      ? computeFefoDeduction(m[br].items, code, dedQty, batchId)
      : { changed: {}, prevItems: {}, actualDed: 0, dedBatches: [] };
    for (const [k, v] of Object.entries(changed)) {
      if (v === null) delete m[br].items[k];
      else m[br].items[k] = v;
    }
    let prevHist = null;
    if (actualDed > 0) {
      const hk = histCodeKey(code);
      prevHist = { key: hk, val: cloneHistRec(m[br].hist[hk]) };
      const samplePrev = Object.values(prevItems)[0] || { code, name };
      m[br].hist[hk] = addHistOutcome(m[br].hist[hk], { code, name: name || samplePrev.name, bc: samplePrev.bc || "", cat: samplePrev.cat || "" }, "sold", actualDed, dedBatches);
    }
    let prevPhm = null;
    const ym = String(day || "").slice(0, 7);
    if (phClean && /^\d{4}-(0[1-9]|1[0-2])$/.test(ym) && (actualDed > 0 || rq2(farQty) > 0)) {
      const pk = phmKey(ym, phClean);
      prevPhm = { key: pk, val: clonePhmRec(m[br].phm[pk]) };
      m[br].phm[pk] = addPhmRecord(m[br].phm[pk], ym, phClean, actualDed, farQty, unitPrice);
    }
    const baseRev = prevSrev ? rq2(prevSrev.reviewed || 0) : 0;
    const nextReviewed = rq2(Math.max(baseRev + actualDed + rq2(farQty), rq2(sold)));
    m[br].srev[sk] = {
      day: String(day).slice(0, 10),
      code: String(code).slice(0, 40),
      name: String(name || code).slice(0, 200),
      ph: phClean,
      reviewed: nextReviewed,
      ded: rq2((prevSrev ? prevSrev.ded || 0 : 0) + actualDed),
      far: rq2((prevSrev ? prevSrev.far || 0 : 0) + rq2(farQty)),
      byName: String(byName || "").slice(0, 80),
      at: Date.now(),
    };
    const cutSale = pruneCutoffDay(day, 14), cutTr = pruneCutoffDay(day, 45);
    for (const [k, v] of Object.entries(m[br].srev)) {
      if (k === sk || !v || !v.day) continue;
      const c = (v.kind === "tro" || v.kind === "tri" || v.kind === "tric") ? cutTr : cutSale;
      if (v.day < c) delete m[br].srev[k];
    }
    m[br].upd = Date.now();
    dSave(m);
    return { sk, prevItems, prevSrev, prevHist, prevPhm, actualDed };
  },
  async reviewTransferOut(br, { no, day, to, toBr = false, code, name, bc = "", cat = "", qty, dedQty = 0, farQty = 0, batchId = "", byName = "" }) {
    const m = dLoad();
    if (!m[br]) m[br] = { items: {}, srev: {}, hist: {}, upd: Date.now() };
    if (!m[br].items) m[br].items = {};
    if (!m[br].srev) m[br].srev = {};
    if (!m[br].hist) m[br].hist = {};
    const sk = trOutKey(no, code);
    const prevSrev = m[br].srev[sk] ? { ...m[br].srev[sk] } : null;
    const { changed, prevItems, actualDed, dedBatches, remNeLeft } = dedQty > 0
      ? computeFefoDeduction(m[br].items, code, dedQty, batchId)
      : { changed: {}, prevItems: {}, actualDed: 0, dedBatches: [], remNeLeft: 1 };
    for (const [k, v] of Object.entries(changed)) {
      if (v === null) delete m[br].items[k];
      else m[br].items[k] = v;
    }
    let prevHist = null;
    if (actualDed > 0) {
      const hk = histCodeKey(code);
      prevHist = { key: hk, val: cloneHistRec(m[br].hist[hk]) };
      const samplePrev = Object.values(prevItems)[0] || { code, name, bc, cat };
      m[br].hist[hk] = addHistOutcome(m[br].hist[hk], { code, name: name || samplePrev.name, bc: bc || samplePrev.bc || "", cat: cat || samplePrev.cat || "" }, toBr ? "trOut" : "wh", actualDed, dedBatches);
    }
    const baseRev = prevSrev ? rq2(prevSrev.reviewed || 0) : 0;
    let addFar = rq2(farQty);
    let nextReviewed = rq2(baseRev + actualDed + addFar);
    const totQty = rq2(qty);
    // If branch ran out of all near-expiry stock for this item, close remaining transfer qty as far automatically
    if (dedQty > 0 && !(remNeLeft > 0.005) && nextReviewed < totQty) {
      addFar = rq2(addFar + (totQty - nextReviewed));
      nextReviewed = totQty;
    }
    if (nextReviewed > totQty) nextReviewed = totQty;
    m[br].srev[sk] = {
      kind: "tro",
      day: String(day).slice(0, 10),
      no: String(no || "").slice(0, 40),
      to: String(to || "").slice(0, 80),
      toBr: !!toBr,
      code: String(code).slice(0, 40),
      name: String(name || code).slice(0, 200),
      bc: String(bc || "").slice(0, 40),
      cat: String(cat || "").slice(0, 40),
      qty: totQty,
      reviewed: nextReviewed,
      ded: rq2((prevSrev ? prevSrev.ded || 0 : 0) + actualDed),
      far: rq2((prevSrev ? prevSrev.far || 0 : 0) + addFar),
      batches: mergeBatches(prevSrev ? prevSrev.batches : [], dedBatches),
      byName: String(byName || "").slice(0, 80),
      at: Date.now(),
    };
    const cutSale = pruneCutoffDay(day, 14), cutTr = pruneCutoffDay(day, 45);
    for (const [k, v] of Object.entries(m[br].srev)) {
      if (k === sk || !v || !v.day) continue;
      const c = (v.kind === "tro" || v.kind === "tri" || v.kind === "tric") ? cutTr : cutSale;
      if (v.day < c) delete m[br].srev[k];
    }
    m[br].upd = Date.now();
    dSave(m);
    return { sk, prevItems, prevSrev, prevHist, actualDed, dedBatches, autoFar: addFar, remUnrev: rq2(Math.max(0, totQty - nextReviewed)) };
  },
  async confirmTransferIn(br, { from, no, day, code, name, bc = "", cat = "", exp = "", sentQty, acceptQty = 0, byName = "", isCheck = false }) {
    const m = dLoad();
    if (!m[br]) m[br] = { items: {}, srev: {}, hist: {}, upd: Date.now() };
    if (!m[br].items) m[br].items = {};
    if (!m[br].srev) m[br].srev = {};
    if (!m[br].hist) m[br].hist = {};
    const sk = isCheck ? trInChkKey(from, no, code) : trInKey(from, no, code, exp);
    const prevSrev = m[br].srev[sk] ? { ...m[br].srev[sk] } : null;
    const prevConf = prevSrev ? rq2(prevSrev.confirmed || 0) : 0;
    const unconf = rq2(Math.max(0, rq2(sentQty) - prevConf));
    const acc = rq2(Math.max(0, acceptQty));
    const ign = rq2(Math.max(0, unconf - acc));
    const prevItems = {};
    let prevHist = null;
    if (acc > 0) {
      const ik = neKey(code, exp);
      const cur = m[br].items[ik];
      prevItems[ik] = cur ? { ...cur } : null;
      const nextQty = rq2((cur ? Number(cur.qty) || 0 : 0) + acc);
      const nt = cur && cur.note ? cur.note : `محوّل من ${from}${no ? " (#" + no + ")" : ""}`;
      const entry = cleanEntry({
        code, name, bc: (cur && cur.bc) || bc, cat: (cur && cur.cat) || cat,
        exp, qty: nextQty, note: nt, by: cur ? cur.by : demoUid(),
        byName: cur ? cur.byName : byName, at: cur ? cur.at : Date.now(),
      }, demoUid());
      m[br].items[ik] = entry;
      const hk = histCodeKey(entry.code);
      prevHist = { key: hk, val: cloneHistRec(m[br].hist[hk]) };
      m[br].hist[hk] = mergeHistRec(m[br].hist[hk], entry);
    }
    m[br].srev[sk] = {
      kind: isCheck ? "tric" : "tri",
      day: String(day).slice(0, 10),
      from: String(from || "").slice(0, 80),
      no: String(no || "").slice(0, 40),
      code: String(code).slice(0, 40),
      name: String(name || code).slice(0, 200),
      exp: String(exp || "").slice(0, 10),
      confirmed: rq2(Math.max(prevConf + unconf, rq2(sentQty))),
      accepted: rq2((prevSrev ? prevSrev.accepted || 0 : 0) + acc),
      ignored: rq2((prevSrev ? prevSrev.ignored || 0 : 0) + ign),
      byName: String(byName || "").slice(0, 80),
      at: Date.now(),
    };
    const cutSale = pruneCutoffDay(day, 14), cutTr = pruneCutoffDay(day, 45);
    for (const [k, v] of Object.entries(m[br].srev)) {
      if (k === sk || !v || !v.day) continue;
      const c = (v.kind === "tro" || v.kind === "tri" || v.kind === "tric") ? cutTr : cutSale;
      if (v.day < c) delete m[br].srev[k];
    }
    m[br].upd = Date.now();
    dSave(m);
    return { sk, prevItems, prevSrev, prevHist, accepted: acc };
  },
  async restoreReview(br, snap) {
    if (!snap) return;
    const m = dLoad();
    if (!m[br]) m[br] = { items: {}, srev: {}, hist: {}, upd: Date.now() };
    if (!m[br].items) m[br].items = {};
    if (!m[br].srev) m[br].srev = {};
    if (!m[br].hist) m[br].hist = {};
    for (const [k, v] of Object.entries(snap.prevItems || {})) {
      if (v === null) delete m[br].items[k];
      else m[br].items[k] = v;
    }
    if (snap.prevSrev) m[br].srev[snap.sk] = snap.prevSrev;
    else delete m[br].srev[snap.sk];
    if (snap.prevHist && snap.prevHist.key) {
      if (snap.prevHist.val === null) delete m[br].hist[snap.prevHist.key];
      else m[br].hist[snap.prevHist.key] = snap.prevHist.val;
    }
    if (snap.prevPhm && snap.prevPhm.key) {
      if (!m[br].phm) m[br].phm = {};
      if (snap.prevPhm.val === null) delete m[br].phm[snap.prevPhm.key];
      else m[br].phm[snap.prevPhm.key] = snap.prevPhm.val;
    }
    m[br].upd = Date.now();
    dSave(m);
  },
};

// ---------- live: Firestore ne_stock/{branch} ----------
const LIVE = {
  neKey,
  srevKey,
  phmKey,
  trOutKey,
  trInKey,
  trInChkKey,
  histCodeKey,
  watch(scope, cb, onErr) {
    if (scope === "all") {
      return onSnapshot(fs.collection(db, "ne_stock"), snap => {
        const out = [], srev = {}, hist = {}, phm = {};
        snap.forEach(d => {
          const data = d.data();
          out.push(...unpackBranchDoc(d.id, data));
          srev[d.id] = unpackSrev(data);
          hist[d.id] = unpackHist(data);
          phm[d.id] = unpackPhm(data);
        });
        cb(out, srev, hist, phm);
      }, e => onErr && onErr(e));
    }
    return onSnapshot(fs.doc(db, "ne_stock", scope), snap => {
      const data = snap.exists() ? snap.data() : null;
      cb(
        data ? unpackBranchDoc(snap.id, data) : [],
        data ? { [snap.id]: unpackSrev(data) } : {},
        data ? { [snap.id]: unpackHist(data) } : {},
        data ? { [snap.id]: unpackPhm(data) } : {}
      );
    }, e => onErr && onErr(e));
  },
  async getAllOnce() {
    try {
      const snap = await fs.getDocs(fs.collection(db, "ne_stock"));
      const out = [];
      snap.forEach(d => out.push(...unpackBranchDoc(d.id, d.data())));
      return out;
    } catch (e) {
      return [];
    }
  },
  async upsert(br, d) {
    const u = auth.currentUser;
    if (!u) throw new Error("no user");
    const entry = cleanEntry(d, u.uid);
    const k = neKey(entry.code, entry.exp);
    const hk = histCodeKey(entry.code);
    await fs.setDoc(fs.doc(db, "ne_stock", br), {
      items: { [k]: entry },
      hist: {
        [hk]: {
          code: entry.code,
          name: entry.name,
          bc: entry.bc,
          cat: entry.cat,
          exps: { [entry.exp]: entry.qty },
          lastAt: entry.upd,
          lastExp: entry.exp,
        },
      },
      upd: fs.serverTimestamp(),
    }, { merge: true });
    return k;
  },
  async remove(br, key) {
    const u = auth.currentUser;
    if (!u) throw new Error("no user");
    const ref = fs.doc(db, "ne_stock", br);
    const snap = await fs.getDoc(ref);
    const data = snap.exists() ? snap.data() : {};
    const itemsMap = (data && data.items && typeof data.items === "object") ? data.items : {};
    const histMap = (data && data.hist && typeof data.hist === "object") ? data.hist : {};
    const cur = itemsMap[key];
    const patch = {
      [`items.${key}`]: deleteField(),
      upd: fs.serverTimestamp(),
    };
    if (cur && cur.code) {
      const hk = histCodeKey(cur.code);
      patch[`hist.${hk}`] = addHistOutcome(histMap[hk], cur, "del", cur.qty);
    }
    await fs.updateDoc(ref, patch);
  },
  async reviewSale(br, { day, code, name, sold, dedQty = 0, farQty = 0, batchId = "", byName = "", ph = "", unitPrice = 0 }) {
    const u = auth.currentUser;
    if (!u) throw new Error("no user");
    const ref = fs.doc(db, "ne_stock", br);
    const snap = await fs.getDoc(ref);
    const data = snap.exists() ? snap.data() : {};
    const itemsMap = (data && data.items && typeof data.items === "object") ? data.items : {};
    const srevMap = (data && data.srev && typeof data.srev === "object") ? data.srev : {};
    const histMap = (data && data.hist && typeof data.hist === "object") ? data.hist : {};
    const phmMap = (data && data.phm && typeof data.phm === "object") ? data.phm : {};
    const phClean = String(ph || "").trim().slice(0, 80);
    const sk = srevKey(day, code, phClean);
    const prevSrev = srevMap[sk] ? { ...srevMap[sk] } : null;
    const { changed, prevItems, actualDed, dedBatches } = dedQty > 0
      ? computeFefoDeduction(itemsMap, code, dedQty, batchId)
      : { changed: {}, prevItems: {}, actualDed: 0, dedBatches: [] };
    const baseRev = prevSrev ? rq2(prevSrev.reviewed || 0) : 0;
    const nextReviewed = rq2(Math.max(baseRev + actualDed + rq2(farQty), rq2(sold)));
    const nextEntry = {
      day: String(day).slice(0, 10),
      code: String(code).slice(0, 40),
      name: String(name || code).slice(0, 200),
      ph: phClean,
      reviewed: nextReviewed,
      ded: rq2((prevSrev ? prevSrev.ded || 0 : 0) + actualDed),
      far: rq2((prevSrev ? prevSrev.far || 0 : 0) + rq2(farQty)),
      byName: String(byName || "").slice(0, 80),
      at: Date.now(),
    };
    const patch = { [`srev.${sk}`]: nextEntry, upd: fs.serverTimestamp() };
    for (const [k, v] of Object.entries(changed)) {
      patch[`items.${k}`] = v === null ? deleteField() : v;
    }
    let prevHist = null, nextHistKey = "", nextHistVal = null;
    if (actualDed > 0) {
      nextHistKey = histCodeKey(code);
      prevHist = { key: nextHistKey, val: cloneHistRec(histMap[nextHistKey]) };
      const samplePrev = Object.values(prevItems)[0] || { code, name };
      nextHistVal = addHistOutcome(histMap[nextHistKey], { code, name: name || samplePrev.name, bc: samplePrev.bc || "", cat: samplePrev.cat || "" }, "sold", actualDed, dedBatches);
      patch[`hist.${nextHistKey}`] = nextHistVal;
    }
    let prevPhm = null, nextPhmKey = "", nextPhmVal = null;
    const ym = String(day || "").slice(0, 7);
    if (phClean && /^\d{4}-(0[1-9]|1[0-2])$/.test(ym) && (actualDed > 0 || rq2(farQty) > 0)) {
      nextPhmKey = phmKey(ym, phClean);
      prevPhm = { key: nextPhmKey, val: clonePhmRec(phmMap[nextPhmKey]) };
      nextPhmVal = addPhmRecord(phmMap[nextPhmKey], ym, phClean, actualDed, farQty, unitPrice);
      patch[`phm.${nextPhmKey}`] = nextPhmVal;
    }
    const cutSale = pruneCutoffDay(day, 14), cutTr = pruneCutoffDay(day, 45);
    for (const [k, v] of Object.entries(srevMap)) {
      if (k === sk || !v || !v.day) continue;
      const c = (v.kind === "tro" || v.kind === "tri" || v.kind === "tric") ? cutTr : cutSale;
      if (v.day < c) patch[`srev.${k}`] = deleteField();
    }
    if (snap.exists()) {
      await fs.updateDoc(ref, patch);
    } else {
      const initHist = nextHistKey && nextHistVal ? { [nextHistKey]: nextHistVal } : {};
      const initPhm = nextPhmKey && nextPhmVal ? { [nextPhmKey]: nextPhmVal } : {};
      await fs.setDoc(ref, { items: {}, srev: { [sk]: nextEntry }, hist: initHist, phm: initPhm, upd: fs.serverTimestamp() }, { merge: true });
    }
    return { sk, prevItems, prevSrev, prevHist, prevPhm, actualDed };
  },
  async reviewTransferOut(br, { no, day, to, toBr = false, code, name, bc = "", cat = "", qty, dedQty = 0, farQty = 0, batchId = "", byName = "" }) {
    const u = auth.currentUser;
    if (!u) throw new Error("no user");
    const ref = fs.doc(db, "ne_stock", br);
    const snap = await fs.getDoc(ref);
    const data = snap.exists() ? snap.data() : {};
    const itemsMap = (data && data.items && typeof data.items === "object") ? data.items : {};
    const srevMap = (data && data.srev && typeof data.srev === "object") ? data.srev : {};
    const histMap = (data && data.hist && typeof data.hist === "object") ? data.hist : {};
    const sk = trOutKey(no, code);
    const prevSrev = srevMap[sk] ? { ...srevMap[sk] } : null;
    const { changed, prevItems, actualDed, dedBatches, remNeLeft } = dedQty > 0
      ? computeFefoDeduction(itemsMap, code, dedQty, batchId)
      : { changed: {}, prevItems: {}, actualDed: 0, dedBatches: [], remNeLeft: 1 };
    const baseRev = prevSrev ? rq2(prevSrev.reviewed || 0) : 0;
    let addFar = rq2(farQty);
    let nextReviewed = rq2(baseRev + actualDed + addFar);
    const totQty = rq2(qty);
    if (dedQty > 0 && !(remNeLeft > 0.005) && nextReviewed < totQty) {
      addFar = rq2(addFar + (totQty - nextReviewed));
      nextReviewed = totQty;
    }
    if (nextReviewed > totQty) nextReviewed = totQty;
    const nextEntry = {
      kind: "tro",
      day: String(day).slice(0, 10),
      no: String(no || "").slice(0, 40),
      to: String(to || "").slice(0, 80),
      toBr: !!toBr,
      code: String(code).slice(0, 40),
      name: String(name || code).slice(0, 200),
      bc: String(bc || "").slice(0, 40),
      cat: String(cat || "").slice(0, 40),
      qty: totQty,
      reviewed: nextReviewed,
      ded: rq2((prevSrev ? prevSrev.ded || 0 : 0) + actualDed),
      far: rq2((prevSrev ? prevSrev.far || 0 : 0) + addFar),
      batches: mergeBatches(prevSrev ? prevSrev.batches : [], dedBatches),
      byName: String(byName || "").slice(0, 80),
      at: Date.now(),
    };
    const patch = { [`srev.${sk}`]: nextEntry, upd: fs.serverTimestamp() };
    for (const [k, v] of Object.entries(changed)) {
      patch[`items.${k}`] = v === null ? deleteField() : v;
    }
    let prevHist = null, nextHistKey = "", nextHistVal = null;
    if (actualDed > 0) {
      nextHistKey = histCodeKey(code);
      prevHist = { key: nextHistKey, val: cloneHistRec(histMap[nextHistKey]) };
      const samplePrev = Object.values(prevItems)[0] || { code, name, bc, cat };
      nextHistVal = addHistOutcome(histMap[nextHistKey], { code, name: name || samplePrev.name, bc: bc || samplePrev.bc || "", cat: cat || samplePrev.cat || "" }, toBr ? "trOut" : "wh", actualDed, dedBatches);
      patch[`hist.${nextHistKey}`] = nextHistVal;
    }
    const cutSale = pruneCutoffDay(day, 14), cutTr = pruneCutoffDay(day, 45);
    for (const [k, v] of Object.entries(srevMap)) {
      if (k === sk || !v || !v.day) continue;
      const c = (v.kind === "tro" || v.kind === "tri" || v.kind === "tric") ? cutTr : cutSale;
      if (v.day < c) patch[`srev.${k}`] = deleteField();
    }
    if (snap.exists()) {
      await fs.updateDoc(ref, patch);
    } else {
      const initHist = nextHistKey && nextHistVal ? { [nextHistKey]: nextHistVal } : {};
      await fs.setDoc(ref, { items: {}, srev: { [sk]: nextEntry }, hist: initHist, upd: fs.serverTimestamp() }, { merge: true });
    }
    return { sk, prevItems, prevSrev, prevHist, actualDed, dedBatches, autoFar: addFar, remUnrev: rq2(Math.max(0, totQty - nextReviewed)) };
  },
  async confirmTransferIn(br, { from, no, day, code, name, bc = "", cat = "", exp = "", sentQty, acceptQty = 0, byName = "", isCheck = false }) {
    const u = auth.currentUser;
    if (!u) throw new Error("no user");
    const ref = fs.doc(db, "ne_stock", br);
    const snap = await fs.getDoc(ref);
    const data = snap.exists() ? snap.data() : {};
    const itemsMap = (data && data.items && typeof data.items === "object") ? data.items : {};
    const srevMap = (data && data.srev && typeof data.srev === "object") ? data.srev : {};
    const histMap = (data && data.hist && typeof data.hist === "object") ? data.hist : {};
    const sk = isCheck ? trInChkKey(from, no, code) : trInKey(from, no, code, exp);
    const prevSrev = srevMap[sk] ? { ...srevMap[sk] } : null;
    const prevConf = prevSrev ? rq2(prevSrev.confirmed || 0) : 0;
    const unconf = rq2(Math.max(0, rq2(sentQty) - prevConf));
    const acc = rq2(Math.max(0, acceptQty));
    const ign = rq2(Math.max(0, unconf - acc));
    const prevItems = {};
    let prevHist = null, nextItemKey = "", nextItemVal = null, nextHistKey = "", nextHistVal = null;
    if (acc > 0) {
      nextItemKey = neKey(code, exp);
      const cur = itemsMap[nextItemKey];
      prevItems[nextItemKey] = cur ? { ...cur } : null;
      const nextQty = rq2((cur ? Number(cur.qty) || 0 : 0) + acc);
      const nt = cur && cur.note ? cur.note : `محوّل من ${from}${no ? " (#" + no + ")" : ""}`;
      nextItemVal = cleanEntry({
        code, name, bc: (cur && cur.bc) || bc, cat: (cur && cur.cat) || cat,
        exp, qty: nextQty, note: nt, by: cur ? cur.by : u.uid,
        byName: cur ? cur.byName : byName, at: cur ? cur.at : Date.now(),
      }, u.uid);
      nextHistKey = histCodeKey(nextItemVal.code);
      prevHist = { key: nextHistKey, val: cloneHistRec(histMap[nextHistKey]) };
      nextHistVal = mergeHistRec(histMap[nextHistKey], nextItemVal);
    }
    const nextEntry = {
      kind: isCheck ? "tric" : "tri",
      day: String(day).slice(0, 10),
      from: String(from || "").slice(0, 80),
      no: String(no || "").slice(0, 40),
      code: String(code).slice(0, 40),
      name: String(name || code).slice(0, 200),
      exp: String(exp || "").slice(0, 10),
      confirmed: rq2(Math.max(prevConf + unconf, rq2(sentQty))),
      accepted: rq2((prevSrev ? prevSrev.accepted || 0 : 0) + acc),
      ignored: rq2((prevSrev ? prevSrev.ignored || 0 : 0) + ign),
      byName: String(byName || "").slice(0, 80),
      at: Date.now(),
    };
    const patch = { [`srev.${sk}`]: nextEntry, upd: fs.serverTimestamp() };
    if (nextItemKey && nextItemVal) patch[`items.${nextItemKey}`] = nextItemVal;
    if (nextHistKey && nextHistVal) patch[`hist.${nextHistKey}`] = nextHistVal;
    const cutSale = pruneCutoffDay(day, 14), cutTr = pruneCutoffDay(day, 45);
    for (const [k, v] of Object.entries(srevMap)) {
      if (k === sk || !v || !v.day) continue;
      const c = (v.kind === "tro" || v.kind === "tri" || v.kind === "tric") ? cutTr : cutSale;
      if (v.day < c) patch[`srev.${k}`] = deleteField();
    }
    if (snap.exists()) {
      await fs.updateDoc(ref, patch);
    } else {
      const initItems = nextItemKey && nextItemVal ? { [nextItemKey]: nextItemVal } : {};
      const initHist = nextHistKey && nextHistVal ? { [nextHistKey]: nextHistVal } : {};
      await fs.setDoc(ref, { items: initItems, srev: { [sk]: nextEntry }, hist: initHist, upd: fs.serverTimestamp() }, { merge: true });
    }
    return { sk, prevItems, prevSrev, prevHist, accepted: acc };
  },
  async restoreReview(br, snap) {
    if (!snap) return;
    const u = auth.currentUser;
    if (!u) throw new Error("no user");
    const ref = fs.doc(db, "ne_stock", br);
    const patch = { upd: fs.serverTimestamp() };
    for (const [k, v] of Object.entries(snap.prevItems || {})) {
      patch[`items.${k}`] = v === null ? deleteField() : v;
    }
    patch[`srev.${snap.sk}`] = snap.prevSrev ? snap.prevSrev : deleteField();
    if (snap.prevHist && snap.prevHist.key) {
      patch[`hist.${snap.prevHist.key}`] = snap.prevHist.val === null ? deleteField() : snap.prevHist.val;
    }
    if (snap.prevPhm && snap.prevPhm.key) {
      patch[`phm.${snap.prevPhm.key}`] = snap.prevPhm.val === null ? deleteField() : snap.prevPhm.val;
    }
    await fs.updateDoc(ref, patch);
  },
};

export const EB_NE = window.EB_DEMO ? DEMO : LIVE;
window.EB_NE = EB_NE;
