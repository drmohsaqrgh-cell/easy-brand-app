# Rules for anyone (human or AI) changing this app

Easy Brand pharmacies web app (Firebase Hosting, plain HTML/CSS/JS, Arabic, RTL). Every change goes through a pull request and is reviewed before it is published.

## How the data works (do not break this)
- `sales.html` and `inventory.html` read encrypted documents from Firestore collection `dash` (`current`, `arch_*`, `inv_index`, `inv_p*`).
- The data is encrypted on the management PC with AES-256-GCM, key = PBKDF2-SHA256 (250000 iterations) of a branch or management password. The page decrypts it in the browser with WebCrypto; inventory data is also gzip-compressed (DecompressionStream).
- Management password -> all branches, cost values included. Branch password -> that branch only, public prices only (cost fields are null).
- The remembered password is kept in `localStorage` key `eb_dash`, shared by both pages.

## Demo mode
- `public/demo.js` + `?demo=1` makes the pages read invented data from `public/demo/*.json` (passwords `demo`, `demo1`..`demo5`).
- `public/demo/` must only ever contain output of `tools/make_demo.mjs` (synthetic). If you change the data shape, update the generator too.

## Never
1. Send decrypted data, passwords or anything typed by the user to any server, URL, analytics, logging or third-party service.
2. Add scripts, fonts, images or libraries from a new external domain. Allowed today: `fonts.googleapis.com`, `fonts.gstatic.com`, `www.gstatic.com` (Firebase SDK), `cdn.jsdelivr.net/npm/xlsx@0.18.5` (Excel export), `firestore.googleapis.com`, `identitytoolkit.googleapis.com`.
3. Show cost / profit / margin to a branch login, or show a branch data of another branch beyond what it shows today.
4. Weaken the encryption, the password check, or `firestore.rules`.
5. Commit passwords, keys, tokens, credential files or real exported data.

## Always
- Keep Arabic text and right-to-left layout; test on a phone-width screen (390px).
- Keep the service worker cache name in `public/sw.js` (`eb-vNN`) increasing by 1 when pages change, so phones get the new version.
- One focused change per pull request, with a short Arabic description of what the user should see.
