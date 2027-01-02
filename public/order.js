// «اعمل طلبية الفرع» (order.html, owner's request 2026-12-27): the pharmacist picks the sales period, the coverage and the categories for HIS branch, gets the
// quantities, adds his own touch (an increase or a new item needs a written reason) and sees beside an item what another branch can give. A transfer is an alert:
// pressing it asks for it, and the ordered quantity changes only when the pharmacist changes it. Rules in orders-calc.js, data and saving in orders-core.js.
import { getSession, logAct } from "./auth.js";
import { CATS, catOf, dayNo, dayStr, line, asked, target, offered, needWhy, pack, transfer, FLAGS } from "./orders-calc.js";
import { price } from "./bulkorder-calc.js";
import { cleanName } from "./item-name.js";
import { esc, fm, when, nrm, dq, toast, loadSales, loadNames, loadStock, roadTo, sendOrder, branchOrders, setStatus, goneText, loadRates, phWrap, phThumb } from "./orders-core.js";

const $ = id => document.getElementById(id), sum = (a, f) => a.reduce((s, x) => s + f(x), 0), PAGE = 60, MAX_TR = 400;
let S, K, D, CFG, B = [], me = -1, IT = [], ROAD = new Map(), MINE = [], WAIT = new Map(), ROWS = null, busy = false;
let P = { from: "", to: "", cov: 60, cats: ["دواء"] }, E = {}, NEW = [];   // E: what the pharmacist changed, by item code { q, y reason, t: { branch: boxes }, ts: already sent, m added by hand }
const UI = { tab: "new", v: "list", f: "need", q: "", max: PAGE, bad: false, open: null, so: "" };
// the order of the list (owner, 2027-01-02), same choices as the bulk order.
const SORTS = { "": "الأقرب إنها تخلص", az: "أبجدي من A إلى Z", za: "أبجدي من Z إلى A", qd: "الكمية: الأعلى للأقل", qa: "الكمية: الأقل للأعلى" };
try { const s = localStorage.getItem("eb_ord_sort"); if (SORTS[s]) UI.so = s; } catch (e) {}
const COL = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
let RANK = new Map();   // kept until the list is arranged again, so a row does not move while its quantity is being typed
function arrange() {
  const so = UI.so, L = ROWS.map((r, i) => ({ r, i, n: r.n })), az = (a, b) => COL.compare(a.n, b.n) || a.i - b.i;
  if (so === "az") L.sort(az); else if (so === "za") L.sort((a, b) => az(b, a)); else if (so) L.sort((a, b) => (so === "qa" ? a.r.q - b.r.q : b.r.q - a.r.q) || az(a, b));
  RANK = new Map(L.map((x, i) => [x.r, i]));
}
const sorted = L => L.sort((a, b) => RANK.get(a) - RANK.get(b));
const allBr = () => S.scope === "all", chip = (a, k, on, t) => `<button type="button" class="chip" data-a="${a}" data-k="${esc(k)}" aria-pressed="${on}">${t}</button>`;
const msg = (t, d = "") => { $("foot").hidden = true; $("body").innerHTML = `<div class="card empty"><b>${t}</b>${d ? `<div class="mute">${d}</div>` : ""}</div>`; };

// ---------- the draft stays on this device until it is sent (a branch screen locks after 15 minutes) ----------
const dk = () => "eb_ord_draft_" + B[me];
const save = () => { try { localStorage.setItem(dk(), JSON.stringify({ P, E, NEW, on: !!ROWS })); } catch (e) {} };
const drop = () => { E = {}; NEW = []; ROWS = null; UI.v = "list"; UI.bad = false; try { localStorage.removeItem(dk()); } catch (e) {} };
const ed = r => E[r.c] ||= {};

function build() {
  const o = { me, from: P.from, to: P.to, cov: P.cov, cfg: CFG }, cats = new Set(P.cats), rows = [];
  for (const it of IT) {
    const e = E[it.c]; if (!cats.has(it.k) && !(e && e.m)) continue;
    const r = line(D, D.by.get(it.c), it, it.st, ROAD.get(it.c) || 0, o);
    if (!r.need && !r.s && r.st <= 0 && !e) continue;
    if (e) {
      if (e.q != null) r.q = e.q; r.why = e.y || ""; r.man = !!e.m;
      if (e.d) { r.rm = true; r.q = 0; } else for (const [b, q] of Object.entries(e.t || {})) { const j = B.indexOf(b), m = Math.min(q, r.of[j] || 0); if (m > 0) r.t[j] = m; }
      for (const [b, q] of Object.entries(e.ts || {})) { const j = B.indexOf(b); if (j >= 0) r.ts[j] = q; }
    }
    rows.push(r);
  }
  const left = r => r.man ? -1 : (Math.max(0, r.st) + r.road) / (r.rate || 1e-4);
  rows.sort((a, b) => left(a) - left(b) || b.s - a.s);
  ROWS = [...NEW.map(newRow), ...rows]; arrange(); UI.max = PAGE; save();
}
const newRow = x => ({ w: 1, c: "", src: x, n: x.n, x: x.x, k: x.k, q: x.q, why: x.y || "", need: 0, of: {}, t: {}, ts: {}, g: [] });
const inOrder = r => !r.rm && (r.w || r.man || r.need > 0 || r.q > 0 || asked(r) > 0);
// an item the pharmacist took out (owner, 2027-01-02): hidden from the list, can be put back, and the management still sees that he took it out
const gone = r => !!r.rm && (r.need > 0 || asked(r) > 0);
const F = {
  need: ["المحتاج طلب", inOrder], tr: ["ممكن يتجاب بتحويل", r => !r.rm && offered(r) > 0], up: ["زوّدته أو ضفته", r => !r.rm && (r.w || r.man || r.q > r.need)],
  bad: ["ناقصه سبب", needWhy], all: ["كل أصناف الفئة", () => true], rm: ["شلتها", r => !!r.rm],
};
const shown = () => { const q = nrm(UI.q).split(" ").filter(Boolean); return sorted(ROWS.filter(r => F[q.length ? "all" : UI.f][1](r) && q.every(w => nrm(r.n + " " + r.c).includes(w)))); };

