// «جرد الأصناف»: what every item really sold for and what it earned (owner, 2026-12-27). Cost data: management password with cost only.
// P = dash/brd_* (the detail of «حركة بضاعة الفروع», shape in branchflow-calc.js): per pharmacy, item and day the pieces, the value from the sales invoices
// after every discount, VAT, ICP's own batch cost and the public price. No query, script or document of its own.
// D = dash/cns_* (batches with their suppliers, supcount-calc.js), for the last purchases only.
// The owner asked for a second cost later («متوسط تكلفة الصنف»): only from the deals he enters in Easy Brand, never from what ICP records (2026-12-27).
// Every profit is before VAT. Direct cost = what ICP charged the batch sold; a line ICP has not costed yet (it does it at night) takes the cost of its batch's purchase invoice.
const DAY = 864e5, dn = s => Math.round(Date.parse(s + "T00:00:00Z") / DAY), ds = n => new Date(n * DAY).toISOString().slice(0, 10);
const zero = () => ({ q: 0, net: 0, vat: 0, cost: 0, pub: 0 }), KEYS = ["q", "net", "vat", "cost", "pub"];
const plus = (o, x) => { for (const k of KEYS) o[k] += x[k]; return o; };

const part = (v, c) => v > .005 ? (v - c) / v * 100 : null;
// profit of a set of sales at a cost: of the public price (= the purchase discount), of the real selling price, and the points between them
export function margins(o) {
  const cost = o.cost, profit = o.net - cost, onPub = part(o.pub, cost), onSale = part(o.net, cost);
  return { cost, profit, onPub, onSale, gap: onPub === null || onSale === null ? null : onPub - onSale };
}
export const discount = o => o.pub > .005 ? (1 - o.net / o.pub) * 100 : null;   // what the customers were given off the public price

// the days of a period in at most about 30 columns: days, then weeks, then months
export function buckets(d0, d1) {
  const a = dn(d0), e = dn(d1), n = e - a + 1, out = [];
  if (n <= 14) { for (let d = a; d <= e; d++) out.push([d, d]); return { by: "يوم", out }; }
  if (n <= 190) { for (let d = a; d <= e; d += 7) out.push([d, Math.min(e, d + 6)]); return { by: "أسبوع", out }; }
  for (let d = a; d <= e;) { const s = ds(d), last = Math.round(Date.UTC(+s.slice(0, 4), +s.slice(5, 7), 0) / DAY); out.push([d, Math.min(e, last)]); d = last + 1; }
  return { by: "شهر", out };
}

// sales of the items (codes) from d0 to d1 -> Map code -> { br: [per pharmacy], time: [per bucket, pharmacy br or all], q, net, vat, cost, pub } (boxes; the totals follow br)
export function itemSales(P, codes, ratio, d0, d1, br = -1) {
  const z = dn(P.from), a = Math.max(0, dn(d0) - z), e = dn(d1) - z, B = buckets(d0, d1), ix = new Map(P.it.map((t, i) => [String(t[0]), i])), out = new Map();
  const slot = d => { let k = 0; while (k < B.out.length - 1 && B.out[k][1] < d + z) k++; return k; };
  for (const code of codes) {
    const i = ix.get(String(code)), r = ratio(code) || 1, o = { ...zero(), br: P.sales.map(zero), time: B.out.map(zero) };
    if (i !== undefined) P.sales.forEach((s, j) => {
      const L = s[i] || [];
      for (let k = 0; k < L.length; k += 10) {
        if (L[k] < a || L[k] > e) continue;
        const [q, net, vat, cost, unc, sold, , pub] = L.slice(k + 1, k + 9);
        const miss = net ? Math.max(0, Math.min(1, unc / net)) : cost ? 0 : 1, x = { q: q / r, net: net / 100, vat: vat / 100, cost: (cost + sold * miss) / 100, pub: pub / 100 };
        plus(o.br[j], x); if (br < 0 || br === j) { plus(o, x); plus(o.time[slot(L[k])], x); }
      }
    });
    out.set(String(code), o);
  }
  return { by: B.by, days: B.out.map(([x, y]) => [ds(x), ds(y)]), items: out };
}

// the last purchases of an item, newest first: one line per supplier and day -> [{ d, name, q (boxes, free ones included), unit (before VAT), disc (% off the public price) }]
export function lastBuys(D, code, n = 3) {
  const i = D.items.findIndex(t => String(t[0]) === String(code)), z = dn(D.from), m = new Map(); if (i < 0) return [];
  const r = D.items[i][3] || 1;
  for (const b of D.bt) { if (b[0] !== i) continue; for (let k = 0; k < b[4].length; k += 3) { const s = b[4][k + 1], c = b[8] ? b[8][s] : null; if (s < 0) continue; const key = b[4][k] + "|" + s, o = m.get(key) || { t: b[4][k], s, q: 0, v: 0, p: 0, known: true }, q = b[4][k + 2] / r; o.q += q; o.p += q * b[3]; if (c == null) o.known = false; else o.v += q * c; m.set(key, o); } }
  return [...m.values()].sort((x, y) => y.t - x.t).slice(0, n).map(o => ({ d: ds(o.t + z), name: D.sups[o.s], q: o.q, unit: o.known ? o.v / o.q : null, disc: o.known && o.p > 0 ? (1 - o.v / o.p) * 100 : null }));
}
