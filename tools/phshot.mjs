// «صوّر الأصناف» on the management PC (owner, 2026-12-29). Every run it
//   1. cuts the background out of the new branch photos (photo_cut.mjs, on this PC only) for the review screen;
//   2. publishes the approved ones, so they show beside the item (photo.js) after the next inventory upload.
// Everything uploaded is AES-GCM encrypted with the key of the item photos (photos.json) into Firestore `dash` (phc_* = cut picture for the
// review, ph_* = published picture) by the same uploader account as the other data. Nothing is deleted.
// node phshot.mjs <_نظام folder>                    needs EB_UPLOADER_PW, silueta.onnx, onnxruntime-node and sharp
// node phshot.mjs <_نظام folder> --trial <folder>   sends nothing: saves before | after of the branch photos in that folder
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SIZE, cutter } from './photo_cut.mjs';
const [, , SYS, flag, DIR] = process.argv, TRIAL = flag === '--trial' ? DIR : '';
const API_KEY = 'AIzaSyD96bvj4fblhHn5kb546xepydnPZ5-Kd8s', PROJECT = 'easy-brand-pharmacy', UPLOADER = 'uploader@easy-brand-pharmacy.app';
const DOCS = `${process.env.EB_FS_ROOT || 'https://firestore.googleapis.com'}/v1/projects/${PROJECT}/databases/(default)/documents`;   // EB_FS_ROOT / EB_FS_TOKEN: tests on the emulator
const stamp = () => new Date().toLocaleString('sv'), log = m => { const t = stamp() + ' photos: ' + m; console.log(t); if (!TRIAL) try { fs.appendFileSync(path.join(SYS, 'export_log.txt'), t + '\n'); } catch {} };
const load = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(SYS, f), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return d; throw e; } };
const save = (f, o) => { const p = path.join(SYS, f); fs.writeFileSync(p + '.tmp', JSON.stringify(o)); fs.renameSync(p + '.tmp', p); };
let H = {};
async function call(url, body, method) {
  for (let t = 1; ; t++) {
    let r = null, why = '';
    try { r = await fetch(url, { method: method || (body ? 'POST' : 'GET'), headers: { ...H, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60000) }); if (r.ok) return await r.json(); why = `${r.status} ${(await r.text()).slice(0, 200)}`; }
    catch (e) { why = String(e && e.message || e); }
    if (r && r.status === 404) return null;
    if ((r && r.status < 500 && r.status !== 429) || t >= 4) throw new Error(why);
    await new Promise(z => setTimeout(z, 3000 * t));
  }
}
const ms = t => Date.parse(t.replace(/(\.\d{3})\d*Z$/, '$1Z'));   // the milliseconds the page sees (Timestamp.toMillis)
async function changed(since) {   // only what changed since the last run
  const upd = { fieldPath: 'upd' }, q = { from: [{ collectionId: 'item_ph' }], orderBy: [{ field: upd }], limit: 500, ...(since ? { where: { fieldFilter: { field: upd, op: 'GREATER_THAN', value: { timestampValue: since } } } } : {}) };
  return (await call(DOCS + ':runQuery', { structuredQuery: q })).filter(x => x.document).map(({ document: { name, fields: f } }) => ({ code: name.split('/').pop(), status: f.status.stringValue, note: f.note ? f.note.stringValue : '', at: ms(f.at.timestampValue), upd: f.upd.timestampValue }));
}
const original = async code => { const d = await call(`${DOCS}/item_ph_img/${code}`); if (!d) throw new Error('no picture'); return Buffer.from(d.fields.img.bytesValue, 'base64'); };

let sharp = null, cutFn = null;   // loaded only when there is a photo to work on
const lib = async () => sharp ||= (await import('sharp')).default;
const cut = async raw => { cutFn ||= await cutter(path.join(SYS, 'silueta.onnx'), { ort: (await import('onnxruntime-node')).default, sharp: await lib() }); return cutFn(raw); };
const pic = rgb => sharp(rgb, { raw: { width: SIZE, height: SIZE, channels: 3 } });

