// The item name as every screen shows it. ICP keeps a shelf code inside some names, mostly the English one: «(1-A2) ADAZIO 300 MG».
// The owner wants it gone from all screens (2027-01-02). The management PC drops it from everything it uploads (tools/item_name.mjs, same rule);
// this copy covers names saved in Firestore before that: transfer requests, orders, near-expiry and unwanted items.
export const cleanName = n => String(n ?? "").replace(/\s*_?\s*\(\s*\d+\s*-\s*[a-z]\s*\d+\s*\)\s*/gi, " ").trim() || String(n ?? "");
