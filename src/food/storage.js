import { supabase } from './supabase.js';
import { photoSet, photoKeys } from './db.js';

const BUCKET = 'photos';

// ── base64 ↔ Blob helpers ──────────────────────────────────────────────────
function base64ToBlob(base64) {
  const [header, data] = base64.split(',');
  const mime = header.match(/:(.*?);/)[1];
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  return new Blob([bytes], { type: mime });
}

function blobToBase64(blob) {
  return new Promise(resolve => {
    const r = new FileReader();
    r.onload = e => resolve(e.target.result);
    r.readAsDataURL(blob);
  });
}

// ── URL-safe base64 for storage filenames ──────────────────────────────────
export const encodeKey = key =>
  btoa(key).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

export const decodeKey = enc => {
  const pad = enc.length % 4 ? '='.repeat(4 - enc.length % 4) : '';
  return atob((enc + pad).replace(/-/g, '+').replace(/_/g, '/'));
};

// ── Upload one photo to Supabase Storage ──────────────────────────────────
export async function storageUpload(userId, idbKey, base64) {
  if (!userId || !base64) return;
  try {
    const blob = base64ToBlob(base64);
    const { error } = await supabase.storage.from(BUCKET).upload(
      `${userId}/${encodeKey(idbKey)}`,
      blob,
      { upsert: true, contentType: blob.type }
    );
    if (error) console.error('[Storage] upload error:', error);
  } catch (e) {
    console.error('[Storage] upload exception:', e);
  }
}

// ── Delete one photo from Supabase Storage ────────────────────────────────
export async function storageDelete(userId, idbKey) {
  if (!userId) return;
  try {
    await supabase.storage.from(BUCKET).remove([`${userId}/${encodeKey(idbKey)}`]);
  } catch {}
}

// ── Sync all missing cloud photos down into IndexedDB ─────────────────────
// Returns updated { slots, meals } photo state, or null if nothing changed.
/*
 * Bring down photos this phone doesn't have (taken on another device, or after
 * the phone's copy was cleared). Rewritten in the merge (2026-11-29):
 *   - pages through the folder, so there is no 1,000-photo ceiling;
 *   - compares keys only, never reading the photos themselves into memory;
 *   - runs at most once a day unless forced (a restore forces it), in the
 *     background — nothing waits on it.
 * Returns the IndexedDB keys it added, so the caller can refresh what is shown.
 */
export const PHOTO_SYNC_KEY = 'food-photo-sync-at';
export const PHOTO_SYNC_EVERY_MS = 24 * 60 * 60 * 1000;
export const LIST_PAGE = 1000;

/** @param {any} client a Supabase client, or anything with the same storage.from().list() */
export async function listAllPhotos(client, userId, page = LIST_PAGE) {
  const out = [];
  for (let offset = 0; ; offset += page) {
    const { data, error } = await client.storage.from(BUCKET).list(userId, { limit: page, offset });
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < page) return out;
  }
}

// Cloud file names → IndexedDB keys the phone lacks. Unreadable names are skipped.
export function missingKeys(fileNames, haveKeys) {
  const have = new Set(haveKeys);
  const out = [];
  for (const name of fileNames) {
    let key;
    try { key = decodeKey(name); } catch { continue; }
    if (!/^(slot|meal):/.test(key)) continue;
    if (!have.has(key)) out.push({ name, key });
  }
  return out;
}

/**
 * @param {string | undefined | null} userId
 * @param {{ force?: boolean, client?: any, now?: number }} [opts]
 */
export async function storageSync(userId, { force = false, client = supabase, now = Date.now() } = {}) {
  if (!userId || !client) return [];
  try {
    if (!force) {
      const last = Number(localStorage.getItem(PHOTO_SYNC_KEY) || 0);
      if (now - last < PHOTO_SYNC_EVERY_MS) return [];
    }
    const files = await listAllPhotos(client, userId);
    const missing = missingKeys(files.map(f => f.name), await photoKeys());
    const added = [];
    let failed = 0;
    // a few at a time: a new phone can be missing hundreds
    for (let i = 0; i < missing.length; i += 6) {
      await Promise.all(missing.slice(i, i + 6).map(async ({ name, key }) => {
        try {
          const { data: blob } = await client.storage.from(BUCKET).download(`${userId}/${name}`);
          if (!blob) { failed++; return; }
          await photoSet(key, await blobToBase64(blob));
          added.push(key);
        } catch { failed++; }
      }));
    }
    // only a complete check counts for the day: a failed download is retried next launch
    if (!failed) { try { localStorage.setItem(PHOTO_SYNC_KEY, String(now)); } catch {} }
    return added;
  } catch (e) {
    console.error('[Storage] sync error:', e);
    return [];
  }
}

// ── Upload every photo in an { slots, meals } object ─────────────────────
export async function storageUploadAll(userId, allPhotos) {
  if (!userId) return;
  const uploads = [];
  Object.entries(allPhotos.slots || {}).forEach(([date, slotMap]) =>
    Object.entries(slotMap).forEach(([slot, photo]) =>
      uploads.push(storageUpload(userId, `slot:${date}:${slot}`, photo))
    )
  );
  Object.entries(allPhotos.meals || {}).forEach(([id, photo]) =>
    uploads.push(storageUpload(userId, `meal:${id}`, photo))
  );
  await Promise.all(uploads);
}

/**
 * One photo from the cloud backup, as a data URL, or null when it isn't there
 * (or the cloud can't be reached). Used before a meal's first photo is saved,
 * so an original that only the cloud holds is never uploaded over.
 * @param {string} userId
 * @param {string} key
 * @param {any} [client]
 */
export async function storageFetch(userId, key, client = supabase) {
  if (!userId || !client || !key) return null;
  try {
    const { data: blob, error } = await client.storage.from(BUCKET).download(`${userId}/${encodeKey(key)}`);
    if (error || !blob) return null;
    return await blobToBase64(blob);
  } catch {
    return null;
  }
}
