// Demo data of «اعمل طلبية الفرع» (?demo=1), made from the demo count (invented numbers) with the same build as the management PC.
// Called at the end of make_demo.mjs, or alone: node tools/make_demo_orders.mjs -> public/demo/ord_*.json ("demo": every pharmacy; "demo1".."demo5": its own only)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { buildOrders, sealOrders, otherItems } from './orders_build.mjs';

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'public', 'demo');
const get = id => JSON.parse(fs.readFileSync(path.join(OUT, id + '.json'), 'utf8')).fields;
const v = JSON.parse(get('cnt_index').vault.stringValue), un = (key, i, c) => { const b = Buffer.from(c, 'base64'), h = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(i, 'base64')); h.setAuthTag(b.subarray(-16)); return Buffer.concat([h.update(b.subarray(0, -16)), h.final()]); };
const e = v.entries[0], C = JSON.parse(zlib.gunzipSync(un(crypto.pbkdf2Sync('demo', Buffer.from(e.s, 'base64'), v.iter, 32, 'sha256'), e.i, e.parts.map(p => get(p).part.stringValue).join(''))));
const items = new Map(), open = [], moves = [], sales = [], returns = [], batches = [], d0 = Date.parse(C.from), last = Math.round((Date.parse(C.to) - d0) / 864e5);
C.items.forEach((x, i) => {
  const id = String(i); items.set(id, { code: x[0], name: x[1], cat: x[2], ratio: 1 });
  C.branches.forEach((_, j) => { open.push({ BranchId: j, ItemId: id, bal: C.cur[i][j] - C.mv[i].reduce((a, _, k) => a + (k % 5 === 0 && C.mv[i][k + 1] === j ? C.mv[i][k + 4] : 0), 0) }); if ((i * 7 + j) % 37 === 0) batches.push({ BranchId: j, ItemId: id, ExpiryDate: '2027-01-05', Balance: 1 }); });
  for (let k = 0; k < C.mv[i].length; k += 5) { const [d, j, so, re, net] = C.mv[i].slice(k, k + 5), r = { BranchId: j, ItemId: id, d: new Date(d0 + d * 864e5).toISOString().slice(0, 10) }; moves.push({ ...r, net }); if (so) sales.push({ ...r, q: so * (i % 7 !== 0 && d > last - 30 ? 2 : 1) });   // some items sell faster in the last month: shows the alert
    if (re) returns.push({ ...r, q: re }); }
});
// sold months ago and out of stock everywhere (not in the inventory list), and items that were never sold: both must be found by «إضافة صنف»
items.set('old', { code: '9100050', name: 'DEMO DOgma 50 MG 30 CAP', cat: 'دواء', ratio: 1, p: 21.4 }); sales.push({ BranchId: 0, ItemId: 'old', d: new Date(d0 + (last - 150) * 864e5).toISOString().slice(0, 10), q: 4 });
for (let i = 0; i < 40; i++) items.set('n' + i, { code: String(9200000 + i), name: `DEMO NEver ${i + 1}00 ML CREAM`, cat: i % 2 ? 'تجميل' : 'دواء', ratio: 1, p: 10 + i, on: i !== 6 });
const sets = buildOrders({ pharm: C.branches.map((_, j) => j), branches: C.branches, items, open, moves, sales, returns, batches }, C.to);
const { vault, docs } = sealOrders(sets, [['demo', sets.map((_, j) => j)], ...sets.map((_, j) => ['demo' + (j + 1), [j]])], '', otherItems(items, sets));
const write = (id, o) => fs.writeFileSync(path.join(OUT, id + '.json'), JSON.stringify({ fields: Object.fromEntries(Object.entries(o).map(([k, x]) => [k, { stringValue: String(x) }])) }));
for (const [id, part] of Object.entries(docs)) write(id, { part });
write('ord_index', { vault, stamp: C.to, data_time: C.data_time });
console.log('orders demo:', sets.map(s => s.items.length).join(' '), 'items,', Math.round(Object.values(docs).reduce((a, x) => a + x.length, 0) / 1024) + ' KB');
