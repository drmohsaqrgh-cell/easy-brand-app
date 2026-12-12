// «طلب تطوير»: a floating button for the OWNER only, on every screen of the app.
// It opens a small window to write what should change on this screen; the request is saved in Firestore
// (dev_req, owner-only in firestore.rules) and Claude reads and implements the open requests later.
// The window also opens the Claude conversation in a new tab. Demo mode keeps requests in this browser.
import { getSession } from "./auth.js";
import { db, fs } from "./common.js";

export const CLAUDE_URL = "https://claude.ai/code/session_01VY88E4nQjrGDzEft5QzWS4";
const NAMES = { "index.html": "الرئيسية", "sales.html": "داشبورد المبيعات", "inventory.html": "المخزون والنواقص", "purchasing.html": "المشتريات والمستحقات",
  "attendance.html": "تسجيل الدوام", "admin.html": "إعدادات الدوام", "users.html": "المستخدمون والصلاحيات", "dev.html": "طلبات التطوير" };
const file = location.pathname.split("/").pop() || "index.html";
export const SCREEN = new URLSearchParams(location.search).get("s") === "trans" ? "تحويلات الفروع" : (NAMES[file] || document.title);
const PATH = file + (new URLSearchParams(location.search).get("s") ? "?s=" + new URLSearchParams(location.search).get("s") : "");

// ---------- storage: Firestore, or this browser in demo mode ----------
const DK = "eb_demo_dev";
const dLoad = () => { try { return JSON.parse(localStorage.getItem(DK)) || []; } catch (e) { return []; } };
const dSave = a => { try { localStorage.setItem(DK, JSON.stringify(a)); } catch (e) {} };
const toMs = t => t && t.toMillis ? t.toMillis() : (typeof t === "number" ? t : null);
export const DEV = {
  async add(text, screen = SCREEN, path = PATH) {
    const d = { text: String(text).slice(0, 2000), screen: String(screen).slice(0, 80), path: String(path).slice(0, 120), status: "new" };
    if (window.EB_DEMO) { const a = dLoad(); a.push({ ...d, id: "d" + Date.now(), at: Date.now() }); dSave(a); return; }
    await fs.addDoc(fs.collection(db, "dev_req"), { ...d, at: fs.serverTimestamp() });
  },
  async list() {
    if (window.EB_DEMO) return dLoad();
    const s = await fs.getDocs(fs.collection(db, "dev_req"));
    return s.docs.map(x => ({ ...x.data(), id: x.id, at: toMs(x.data().at), doneAt: toMs(x.data().doneAt) }));
  },
  async set(id, patch) {
    if (window.EB_DEMO) { const a = dLoad(), r = a.find(x => x.id === id); if (r) Object.assign(r, patch); dSave(a); return; }
    await fs.updateDoc(fs.doc(db, "dev_req", id), patch);
  },
};

// ---------- the floating button and its window ----------
const CSS = `
#ebdev-b{position:fixed;left:16px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:60;display:flex;align-items:center;gap:6px;border:0;border-radius:999px;background:#10231e;color:#fff;font:700 14px/1 "IBM Plex Sans Arabic",Tahoma,sans-serif;padding:0 16px;min-height:46px;box-shadow:0 8px 24px #0004;cursor:pointer}
#ebdev-b svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
#ebdev-w{position:fixed;inset:0;z-index:61;background:#0006;display:none;align-items:flex-end;justify-content:center;padding:12px}
#ebdev-w.on{display:flex}
#ebdev-w .p{background:#fff;color:#10231e;border-radius:18px;width:min(520px,100%);padding:18px;font:15px/1.55 "IBM Plex Sans Arabic",Tahoma,sans-serif;direction:rtl;box-shadow:0 20px 60px #0005;max-height:90vh;overflow:auto}
#ebdev-w h2{margin:0 0 4px;font-size:19px}#ebdev-w .m{color:#5b6f69;font-size:13px}
#ebdev-w textarea{display:block;width:100%;box-sizing:border-box;margin:10px 0;font:inherit;padding:10px 12px;border:1.5px solid #dfe8e5;border-radius:12px;min-height:130px;resize:vertical}
#ebdev-w .r{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
#ebdev-w button,#ebdev-w a.k{font:inherit;font-weight:700;border-radius:12px;min-height:44px;padding:0 16px;cursor:pointer;display:inline-flex;align-items:center;text-decoration:none}
#ebdev-w .s{border:0;background:#1d3c8f;color:#fff}#ebdev-w .g{border:1.5px solid #dfe8e5;background:#fff;color:#1d3c8f}
#ebdev-w .x{margin-inline-start:auto;border:0;background:none;color:#5b6f69}
#ebdev-w .ok{color:#13865f;font-size:14px;min-height:20px;margin-top:8px}
@media print{#ebdev-b,#ebdev-w{display:none!important}}`;
const IC = '<svg viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/></svg>';
const listUrl = "dev.html" + (window.EB_DEMO ? "?demo=1" : "");