// ---------- drawing ----------
const priceT = p => p ? `سعر الجمهور <b class="n">${p.toFixed(2)}</b>` : "";   // one box with VAT, before any offer (owner, 2027-01-02)
const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/></svg>';
const delH = (r, k) => inOrder(r) ? `<button type="button" class="del" data-a="del" data-k="${k}" title="شيله من الطلبية" aria-label="شيل ${esc(r.n)} من الطلبية">${ICON}</button>` : "";
const badge = r => r.w ? "" : r.q > r.need ? ` <span class="tag t-bad">زيادة ${fm(r.q - r.need)}</span>` : r.q < target(r) ? ' <span class="tag t-inf">أقل من المعدل</span>' : "";
// ready answers for the reason (owner, 2027-01-02): one press fills the box, and the pharmacist can still write his own
const WHYS = { up: ["الطلب عليه زاد", "زبون ثابت بياخده", "كان خلصان فترة", "موسمه داخل"], w: ["بيتسأل عليه كتير", "زبون ثابت محتاجه", "دكتور قريب بيكتبه", "بديل لصنف ناقص"] };
const readyH = (L, now, k) => `<div class="rdy">${L.map(t => `<button type="button" class="chip" data-a="why" data-k="${k}" data-t="${t}" aria-pressed="${t === now}">${t}</button>`).join("")}</div>`;
const whysH = (r, k) => { const L = WHYS[r.w ? "w" : "up"], y = String(r.why || "").trim(); return !y || L.includes(y) ? readyH(L, y, k) : ""; };   // gone once he writes his own
const askH = (r, k) => badge(r) + (r.q > 0 && (r.w || r.q > r.need) ? `<input class="why ${UI.bad && needWhy(r) ? "miss" : ""}" data-why="${k}" maxlength="300" value="${esc(r.why)}" placeholder="${r.w ? "ليه محتاجه؟" : "اكتب سبب الزيادة"} (لازم)" aria-label="السبب">${whysH(r, k)}` : "");
// why the other branch can give it, step by step (owner, 2026-12-28: «عنده زيادة 3 وهيسيب لنفسه 0» was not understood)
const spareH = (g, q) => `رصيده <b>${fm(g.st)}</b>${g.bad ? ` (منهم ${fm(g.bad)} منتهي أو قريب الانتهاء، مش محسوبين)` : ""}.<br>${g.keep ? `محتاج لنفسه <b>${fm(g.keep)}</b> (تغطية ${fm(g.c)} يوم على بيع آخر ${fm(g.d)} يوم).` : g.sold ? "التغطية المحددة له 0 يوم، فمش محجوز له حاجة." : `ما باعش منه في آخر ${fm(g.d)} يوم، فمش محتاجه.`}<br>يقدر يدّي <b>${fm(g.free)}</b>، ولو خدت ${fm(q)} يتبقى عنده <b>${fm(g.st - q)}</b>.`;
const trH = (r, k) => Object.entries(r.of).map(([j, q]) => { const g = r.g[j]; return `<div class="al">اطلب تحويل <b class="n">${fm(q)}</b> من فرع <b>${esc(B[j])}</b><div class="small">${spareH(g, q)}</div>${g.fast ? `<div class="small" style="color:var(--warn)"><b>انتبه:</b> بيعه زاد في آخر شهر (${fm(g.r1)} بدل ${fm(g.r)} في الشهر)</div>` : ""}${r.ts[j] ? `<b class="small">✓ اتبعت قبل كده (${fm(r.ts[j])})</b>` : `<button type="button" data-a="tr" data-k="${k}" data-j="${j}" aria-pressed="${!!r.t[j]}">${r.t[j] ? "✓ هيتطلب، دوس للإلغاء" : "اطلب التحويل"}</button>`}</div>`; }).join("")
  + Object.entries(r.ts).filter(([j]) => !r.of[j]).map(([j, q]) => `<div class="al">✓ طلب تحويل ${fm(q)} من فرع ${esc(B[j])} اتبعت قبل كده</div>`).join("")
  + (asked(r) && r.q > target(r) ? `<div class="wn">بعد التحويل محتاج <b class="n">${fm(target(r))}</b> بس، وانت كاتب <b class="n">${fm(r.q)}</b><br><button type="button" data-a="cut" data-k="${k}">خليها ${fm(target(r))}</button></div>` : "");
