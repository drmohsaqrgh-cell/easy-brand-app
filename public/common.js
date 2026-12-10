// مشترك بين صفحات البرنامج: الاتصال بـ Firebase وأدوات صغيرة
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signOut, setPersistence, browserLocalPersistence, signInWithEmailAndPassword, sendPasswordResetEmail, EmailAuthProvider, linkWithCredential, updatePassword }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, doc, getDocs, getDoc, setDoc, addDoc, updateDoc, query, where, orderBy, serverTimestamp, Timestamp, writeBatch }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const fs = { collection, doc, getDocs, getDoc, setDoc, addDoc, updateDoc, query, where, orderBy, serverTimestamp, Timestamp, writeBatch };
export const ADMIN_EMAIL = "dr.moh.saqr.gh@gmail.com";

export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// تسجيل دخول مجهول للموظفين (بدون كلمة مرور)
export function anonUser() {
  return new Promise((res, rej) => {
    const off = onAuthStateChanged(auth, u => { if (u) { off(); res(u); } });
    signInAnonymously(auth).catch(rej);
  });
}

// تسجيل دخول الإدارة بحساب Google: نافذة منبثقة على الكمبيوتر، وانتقال كامل للصفحة على الجوال أو التطبيق المثبّت
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
export async function adminLogin() {
  await setPersistence(auth, browserLocalPersistence);
  const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: "select_account" });
  if (standalone || mobile) return signInWithRedirect(auth, p);
  try { const r = await signInWithPopup(auth, p); return checkAdmin(r.user); }
  catch (e) {
    if (["auth/popup-blocked", "auth/popup-closed-by-user", "auth/cancelled-popup-request", "auth/operation-not-supported-in-this-environment"].includes(e.code)) return signInWithRedirect(auth, p);
    throw friendly(e);
  }
}
// دخول الإدارة بالبريد وكلمة المرور (يعمل على كل الجوالات بدون الانتقال إلى Google)
export async function adminEmailLogin(pw) {
  await setPersistence(auth, browserLocalPersistence);
  try { const r = await signInWithEmailAndPassword(auth, ADMIN_EMAIL, pw); return checkAdmin(r.user); }
  catch (e) {
    if (["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-login-credentials"].includes(e.code))
      throw new Error("كلمة المرور غير صحيحة، أو لم تُنشأ بعد. اضغط \"إنشاء أو نسيت كلمة المرور\".");
    if (e.code === "auth/too-many-requests") throw new Error("محاولات كثيرة. انتظر قليلاً ثم حاول مرة أخرى.");
    throw friendly(e);
  }
}
// إرسال رابط إنشاء/تغيير كلمة المرور إلى بريد الإدارة
export const adminResetEmail = () => sendPasswordResetEmail(auth, ADMIN_EMAIL);
// تعيين كلمة مرور وأنت داخل بحساب Google (من الكمبيوتر)
export async function adminSetPassword(pw) {
  const u = auth.currentUser;
  if (u.providerData.some(p => p.providerId === "password")) return updatePassword(u, pw);
  return linkWithCredential(u, EmailAuthProvider.credential(ADMIN_EMAIL, pw));
}
// يُستدعى عند فتح صفحة الإدارة لالتقاط نتيجة الدخول بعد الرجوع من Google
export async function adminRedirectResult() {
  try { const r = await getRedirectResult(auth); if (r) return checkAdmin(r.user); }
  catch (e) { throw friendly(e); }
}
async function checkAdmin(u) {
  if (u.email !== ADMIN_EMAIL) { await signOut(auth); throw new Error(`الحساب ${u.email} ليس حساب الإدارة. ادخل بحساب ${ADMIN_EMAIL}`); }
  return u;
}
function friendly(e) {
  const m = { "auth/unauthorized-domain": "هذا الرابط غير مسموح في إعدادات Firebase.", "auth/network-request-failed": "مشكلة في الإنترنت، حاول مرة أخرى." }[e.code];
  return new Error((m || "تعذّر الدخول.") + (e.code ? ` (${e.code})` : ""));
}
export function currentAdmin(cb) { return onAuthStateChanged(auth, u => cb(u && u.email === ADMIN_EMAIL ? u : null)); }
export const logout = () => signOut(auth);

// تشفير الرقم السري (لا يُحفظ الرقم نفسه أبداً)
export async function pinHash(staffId, pin) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(staffId + ":" + pin));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
}

// المسافة بالمتر بين نقطتين
export function distM(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function getPosition() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error("الجهاز لا يدعم تحديد الموقع"));
    navigator.geolocation.getCurrentPosition(
      p => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      e => rej(new Error(e.code === 1 ? "لم يُسمح للبرنامج باستخدام الموقع. فعّل إذن الموقع من إعدادات المتصفح." : "تعذّر تحديد الموقع، تأكد أن الـ GPS مفعّل وحاول مرة أخرى.")),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  });
}

export const fmtTime = d => d.toLocaleTimeString("ar-SA-u-nu-latn", { hour: "2-digit", minute: "2-digit" });
export const fmtDate = d => d.toLocaleDateString("ar-SA-u-nu-latn-ca-gregory", { weekday: "short", day: "2-digit", month: "2-digit" });
export const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
