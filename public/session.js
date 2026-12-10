// Loaded by sales.html and inventory.html: hands the signed-in session (or null) to the page's own script.
import { getSession, logoutAll, logAct } from "./auth.js";
window.EB_LOGOUT = logoutAll;
window.EB_LOG = logAct;
getSession().then(s => window.EB_SESS_SET(s), () => window.EB_SESS_SET(null));
