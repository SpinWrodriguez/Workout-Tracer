import { toArr, one } from './constants.js';

/*
 * Every item ever logged, one entry per name, so a meal that was never starred
 * can still be found and re-added without paging back week by week.
 *
 * Keyed by lower-cased name: "Scrambled eggs on toast" logged 43 times is one
 * row, carrying its most recent macros (portions drift, the latest is the best
 * guess for today) and how often it was eaten. The day being edited is left
 * out, since its items are already on screen.
 */
export function pastMealIndex(selections, excludeDate) {
  const byName = new Map();
  for (const date of Object.keys(selections || {}).sort()) {
    if (date === excludeDate) continue;
    for (const [slot, items] of Object.entries(selections[date] || {})) {
      toArr(items).forEach((v, idx) => {
        const o = one(v);
        const name = o?.n?.trim();
        if (!o || o.skip || !name) return;
        const key = name.toLowerCase();
        const prev = byName.get(key);
        // Dates are walked oldest first, so the last write is the latest version
        byName.set(key, { item: o, date, slot, idx, count: (prev?.count || 0) + 1 });
      });
    }
  }
  return [...byName.values()].sort((a, b) => b.date.localeCompare(a.date) || b.count - a.count);
}

/**
 * Most recent first. Every word of the query must appear somewhere in the name,
 * in any order, so "chicken sub" finds "Double chicken sub".
 */
/** @param {{ limit?: number, exclude?: Set<string> }} [opts] */
export function searchPastMeals(index, query, { limit = 10, exclude } = {}) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const entry of index) {
    const name = entry.item.n.toLowerCase();
    if (exclude?.has(name.trim())) continue;
    if (words.every(w => name.includes(w))) out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
}