function mount() {
  const st = document.createElement("style"); st.textContent = CSS; document.head.appendChild(st);
  document.body.insertAdjacentHTML("beforeend", `<button id="ebdev-b" type="button" aria-haspopup="dialog">${IC} طلب تطوير</button>
   <div id="ebdev-w" role="dialog" aria-modal="true" aria-labelledby="ebdev-t"><div class="p">
    <div class="r"><h2 id="ebdev-t">طلب تطوير</h2><button type="button" class="x" id="ebdev-x" aria-label="إغلاق">إغلاق</button></div>
    <div class="m">الشاشة: <b id="ebdev-sc"></b> · يظهر هذا الزر لك وحدك.</div>
    <textarea id="ebdev-q" maxlength="2000" placeholder="اكتب ما تريد تغييره أو إضافته في هذه الشاشة، مثلًا: أضف عمودًا للتاريخ في جدول التحويلات"></textarea>
    <div class="r"><button type="button" class="s" id="ebdev-s">إرسال الطلب</button>
     <a class="k g" href="${CLAUDE_URL}" target="_blank" rel="noopener">محادثة Claude</a>
     <a class="k g" href="${listUrl}">كل الطلبات</a></div>
    <div class="ok" id="ebdev-ok" role="status" aria-live="polite"></div>
   </div></div>`);
  const $ = id => document.getElementById(id), w = $("ebdev-w");
  const open = () => { $("ebdev-sc").textContent = SCREEN; $("ebdev-ok").textContent = ""; w.classList.add("on"); setTimeout(() => $("ebdev-q").focus(), 50); };
  const close = () => { w.classList.remove("on"); $("ebdev-b").focus(); };
  $("ebdev-b").onclick = open; $("ebdev-x").onclick = close;
  w.addEventListener("click", e => { if (e.target === w) close(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && w.classList.contains("on")) close(); });
  $("ebdev-s").onclick = async () => {
    const t = $("ebdev-q").value.trim(); if (!t) { $("ebdev-ok").textContent = "اكتب الطلب أولًا."; return; }
    const b = $("ebdev-s"); b.disabled = true; b.textContent = "جارٍ الإرسال…";
    try { await DEV.add(t); $("ebdev-q").value = ""; $("ebdev-ok").textContent = "✓ حُفظ الطلب. سينفّذه Claude تلقائيًا خلال ساعة، وتجد ردّه في «كل الطلبات»."; }
    catch (e) { $("ebdev-ok").textContent = "تعذّر الحفظ. تأكد من الاتصال بالإنترنت."; }
    b.disabled = false; b.textContent = "إرسال الطلب";
  };
}

// only for the owner (also the demo management login), never for branches or managers
async function check() {
  let s = null;
  // pages that load session.js already have the session; elsewhere ask auth.js directly
  try { s = document.querySelector('script[src="session.js"]') && window.EB_SESS ? await window.EB_SESS() : null; if (!s) s = await getSession(); } catch (e) {}
  if (!s || !s.owner || document.getElementById("ebdev-b")) return;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
}
check();
addEventListener("eb-session", check);   // index.html signals a sign-in without reloading
