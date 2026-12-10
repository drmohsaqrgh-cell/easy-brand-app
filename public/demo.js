// Demo mode: open any page with ?demo=1 to use the invented data in /demo (no real company data).
// Demo passwords: management "demo", branches "demo1".."demo5".
window.EB_DEMO = /[?&]demo=1\b/.test(location.search);
window.EB_LS = window.EB_DEMO ? 'eb_demo' : 'eb_dash';
window.EB_URL = (fs, id, key) => window.EB_DEMO ? 'demo/' + id + '.json' : fs + id + '?key=' + key;
if (window.EB_DEMO) document.addEventListener('DOMContentLoaded', () => {
  document.body.insertAdjacentHTML('afterbegin', '<div style="position:sticky;top:0;z-index:99;background:#b45309;color:#fff;text-align:center;font:600 14px/1.6 inherit;padding:6px 10px">نسخة تجريبية ببيانات وهمية: كلمة المرور demo للإدارة، أو demo1 إلى demo5 للفروع</div>');
  for (const a of document.querySelectorAll('a[href$=".html"]')) a.href = a.getAttribute('href') + '?demo=1';
});