function rowH(r) {
  const k = ROWS.indexOf(r), inp = r.rm ? `<button type="button" class="chip" data-a="undel" data-k="${k}">↩ رجّعه</button>` : `<input class="q" type="number" inputmode="numeric" min="0" max="99999" value="${r.q}" data-q="${k}" aria-label="الكمية المطلوبة من ${esc(r.n)}">${delH(r, k)}<span data-ask="${k}">${askH(r, k)}</span>`;
  if (r.w) return `<tr data-r="${k}"><td class="w w0"><span class="nm">${esc(r.n)}</span>${r.x ? ` <span class="small">${esc(r.x)}</span>` : ""}<div><span class="tag t-warn">صنف جديد غير مكوّد</span> <span class="small mute">${esc(r.k)}</span></div></td><td class="w w0" colspan="3"></td><td class="w" data-l="هتطلب كام">${inp}</td><td class="w w0"></td></tr>`;
  const st = Math.max(0, r.st), cv = r.rate ? Math.floor((st + r.road) / r.rate) : null, w = WAIT.get(r.c), t = r.rm ? "" : trH(r, k);
  return `<tr data-r="${k}"${r.rm ? ' class="gone"' : ""}><td class="w w0">${phWrap(r.c, r.n, `<span class="nm">${esc(r.n)}</span><div class="small mute">${esc(r.c)} · ${esc(r.k)}${r.p ? "<br>" + priceT(r.p) : ""}</div>${r.man ? `<span class="tag t-inf">ضفته بنفسك</span> ` : ""}${w ? `<span class="tag t-warn">طالبه يوم ${esc(w.on)}: ${fm(w.q)}</span> ` : ""}${r.out ? `<span class="tag t-warn">كان خلصان ${r.out} يوم في الفترة</span>` : ""}`)}</td>
<td data-l="بيعك في الفترة"><b class="big n">${fm(r.s)}</b><div class="small mute">${fm(r.rate * 30)} في الشهر</div></td>
<td class="stk" data-l="رصيدك"><b class="big n">${fm(r.st)}</b>${r.road ? `<div class="small mute">+${fm(r.road)} في الطريق</div>` : ""}<div>${!st && !r.road ? '<span class="tag t-bad">خلصان</span>' : cv != null ? `<span class="tag ${cv < 7 ? "t-bad" : cv < P.cov ? "t-warn" : "t-ok"}">يكفي ${fm(cv)} يوم</span>` : ""}</div></td>
<td data-l="المعدل مطلّع"><b class="big n">${fm(r.need)}</b></td><td class="w" data-l="هتطلب كام">${inp}</td><td class="w ${t ? "" : "w0"}" data-l="تنبيه تحويل" data-tr="${k}">${t}</td></tr>`;
}
function formH() {
  const last = n => P.to === D.to && P.from === dayStr(dayNo(D.to) - n + 1);
  return `<div class="card"><div class="flds">
<div><div class="lab">1. احسب معدل استهلاك فرعك من فترة</div><div class="row"><label for="f">من</label><input type="date" id="f" value="${P.from}" min="${D.from}" max="${D.to}"><label for="t">إلى</label><input type="date" id="t" value="${P.to}" min="${D.from}" max="${D.to}"></div><div class="row" style="margin-top:8px">${[30, 60, 90, 180].map(n => chip("per", n, last(n), `آخر ${n} يوم`)).join("")}</div></div>
<div><div class="lab">2. عايز الطلبية تكفيك قد إيه؟ (فترة التغطية)</div><div class="row">${[[7, "أسبوع"], [14, "أسبوعين"], [30, "شهر"], [45, "شهر ونص"], [60, "شهرين"]].map(([n, t]) => chip("cov", n, P.cov === n, t)).join("")}</div><div class="row" style="margin-top:8px"><label for="cv">أو اكتب عدد الأيام</label><input type="number" id="cv" min="1" max="365" value="${P.cov}" style="width:84px"></div></div>
<div class="wide"><div class="lab">3. الفئة (تقدر تختار أكتر من واحدة)</div><div class="row">${CATS.map(c => chip("cat", c, P.cats.includes(c), c)).join("")}<button type="button" class="btn" data-a="build" style="margin-inline-start:auto">${ROWS ? "احسب من جديد" : "طلّع الأصناف"}</button></div></div></div>
<div class="small mute" style="margin-top:10px">البيع لحد ${D.to}، والرصيد وقت ${esc(K.time || "")}.</div></div>`;
}
const kpH = () => { const L = ROWS.filter(inOrder); return `<div class="k"><b class="n">${fm(L.filter(r => r.q > 0).length)}</b><span>صنف في الطلبية</span></div><div class="k"><b class="n">${fm(sum(L, r => r.need))}</b><span>علبة حسب المعدل</span></div><div class="k"><b class="n">${fm(sum(L, r => r.q))}</b><span>علبة هتطلبها</span></div><div class="k"><b class="n" style="color:var(--ok)">${fm(L.filter(r => offered(r)).length)}</b><span>صنف ممكن يتجاب بتحويل</span></div>`; };
const tableH = () => { const L = shown(); return `${L.length ? `<table class="L"><thead><tr><th style="width:24%">الصنف</th><th>بيعك في الفترة</th><th class="stk">رصيدك</th><th>المعدل مطلّع</th><th style="width:22%">هتطلب كام</th><th style="width:27%">تنبيه تحويل</th></tr></thead><tbody>${L.slice(0, UI.max).map(rowH).join("")}</tbody></table>` : `<p class="empty mute">مفيش أصناف بالاختيار ده.</p>`}${L.length > UI.max ? `<div class="row" style="justify-content:center;margin-top:12px"><button type="button" class="btn s" data-a="more">اعرض كمان (باقي ${fm(L.length - UI.max)})</button></div>` : ""}`; };
const listH = () => `<div class="kp" id="kp">${kpH()}</div><div class="card"><div class="bar"><div class="row"><h2>الأصناف</h2><label class="row small" style="flex-wrap:nowrap">رتّب حسب <select id="so">${Object.entries(SORTS).map(([k, t]) => `<option value="${k}" ${k === UI.so ? "selected" : ""}>${t}</option>`).join("")}</select></label></div><div class="row"><button type="button" class="btn s" data-a="add">+ إضافة صنف</button><button type="button" class="btn s" data-a="new">+ إضافة صنف جديد غير مكوّد</button><button type="button" class="btn s" data-a="wipe">امسح وابدأ من جديد</button></div></div>
<div class="bar"><div class="row">${Object.entries(F).filter(([k]) => k === "bad" ? UI.bad : k !== "rm" || ROWS.some(r => r.rm)).map(([k, [t]]) => chip("flt", k, UI.f === k, k === "rm" ? `${t} (${ROWS.filter(r => r.rm).length})` : t)).join("")}</div><input id="sq" type="search" value="${esc(UI.q)}" placeholder="ابحث بالاسم أو الكود" aria-label="ابحث في الأصناف"></div><div id="tb">${tableH()}</div></div>`;
function foot() {
  const on = UI.tab === "new" && UI.v === "list" && ROWS; $("foot").hidden = $("fab").hidden = !on; document.body.classList.toggle("has-foot", !!on); if (!on) return;
  const L = ROWS.filter(inOrder), bad = L.filter(needWhy).length, tr = sum(L, r => Object.keys(r.t).length);
  $("foot").innerHTML = `<div class="wrap"><span><b class="n">${fm(L.filter(r => r.q > 0).length)}</b> صنف، <b class="n">${fm(sum(L, r => r.q))}</b> علبة${tr ? `، و<b class="n">${tr}</b> طلب تحويل` : ""}${bad ? ` <span class="tag t-bad">${bad} ناقصه سبب</span>` : ""}</span><button type="button" class="btn" data-a="review">راجع وابعت</button></div>`; document.documentElement.style.setProperty("--fh", $("foot").offsetHeight + "px");
}
const liH = (r, d) => `<div class="li"><div style="flex:1;min-width:0">${phWrap(r.c, r.n, `<span class="nm">${esc(r.n)}</span>${d ? `<div class="small mute">${d}</div>` : ""}`)}</div><b class="n">${fm(r.q)}</b></div>`;
function reviewH() {
  const L = sorted(ROWS.filter(r => r.q > 0)), up = L.filter(r => r.w || r.q > r.need), T = ROWS.flatMap(r => Object.entries(r.t).map(([j, q]) => ({ ...r, q, j }))), low = ROWS.filter(r => !r.w && !r.rm && r.q < target(r)).length, out = ROWS.filter(gone).length, same = ROWS.filter(r => asked(r) && r.q > target(r)).length;
  return `<div class="card"><h2>طلبية فرع ${esc(B[me])}</h2><p style="margin:4px 0">${fm(L.length)} صنف، ${fm(sum(L, r => r.q))} علبة. المعدل من ${P.from} إلى ${P.to}، وتغطية ${P.cov} يوم.</p>${low ? `<div class="small mute">${low} صنف كميته أقل من المعدل.</div>` : ""}${out ? `<div class="small mute">${out} صنف شلته من الطلبية. الإدارة هتشوف إنك شلته.</div>` : ""}${same ? `<div class="wn">${same} صنف طلبت له تحويل ولسه كميته زي ما هي. الإدارة هتشوف ده.</div>` : ""}</div>
<div class="two"><div class="card"><h2>الزيادات والأصناف الجديدة (${up.length})</h2>${up.map(r => liH(r, `${r.w ? "صنف جديد" : `المعدل ${fm(r.need)}، زيادة ${fm(r.q - r.need)}`}. السبب: ${esc(r.why)}`)).join("") || '<p class="mute">الكل على المعدل.</p>'}</div>
<div class="card"><h2>طلبات تحويل هتتبعت للفروع (${T.length})</h2>${T.map(r => liH(r, "من فرع " + esc(B[r.j]))).join("") || '<p class="mute">ما طلبتش تحويل.</p>'}</div></div>
<details class="card"><summary><b>كل أصناف الطلبية (${fm(L.length)})</b></summary>${L.map(r => liH(r)).join("")}</details>
<div class="row"><button type="button" class="btn" data-a="send" ${busy ? "disabled" : ""}>${busy ? "جارٍ الإرسال…" : "ابعت الطلبية"}</button><button type="button" class="btn s" data-a="back">ارجع عدّل</button></div>`;
}
const ST = { open: ["t-inf", "وصلت للإدارة"], done: ["t-ok", "الإدارة تعاملت معاها"], cancelled: ["t-bad", "ملغية"] };
let SPAN = 60;   // how far back the branch's own log goes (owner, 2026-12-29: the branch sees the orders it made)
const mineH = () => `<div class="row" style="margin-bottom:12px"><span class="small mute">سجل كل طلبيات الفرع، حتى الملغية. آخر</span>${[[60, "شهرين"], [180, "6 شهور"], [365, "سنة"]].map(([n, t]) => `<button type="button" class="chip" data-a="span" data-k="${n}" aria-pressed="${SPAN === n}">${t}</button>`).join("")}</div>` + mineL();
const mineL = () => MINE.length ? [...MINE].sort((a, b) => b.at - a.at).map(o => `<div class="card"><div class="bar"><div><h3>${when(o.at)} <span class="tag ${(ST[o.status] || ST.open)[0]}">${(ST[o.status] || ST.open)[1]}</span></h3><div class="small mute">${esc(o.byName)} · ${fm(o.n)} صنف، ${fm(o.boxes)} علبة · تغطية ${esc(o.cov)} يوم · ${esc((o.cats || []).join("، "))}${o.status === "cancelled" ? `<br>${esc(goneText(o))}` : o.status === "done" && o.revByName ? `<br>تعامل معاها ${esc(o.revByName)} ${when(o.revAt)}` : ""}</div></div><div class="row"><button type="button" class="btn s" data-a="see" data-k="${esc(o.id)}">${UI.open === o.id ? "اقفل" : "شوف الأصناف"}</button>${o.status === "open" ? `<button type="button" class="btn s" data-a="redo" data-k="${esc(o.id)}">الغيها واعملها من جديد</button>` : ""}</div></div>${UI.open === o.id ? o.lines.filter(l => l.q > 0 || l.t).map(l => { const t = transfer(l); return liH(l, [l.w ? "صنف جديد" : FLAGS.up(l) ? `زيادة ${fm(l.q - l.e)} عن المعدل` : "", l.y ? "السبب: " + esc(l.y) : "", t && t.got ? `طلب تحويل ${fm(t.got)} من ${esc(t.from.join(" و"))}` : ""].filter(Boolean).join(". ")); }).join("") : ""}</div>`).join("") : '<div class="card empty mute">مفيش طلبيات للفرع في الفترة دي.</div>';
function render() {
  const pick = allBr() ? `<div class="card row"><label for="br"><b>الفرع</b></label><select id="br"><option value="">اختار الفرع</option>${K.branches.map((b, j) => `<option value="${j}" ${me >= 0 && b === B[me] ? "selected" : ""}>${esc(b)}</option>`).join("")}</select></div>` : "";
  $("tabs").innerHTML = me < 0 ? "" : [["new", "طلبية جديدة"], ["mine", `سجل طلبيات الفرع (${MINE.length})`]].map(([k, t]) => `<button type="button" data-a="tab" data-k="${k}" aria-pressed="${UI.tab === k}">${t}</button>`).join("");
  $("hsub").textContent = me < 0 ? "ايزي براند · الصيدليات" : "فرع " + B[me];
  $("body").innerHTML = pick + (me < 0 || !D ? "" : UI.tab === "mine" ? mineH() : UI.v === "review" ? reviewH() : formH() + (ROWS ? listH() : ""));
  foot();
}
// what changes while a number is typed: never the box being typed in
const setWhy = (r, t) => { r.why = t; if (r.w) r.src.y = t; else ed(r).y = t; save(); };
function touch(k) { const r = ROWS[k], a = document.querySelector(`[data-ask="${k}"]`), t = document.querySelector(`[data-tr="${k}"]`); if (a) a.innerHTML = askH(r, k); if (t) { t.innerHTML = trH(r, k); } $("kp").innerHTML = kpH(); foot(); }
const setQ = (r, q) => { r.q = q; if (r.w) r.src.q = q; else if (q === r.need && !r.man) delete ed(r).q; else ed(r).q = q; save(); };

