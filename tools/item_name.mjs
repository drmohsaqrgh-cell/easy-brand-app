// The item name as every screen shows it. ICP keeps a shelf code inside some names, mostly the English one: «(1-A2) ADAZIO 300 MG».
// The owner wants it gone from all screens (2027-01-02). Same rule as public/item-name.js. The management PC keeps a copy of this file.
export const cleanName = n => String(n ?? '').replace(/\s*_?\s*\(\s*\d+\s*-\s*[a-z]\s*\d+\s*\)\s*/gi, ' ').trim() || String(n ?? '').trim();
export const itemName = r => cleanName(String(r.ItemNameEn || '').trim() || r.ItemName);