async function main() {
  if (process.env.EB_FS_TOKEN) H = { Authorization: 'Bearer ' + process.env.EB_FS_TOKEN };
  else {
    if (!process.env.EB_UPLOADER_PW) throw new Error('uploader password missing (EB_UPLOADER_PW)');
    H = { Authorization: 'Bearer ' + (await call(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`, { email: UPLOADER, password: process.env.EB_UPLOADER_PW, returnSecureToken: true })).idToken };
  }
  if (TRIAL) {
    fs.mkdirSync(TRIAL, { recursive: true }); await lib(); let n = 0;
    for (const m of await changed('')) {
      const raw = await original(m.code), c = await cut(raw), a = await sharp(raw).rotate().resize(SIZE, SIZE, { fit: 'contain', background: '#fff' }).toBuffer();
      await sharp({ create: { width: SIZE * 2 + 20, height: SIZE, channels: 3, background: '#888' } }).composite([{ input: a, left: 0, top: 0 }, { input: await pic(c.rgb).png().toBuffer(), left: SIZE + 20, top: 0 }]).jpeg({ quality: 90 }).toFile(path.join(TRIAL, `${m.code}${c.ok ? '' : ' (محتاجة مراجعة)'}.jpg`)); n++;
    }
    return log(n + ' branch photos in the trial folder, nothing sent');
  }
  const J0 = load('photos.json', null); if (!J0 || !/^[0-9a-f]{64}$/.test(J0.k)) throw new Error('photos.json is missing or broken');
  const K = Buffer.from(J0.k, 'hex'), st = load('phshot_state.json', { since: '', cut: {}, pub: {} }), n = { cut: 0, pub: 0, off: 0 };
  const put = (pre, t, raw, more = {}) => {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', K, iv), d = Buffer.concat([iv, c.update(raw), c.final(), c.getAuthTag()]);
    return call(`${DOCS}/dash/${pre}${crypto.createHmac('sha256', K).update(t).digest('hex').slice(0, 24)}`, { fields: { d: { bytesValue: d.toString('base64') }, ...more } }, 'PATCH');
  };
  const sum = () => { if (n.cut || n.pub || n.off) log(`${n.cut} cut, ${n.pub} published, ${n.off} taken off`); };
  for (const m of await changed(st.since)) {
    try {
      let raw = null, c = null; await lib();
      const need = m.status === 'ok' && JSON.stringify(st.pub[m.code]) !== JSON.stringify([m.at, m.note]);
      if (['new', 'ok'].includes(m.status) && (st.cut[m.code] !== m.at || need)) raw = await original(m.code);
      if (raw && (st.cut[m.code] !== m.at || m.note === 'cut')) c = await cut(raw);
      if (c && st.cut[m.code] !== m.at) { await put('phc_', `c${m.code}.${m.at}`, await pic(c.rgb).webp({ quality: 82 }).toBuffer(), { ok: { booleanValue: c.ok } }); st.cut[m.code] = m.at; n.cut++; }
      if (need) {
        const src = m.note === 'cut' ? await pic(c.rgb).png().toBuffer() : raw, J = load('photos.json', null), old = J.c[m.code], v = old ? old[0] + 1 : 1, ref = v === 1 ? m.code : `${m.code}.${v}`;
        for (const [t, s] of [['s', 160], ['l', SIZE]]) await put('ph_', t + ref, await sharp(src).rotate().resize(s, s, { fit: 'contain', background: '#fff' }).webp({ quality: 80 }).toBuffer());
        J.c[m.code] = [v, crypto.createHash('sha256').update(src).digest('hex').slice(0, 16), 'f']; save('photos.json', J);   // f: in Firestore, not a file in public/ph
        st.pub[m.code] = [m.at, m.note]; n.pub++;
      }
      if (m.status === 'redo' && st.pub[m.code]) {   // approved by mistake: off the screens until the next approval
        const J = load('photos.json', null); J.c[m.code] = [...J.c[m.code].slice(0, 2), 'x']; save('photos.json', J); delete st.pub[m.code]; n.off++;
      }
    } catch (e) { sum(); throw new Error(`${m.code}: ${e.message}`); }   // the next run starts again from this photo
    st.since = m.upd; save('phshot_state.json', st);
  }
  sum();
}
main().catch(e => { log('ERROR ' + e.message); process.exitCode = 1; });