// ---------- adding items ----------
// the inventory list holds only items with stock or a sale in the last 90 days. The search must find every ICP item (owner, 2027-01-02: «دوجماتيل 50» did not show)
let FAR = null, farBusy = null;   // the items with no sale in the year: null until they are read
const bare = (c, n, k, p) => ({ p: p || 0, c: String(c), n: cleanName(n), k: catOf(k), st: B.map(() => 0), key: nrm(cleanName(n) + " " + c) });
const known = it => { if (!IT.some(x => x.c === it.c)) IT.push(it); };
const far = () => farBusy ||= loadNames(S).then(L => { const has = new Set(IT.map(x => x.c)); FAR = L.filter(x => !has.has(String(x[0]))).map(x => ({ ...bare(...x), far: 1, off: x[4] })); }).catch(() => { farBusy = null; });
function addDlg() {
  const d = $("dlg"); d.innerHTML = `<h2>إضافة صنف</h2><label for="aq">ابحث بالاسم أو الكود أو الباركود (من أي فئة)</label><input id="aq" autocomplete="off"><div class="sg" id="sg"></div><div class="row" style="margin-top:14px"><button type="button" class="btn s" data-a="close">إلغاء</button></div>`;
  const go = () => { const q = nrm($("aq").value).split(" ").filter(Boolean), L = q.length ? [...IT, ...(FAR || [])].filter(x => q.every(w => x.key.includes(w))) : [], more = L.length > 25; $("sg").innerHTML = L.slice(0, 25).map(x => { const p = phThumb(x.c, x.n, "ph-sm"), btn = `<button type="button" data-a="pick" data-k="${esc(x.c)}"${p ? ' style="flex:1;min-width:0"' : ""}><span class="nm">${esc(x.n)}</span><div class="small mute">${esc(x.c)} · ${esc(x.k)} · رصيدك ${fm(x.st[me])}${x.p ? " · " + priceT(x.p) : ""}${x.far ? " · ما اتباعش في آخر سنة" : ""}${x.off ? " · غير نشط في ICP" : ""}</div></button>`; return p ? `<div class="phw" style="gap:6px">${p}${btn}</div>` : btn; }).join("") + (more ? '<div style="padding:10px" class="mute small">فيه أصناف تانية، اكتب جزء أكتر من الاسم.</div>' : "") || `<div style="padding:10px" class="mute">${q.length && !FAR && farBusy ? "لسه بندوّر في باقي أصناف السيستم…" : q.length ? "مفيش صنف بالاسم ده. لو مش على السيستم استخدم «إضافة صنف جديد غير مكوّد»." : "اكتب جزء من الاسم."}</div>`; };
  d.showModal(); far().then(() => $("aq") && go()); go(); $("aq").oninput = go; $("aq").focus();
}
function newDlg() {
  $("dlg").innerHTML = `<h2>إضافة صنف جديد غير مكوّد</h2><label for="nn">اسم الصنف</label><input id="nn" maxlength="150"><label for="nx">التركيز أو الشكل (لو معروف)</label><input id="nx" maxlength="60"><label for="nc">الفئة</label><select id="nc">${CATS.map(c => `<option>${c}</option>`).join("")}</select><label for="nq">الكمية</label><input id="nq" type="number" inputmode="numeric" min="1" max="99999" value="1"><label for="ny">ليه محتاجه؟ (لازم)</label><input id="ny" maxlength="300">${readyH(WHYS.w, "", "ny")}<div class="row" style="margin-top:14px"><button type="button" class="btn" data-a="addnew">ضيفه للطلبية</button><button type="button" class="btn s" data-a="close">إلغاء</button></div>`;
  $("dlg").showModal(); $("nn").focus();
}
const int = v => Math.min(99999, Math.max(0, Math.round(+v || 0)));
// he may add an item from anywhere in the list (owner, 2027-01-02): the list is built again around the row he was looking at, so he does not lose his place
function around(change) {
  const top = $("tb") ? $("tb").getBoundingClientRect().top : 0, bar = document.body.classList.contains("hdr-hide") ? 0 : document.querySelector("header").offsetHeight, id = r => r.src || r.c, max = UI.max;
  const el = top < bar - 60 && [...document.querySelectorAll("#tb tr[data-r]")].find(x => x.getBoundingClientRect().bottom > bar + 60), at = el && { id: id(ROWS[el.dataset.r]), y: el.getBoundingClientRect().top };
  change(); build(); const i = at ? shown().findIndex(r => id(r) === at.id) : -1; UI.max = Math.max(max, i + 1); render();
  const now = i >= 0 && document.querySelector(`tr[data-r="${ROWS.findIndex(r => id(r) === at.id)}"]`); if (now) scrollBy(0, now.getBoundingClientRect().top - at.y);
}
let pick = null;   // the item chosen in the dialog: its quantity is asked there
function addItem(c) {
  const old = ROWS.find(r => r.c === c && !r.w), it = IT.find(x => x.c === c) || FAR.find(x => x.c === c);
  pick = old || line(D, D.by.get(c), it, it.st, ROAD.get(c) || 0, { me, from: P.from, to: P.to, cov: P.cov, cfg: CFG });
  const q = old && inOrder(old) ? old.q : Math.max(1, pick.need);
  $("dlg").innerHTML = `<h2><span class="nm">${esc(pick.n)}</span></h2><p class="small mute" style="margin:4px 0">رصيدك ${fm(pick.st)}، والمعدل مطلّع ${fm(pick.need)}.${pick.p ? ` ${priceT(pick.p)}.` : ""}${old && inOrder(old) ? " <b>الصنف موجود في الطلبية، وتقدر تعدّل كميته من هنا.</b>" : ""}</p><label for="pq">الكمية</label><input id="pq" type="number" inputmode="numeric" min="1" max="99999" value="${q}"><div id="pw"><label for="ny">سبب الزيادة عن المعدل (لازم)</label><input id="ny" maxlength="300" value="${esc(pick.why)}">${readyH(WHYS.up, pick.why, "ny")}</div><div class="row" style="margin-top:14px"><button type="button" class="btn" data-a="picked">${old && inOrder(old) ? "احفظ الكمية" : "ضيفه للطلبية"}</button><button type="button" class="btn s" data-a="close">إلغاء</button></div>`;
  const go = () => { $("pw").hidden = int($("pq").value) <= pick.need; }; $("pq").oninput = go; go(); $("pq").focus(); $("pq").select();
}
function picked() {
  const q = int($("pq").value), y = $("ny").value.trim(), c = pick.c, n = pick.n, old = ROWS.some(r => r.c === c && !r.w && inOrder(r)), back = ROWS.some(r => r.c === c && r.rm); if (!q) return $("pq").focus(); if (q > pick.need && !y) return $("ny").focus();
  $("dlg").close(); around(() => { const e = E[c] ||= {}; if (!old && !back) e.m = 1; delete e.d; if (!IT.some(x => x.c === c)) { const x = FAR.find(x => x.c === c); IT.push(x); e.i = [x.n, x.k, x.p]; } e.q = q; e.y = q > pick.need ? y : ""; });
  toast(`${old ? "اتعدلت كمية" : "اتضاف"} ${n}: ${fm(q)} علبة.`);
}

