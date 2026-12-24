// «جرد الموردين»: the count of one supplier, from the batches of HIS purchase invoices only (owner, 2026-12-24).
// D = { data_time, from, to, branches: [names], sups: [name], cost: bool,
//       items: [[code, name, category, pieces per box, VAT % | null]],
//       bt: [[item, batch no., expiry, price per box before VAT, buy [day, supplier, pieces, ...], [pieces now per branch], mv [day, branch, sold, returned, net movement, ...], {supplier: cost per box}]],
//       pret: [[item, supplier, day, pieces]] }      day = days after `from` (purchases may be before it: negative); quantities in pieces
// A batch number bought from more than one supplier cannot be told apart on the shelf: it is split by the pieces bought from each
// up to that day, as in the purchases report (`shared`, shown as «تقديري»).
const DAY = 864e5, dn = s => Math.round(Date.parse(s + "T00:00:00Z") / DAY);
const NONE = -1;   // no supplier invoice carries this batch (opening stock, old entries)

// share of supplier s in the batch on day d
export function share(buy, s, d) {
  if (!buy.length) return s === NONE ? 1 : 0;
  let mine = 0, all = 0, mineAll = 0, allAll = 0;
  for (let k = 0; k < buy.length; k += 3) { const q = buy[k + 2], me = buy[k + 1] === s; allAll += q; if (me) mineAll += q; if (buy[k] <= d) { all += q; if (me) mine += q; } }
  return all > 0 ? mine / all : mineAll / allAll;
}
export const suppliersOf = buy => { const r = new Set(); for (let k = 1; k < buy.length; k += 3) r.add(buy[k]); return [...r]; };

// one supplier's part of one batch, in boxes; bs = branches counted, a..e = first and last day of the period
function part(D, b, s, bs, a, e) {
  const ratio = D.items[b[0]][3] || 1, buy = b[4], mv = b[6], one = suppliersOf(buy).length < 2, w = d => one ? 1 : share(buy, s, d);
  let now = 0, after = 0, inPer = 0, sold = 0, ret = 0, bought = 0, year = 0, last = null;
  for (const j of bs) now += b[5][j] || 0;
  for (let k = 0; k < mv.length; k += 5) {
    const d = mv[k]; if (!bs.includes(mv[k + 1])) continue;
    if (d > e) after += mv[k + 4]; else if (d >= a) { inPer += mv[k + 4]; const x = w(d); sold += mv[k + 2] * x; ret += mv[k + 3] * x; }
  }
  for (let k = 0; k < buy.length; k += 3) if (buy[k + 1] === s) { if (buy[k] >= a && buy[k] <= e) bought += buy[k + 2]; if (buy[k] >= 0) year += buy[k + 2]; if (last === null || buy[k] > last) last = buy[k]; }
  const close = (now - after) * w(e), open = (now - after - inPer) * w(a - 1);
  return { open: open / ratio, close: close / ratio, now: now * w(1e9) / ratio, gross: sold / ratio, ret: ret / ratio, sold: (sold - ret) / ratio, bought: bought / ratio, year: year / ratio, last, shared: !one };
}
const SUM = ["open", "close", "now", "gross", "ret", "sold", "bought", "year"], some = p => SUM.some(k => Math.abs(p[k]) > 0.004);

// -> [{ i, code, name, cat, price (with VAT), net, vat, cost, open, sold, gross, ret, other, close, now, value, bought, back (returned to him), est,
//       batches: [{ no, exp, price, open, sold, close, now, bought, shared, with: [names] }],
//       others: [{ name, bought, year, sold, now, last (date) }], none: { sold, now } | null }]
export function supCount(D, s, d0, d1, br = -1) {
  const z = dn(D.from), a = dn(d0) - z, e = dn(d1) - z, bs = br < 0 ? D.branches.map((_, j) => j) : [br];
  const by = new Map(); for (const b of D.bt) { const x = by.get(b[0]); if (x) x.push(b); else by.set(b[0], [b]); }
  const back = new Map(); for (const [i, p, d, q] of D.pret) if (p === s && d >= a && d <= e) back.set(i, (back.get(i) || 0) + q);
  const out = [];
  for (const [i, all] of by) {
    if (!all.some(b => suppliersOf(b[4]).includes(s))) continue;
    const it = D.items[i], vat = it[4] > 0 ? it[4] : 0, r = { i, code: it[0], name: it[1], cat: it[2], vat, vknown: it[4] != null, value: 0, est: false, back: (back.get(i) || 0) / (it[3] || 1), batches: [], others: [], none: null };
    for (const k of SUM) r[k] = 0;
    const oth = new Map(); let pick = null;
    for (const b of all) {
      const S = suppliersOf(b[4]);
      for (const p of S.length ? S : [NONE]) {
        const x = part(D, b, p, bs, a, e);
        if (p !== s) { const o = oth.get(p) || { bought: 0, year: 0, sold: 0, now: 0, last: null }; for (const k of ["bought", "year", "sold", "now"]) o[k] += x[k]; if (x.last !== null && (o.last === null || x.last > o.last)) o.last = x.last; oth.set(p, o); continue; }
        // the price and cost shown for the item: his batch in stock that expires first, else his newest one
        const rank = [x.now > 0.004 ? 1 : 0, x.now > 0.004 ? -(Date.parse(b[2]) || 9e15) : x.last]; if (!pick || rank[0] > pick[0][0] || (rank[0] === pick[0][0] && rank[1] > pick[0][1])) pick = [rank, b[3], b[7] ? b[7][s] ?? null : null];
        if (!["open", "close", "now", "gross", "ret", "bought"].some(k => Math.abs(x[k]) > 0.004)) continue;
        for (const k of SUM) r[k] += x[k];
        const price = Math.round(b[3] * (1 + vat / 100) * 100) / 100; r.value += x.sold * price; if (x.shared) r.est = true;
        r.batches.push({ ...x, no: b[1], exp: b[2], price, cost: b[7] ? b[7][s] ?? null : null, with: S.filter(q => q !== s).map(q => D.sups[q]) });
      }
    }
    if (!r.batches.length && !r.back) continue;
    r.net = pick[1]; r.price = Math.round(pick[1] * (1 + vat / 100) * 100) / 100; r.cost = pick[2]; r.other = r.close - r.open + r.sold;
    r.batches.sort((p, q) => (q.now > 0.004) - (p.now > 0.004) || (p.exp < q.exp ? -1 : 1));
    for (const [p, o] of oth) if (some({ ...o, open: 0, close: 0, gross: 0, ret: 0 })) { const x = { ...o, last: o.last === null ? null : new Date((o.last + z) * DAY).toISOString().slice(0, 10) }; if (p === NONE) r.none = x; else r.others.push({ name: D.sups[p], ...x }); }
    r.others.sort((p, q) => q.year - p.year || q.sold - p.sold);
    out.push(r);
  }
  return out.sort((p, q) => q.sold - p.sold || q.now - p.now || (p.name < q.name ? -1 : 1));
}
// suppliers of the drop-down list: [index, name, number of his items], by name
export function supplierList(D) {
  const m = new Map(); for (const b of D.bt) for (const s of suppliersOf(b[4])) { const x = m.get(s) || new Set(); x.add(b[0]); m.set(s, x); }
  return [...m].map(([s, x]) => [s, D.sups[s], x.size]).sort((p, q) => p[1].localeCompare(q[1], "ar"));
}