// the small bin beside the quantity. What he added himself goes for good, a suggested item is only marked: both come back with «رجّعه»
let undo = null;
function takeOut(r) {
  const c = r.c, was = r.w ? null : E[c] && JSON.parse(JSON.stringify(E[c])), at = NEW.indexOf(r.src);
  undo = r.w ? () => NEW.splice(at, 0, r.src) : () => { if (was) E[c] = was; else delete E[c]; };
  around(() => { if (r.w) NEW.splice(at, 1); else if (r.man && !(r.need > 0 && P.cats.includes(r.k))) delete E[c]; else { const e = ed(r); e.d = 1; delete e.m; } });
  toast("اتشال من الطلبية."); $("toast").insertAdjacentHTML("beforeend", ' <button type="button" data-a="undo">↩ رجّعه</button>');
}

async function send() {
  const T = ROWS.flatMap(r => Object.entries(r.t).map(([j, q]) => ({ to: B[j], code: r.c, name: r.n, qty: q })));
  if (T.length > MAX_TR) return toast(`طلبات التحويل كتير (${T.length}). أقصى عدد ${MAX_TR} في الطلبية الواحدة.`);
  busy = true; render();
  try { await sendOrder({ br: B[me], cov: P.cov, from: P.from, to: P.to, cats: P.cats, lines: ROWS.filter(r => inOrder(r) || gone(r)).map(r => pack(r, B)), byName: String(S.name || "").slice(0, 80) }, T); }
  catch (e) { busy = false; render(); return toast("الطلبية ما اتبعتتش. اتأكد من الإنترنت وحاول تاني، شغلك محفوظ."); }
  busy = false; drop(); UI.tab = "mine"; toast("تمام، الطلبية اتبعتت للإدارة."); logAct("إرسال طلبية الفرع");
  await loadMine(); render(); scrollTo(0, 0);
}
async function redo(id) {
  const o = MINE.find(x => x.id === id); if (!o) return;
  if (Object.keys(E).length || NEW.length) return toast("عندك طلبية لسه ما اتبعتتش. ابعتها أو امسحها الأول.");
  try { await setStatus([id], "cancelled"); } catch (e) { return toast("ما قدرناش نلغيها. ممكن الإدارة تكون بدأت فيها، افتح الشاشة من جديد."); }
  P = { from: o.from, to: o.to, cov: o.cov, cats: o.cats };
  for (const l of o.lines) { if (l.w) NEW.push({ n: l.n, x: l.x || "", k: l.k, q: l.q, y: l.y }); else if (l.q !== l.e || l.y || l.t) E[l.c] = { ...(l.z ? { d: 1 } : l.q !== l.e ? { q: l.q } : {}), ...(l.y ? { y: l.y } : {}), ...(l.t ? { ts: l.t } : {}), ...(l.e ? {} : { m: 1 }) }; }
  for (const l of o.lines) if (l.c && !l.w && E[l.c] && !IT.some(x => x.c === l.c)) { IT.push(bare(l.c, l.n, l.k, l.p)); E[l.c].i = [l.n, l.k, l.p || 0]; }
  clampP(); await loadMine(); build(); UI.tab = "new"; UI.v = "list"; render(); toast("اتلغت، ورجّعنا لك تعديلاتك. طلبات التحويل اللي اتبعتت لسه شغالة.");
}

// ---------- events ----------
// the small round buttons: a press opens the circle to show its name, then its box (owner, 2027-01-02)
$("fab").addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b || busy || b.classList.contains("on")) return; b.classList.add("on");
  setTimeout(() => { if (e.detail) b.blur(); if (!$("fab").hidden && !$("dlg").open) b.dataset.f === "add" ? addDlg() : newDlg(); setTimeout(() => b.classList.remove("on"), 300); }, 380);
});
document.addEventListener("click", e => {
  const b = e.target.closest("[data-a]"); if (!b || busy) return; const { a, k } = b.dataset, r = ROWS && ROWS[k];
  if (a === "span") { SPAN = +k; return loadMine().then(render); }
  if (a === "per") { P.to = D.to; P.from = dayStr(dayNo(D.to) - k + 1); clampP(); again(); }
  else if (a === "cov") { P.cov = +k; again(); }
  else if (a === "cat") { P.cats = P.cats.includes(k) ? (P.cats.length > 1 ? P.cats.filter(c => c !== k) : P.cats) : [...P.cats, k]; again(); }
  else if (a === "build") { build(); render(); }
  else if (a === "flt") { UI.f = k; UI.q = ""; UI.max = PAGE; arrange(); render(); }
  else if (a === "more") { UI.max += PAGE * 2; $("tb").innerHTML = tableH(); }
  else if (a === "tab") { UI.tab = k; render(); scrollTo(0, 0); }
  else if (a === "tr") { const j = b.dataset.j, t = ed(r).t ||= {}; if (r.t[j]) { delete r.t[j]; delete t[B[j]]; } else r.t[j] = t[B[j]] = r.of[j]; save(); touch(k); }
  else if (a === "cut") { setQ(r, target(r)); document.querySelector(`[data-q="${k}"]`).value = r.q; touch(k); }
  else if (a === "del") takeOut(r);
  else if (a === "undel") { delete ed(r).d; around(() => {}); if (UI.f === "rm" && !ROWS.some(x => x.rm)) { UI.f = "need"; render(); } }
  else if (a === "undo") { const f = undo; undo = null; $("toast").classList.remove("on"); if (f && ROWS) around(f); }
  else if (a === "wipe") { $("dlg").innerHTML = '<h2>تمسح الطلبية دي؟</h2><p>الكميات والأسباب والأصناف اللي ضفتها هتتمسح. الطلبيات اللي اتبعتت مش هتتأثر.</p><div class="row"><button type="button" class="btn" data-a="wiped">امسح</button><button type="button" class="btn s" data-a="close">لا، سيبها</button></div>'; $("dlg").showModal(); }
  else if (a === "wiped") { $("dlg").close(); drop(); render(); scrollTo(0, 0); }
  else if (a === "add") addDlg(); else if (a === "new") newDlg(); else if (a === "close") $("dlg").close(); else if (a === "pick") addItem(k); else if (a === "picked") picked();
  else if (a === "why") {
    const t = b.dataset.t, k = b.dataset.k; if (k === "ny") { $("ny").value = t; b.parentNode.querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", x === b)); return; }
    setWhy(ROWS[k], t); touch(k);
  }
  else if (a === "addnew") { const n = $("nn").value.trim(), y = $("ny").value.trim(), q = int($("nq").value); if (!n) return $("nn").focus(); if (!q) return $("nq").focus(); if (!y) return $("ny").focus(); const x = { n, x: $("nx").value.trim(), k: $("nc").value, q, y }; $("dlg").close(); around(() => NEW.unshift(x)); toast(`اتضاف ${n}: ${fm(q)} علبة.`); }
  else if (a === "review") { const L = ROWS.filter(inOrder); if (L.some(needWhy)) { UI.bad = true; UI.f = "bad"; UI.q = ""; render(); return toast("اكتب سبب الزيادة قدام الأصناف دي الأول."); } if (!L.some(r => r.q > 0 || Object.keys(r.t).length)) return toast("الطلبية فاضية."); UI.bad = false; if (UI.f === "bad") UI.f = "need"; UI.v = "review"; arrange(); render(); scrollTo(0, 0); }
  else if (a === "back") { UI.v = "list"; render(); } else if (a === "send") send();
  else if (a === "see") { UI.open = UI.open === k ? null : k; render(); } else if (a === "redo") redo(k);
});
document.addEventListener("input", e => {
  const { q, why } = e.target.dataset;
  if (q != null) { setQ(ROWS[q], int(e.target.value)); touch(q); }
  else if (why != null) { const r = ROWS[why]; setWhy(r, e.target.value); const d = e.target.nextElementSibling, h = whysH(r, why); if (d) d.remove(); if (h) e.target.insertAdjacentHTML("afterend", h); e.target.classList.toggle("miss", UI.bad && needWhy(r)); save(); foot(); }
  else if (e.target.id === "sq") { UI.q = e.target.value; UI.max = PAGE; $("tb").innerHTML = tableH(); }
});
document.addEventListener("change", async e => {
  const t = e.target;
  if (t.id === "f" || t.id === "t") { if (t.value) P[t.id === "f" ? "from" : "to"] = t.value; clampP(); again(); }
  else if (t.id === "cv") { P.cov = Math.min(365, int(t.value) || 30); again(); }
  else if (t.id === "so") { UI.so = t.value; try { localStorage.setItem("eb_ord_sort", UI.so); } catch (e) {} UI.max = PAGE; arrange(); $("tb").innerHTML = tableH(); }
  else if (t.id === "br") { me = t.value === "" ? -1 : +t.value; await openBranch(); }
});
const again = () => { if (ROWS) build(); render(); };   // new choices recalculate at once; what the pharmacist typed stays
function clampP() { for (const k of ["from", "to"]) if (!P[k] || P[k] < D.from) P[k] = D.from; else if (P[k] > D.to) P[k] = D.to; if (P.from > P.to) P.from = P.to; }

// ---------- opening ----------
async function loadMine() {
  try { MINE = await branchOrders(B[me], SPAN); } catch (e) { MINE = []; toast("تعذّر تحميل طلبيات الفرع السابقة. راجعها قبل ما تبعت، علشان ما تطلبش نفس الصنف مرتين."); }
  WAIT = new Map(); for (const o of MINE.filter(o => o.status === "open").sort((a, b) => a.at - b.at)) for (const l of o.lines) if (l.c && l.q > 0) WAIT.set(l.c, { q: l.q, on: when(o.at).slice(0, 10) });
}
async function openBranch() {
  D = null; ROWS = null; E = {}; NEW = []; MINE = []; UI.v = "list"; UI.tab = "new"; UI.f = "need"; UI.q = ""; B = K.branches;
  if (me < 0) return render();
  msg("جارٍ تحميل بيع الفرع…");
  try { D = await loadSales(S, me); } catch (e) { D = null; }
  if (!D || D.branch !== K.branches[me]) { D = null; render(); $("body").insertAdjacentHTML("beforeend", '<div class="card empty"><b>بيع الفرع اليومي مش متاح دلوقتي.</b><div class="mute">حاول كمان شوية، ولو استمرت بلّغ الإدارة.</div></div>'); return; }
  const at = D.branches.map(b => K.branches.indexOf(b)); B = D.branches; ROAD = roadTo(K, me); me = B.indexOf(D.branch);
  const px = new Map(K.px.map(r => [r[0], r]));
  IT = K.items.map((x, i) => ({ p: price(px.get(i)).pub, c: x.c, n: x.n, k: catOf(x.k), st: at.map(i => x.st[i] || 0), key: nrm([x.n, x.c, x.bc].join(" ")) }));
  P = { from: dayStr(dayNo(D.to) - 89), to: D.to, cov: 60, cats: ["دواء"] };
  let d = null; try { d = JSON.parse(localStorage.getItem(dk())); } catch (e) {}
  FAR = farBusy = null; for (const x of D.by.values()) known(bare(x.c, x.n, x.k, x.p));   // sold in the year, out of stock everywhere
  if (d && d.P) { P = d.P; E = d.E || {}; NEW = d.NEW || []; for (const [c, e] of Object.entries(E)) if (e.i) known(bare(c, ...e.i)); }
  clampP(); await loadMine(); if (d && d.on) build(); render();
}
(async () => {
  $("home").href = dq("./");
  S = await getSession();
  if (!S) return window.EB_FAST ? EB_FAST.redirectToLogin() : location.replace(dq("./"));
  if (S.kind === "blocked" || !S.can("ord")) return msg("ليس لديك صلاحية على هذه الشاشة.", "راجع الإدارة.");
  try { [K, CFG] = await Promise.all([loadStock(S), loadRates()]); } catch (e) { return msg("تعذّر تحميل البيانات.", "اتأكد من الإنترنت وافتح الشاشة من جديد."); }
  if (!K) return msg("بيانات المخزون مش متاحة لحسابك.", "راجع الإدارة.");
  logAct("فتح طلبية الفرع");
  me = allBr() ? -1 : K.branches.indexOf(S.scope);
  if (me < 0 && !allBr()) return msg("حسابك مش مربوط بفرع.", "راجع الإدارة.");
  await openBranch();
})();
