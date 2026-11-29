import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { STORE, SLOTS, OPT, toArr, one, sumSlot, isSkipOnly, getDayMeta, getWeekStart, getWeekDates, localDateISO, dateToLocalISO, shiftISO, isWeekendISO } from '../constants.js';
import { freshData, normalizeData, extractOldPhotos } from '../data.js';
import { photoSet, photoDel, photoClear, photoGetAll, photoGet, photoGetPrefix } from '../db.js';
import { supabase } from '../supabase.js';
import { storageUpload, storageDelete, storageSync, storageUploadAll, storageFetch, PHOTO_SYNC_KEY } from '../storage.js';
import { useLiveQuery } from 'dexie-react-hooks';
import { db as workoutDb } from '../../db/db';
import { AUTO_ACTIVITY_FROM, workoutEntries, activityByDate } from '../autoActivity.js';

export function useAppData(userId = null) {
  const [data, setData] = useState(() => {
    try { const s = localStorage.getItem(STORE); if (s) return normalizeData(JSON.parse(s)); } catch {}
    return freshData();
  });
  const today = localDateISO();
  const [day,    setDay]    = useState(today);
  const [tab,    setTab]    = useState('plan');
  const [wInput, setWInput] = useState('');
  const [waistInput, setWaistInput] = useState('');

  // Photo state — backed by IndexedDB, not localStorage
  const [slotPhotos, setSlotPhotos] = useState({});  // { date: { slotKey: base64 } }
  const [mealPhotos, setMealPhotos] = useState({});   // { mealId: base64 }

  /* ── photos on demand (merged app, 2026-11-29) ──
     Only the days a screen shows are read from the phone's store: the visible
     week, plus whatever days a past-meal search lists. `loadedDates` remembers
     which days are already in memory. */
  const loadedDates = useRef(new Set());
  /* A slot photo set or removed in memory is "dirty" until its IndexedDB write
     lands, and `touchedAt` records when it changed. A day's read then keeps the
     memory state of any slot that is dirty or changed after the read began —
     so a just-deleted photo cannot reappear from a stale read, and a just-added
     one is not wiped by a forced reload. Every other slot takes the stored copy. */
  const dirtySlots = useRef(new Set());
  const touchedAt = useRef(new Map());
  const touchSlot = (date, slot, write) => {
    const k = `${date}:${slot}`;
    touchedAt.current.set(k, Date.now());
    dirtySlots.current.add(k);
    write.finally(() => dirtySlots.current.delete(k));
  };
  const [photoEpoch, setPhotoEpoch] = useState(0);
  const ensurePhotos = useCallback(async (dates, force = false) => {
    const need = [...new Set(dates)].filter(d => d && (force || !loadedDates.current.has(d)));
    if (!need.length) return;
    need.forEach(d => loadedDates.current.add(d));
    const startedAt = Date.now();
    try {
      const found = await Promise.all(need.map(d => photoGetPrefix(`slot:${d}:`)));
      setSlotPhotos(p => {
        const next = { ...p };
        need.forEach((d, i) => {
          const stored = {};
          Object.entries(found[i]).forEach(([key, val]) => { stored[key.split(':')[2]] = val; });
          const mem = p[d] || {};
          const merged = {};
          for (const slot of new Set([...Object.keys(stored), ...Object.keys(mem)])) {
            const k = `${d}:${slot}`;
            const memoryWins = dirtySlots.current.has(k) || (touchedAt.current.get(k) || 0) >= startedAt;
            if (memoryWins) { if (slot in mem) merged[slot] = mem[slot]; }
            else if (slot in stored) merged[slot] = stored[slot];
            else if (!force && slot in mem) merged[slot] = mem[slot];
          }
          next[d] = merged;
        });
        return next;
      });
    } catch {
      need.forEach(d => loadedDates.current.delete(d));
    }
  }, []);
  const reloadMealPhotos = useCallback(async () => {
    try {
      const found = await photoGetPrefix('meal:');
      const meals = {};
      Object.entries(found).forEach(([key, val]) => { meals[key.slice('meal:'.length)] = val; });
      setMealPhotos(meals);
    } catch {}
  }, []);
  const reloadPhotos = useCallback(async () => {
    const dates = [...loadedDates.current];
    setSlotPhotos({});
    loadedDates.current.clear();
    await Promise.all([reloadMealPhotos(), ensurePhotos(dates)]);
  }, [ensurePhotos, reloadMealPhotos]);
  // after the cloud check: refresh only the days (and the library) it touched
  const refreshAdded = useCallback(keys => {
    if (!keys?.length) return;
    if (keys.some(k => k.startsWith('meal:'))) reloadMealPhotos();
    const days = [...new Set(keys.filter(k => k.startsWith('slot:')).map(k => k.split(':')[1]))]
      .filter(d => loadedDates.current.has(d) || visibleWeek.current.includes(d));
    if (days.length) ensurePhotos(days, true);
  }, [ensurePhotos, reloadMealPhotos]);

  // Persist text data only — photos are in IndexedDB
  useEffect(() => {
    try {
      localStorage.setItem(STORE, JSON.stringify(data));
    } catch (e) {
      if (e.name === 'QuotaExceededError' || e.code === 22) {
        // Trim oldest weight entries as a last resort
        try { localStorage.setItem(STORE, JSON.stringify({ ...data, weights: (data.weights || []).slice(-365) })); } catch {}
      }
    }
  }, [data]);

  // Load data + photos from Supabase when user logs in
  useEffect(() => {
    if (!userId || !supabase) return;
    (async () => {
      // ── text data ──
      const { data: row, error } = await supabase
        .from('nutrition_data').select('data').eq('id', userId).single();

      if (error && error.code !== 'PGRST116') {
        console.error('[Supabase] load error:', error);
      } else if (row?.data) {
        const wasOldFormat = row.data.selections && Object.keys(row.data.selections || {}).some(
          k => ['mon','tue','wed','thu','fri','sat','sun'].includes(k)
        );
        const normalized = normalizeData(row.data);
        lastSynced.current = JSON.stringify(normalized);
        setData(normalized);
        try { localStorage.setItem(STORE, JSON.stringify(normalized)); } catch {}
        if (wasOldFormat) {
          // Immediately persist migrated format so Supabase never re-migrates on next login
          supabase.from('nutrition_data').upsert({ id: userId, data: normalized })
            .then(({ error }) => { if (error) console.error('[Supabase] migration save error:', error); });
        }
      } else {
        // First login — push existing localStorage data to Supabase
        const local = JSON.parse(localStorage.getItem(STORE) || 'null');
        if (local) {
          const { error: e } = await supabase
            .from('nutrition_data').upsert({ id: userId, data: local });
          if (e) console.error('[Supabase] first-login upsert error:', e);
        }
      }

      // ── photos — download any missing from Supabase Storage ──
      storageSync(userId).then(refreshAdded).catch(() => {});
    })();
  }, [userId]);

  // Debounced save to Supabase on every data change
  useEffect(() => {
    if (!userId) return;
    const t = setTimeout(() => {
      const sent = JSON.stringify(data);
      supabase.from('nutrition_data')
        .upsert({ id: userId, data })
        .then(({ error }) => {
          if (error) console.error('[Supabase] save error:', error);
          else lastSynced.current = sent;
        });
    }, 2000);
    return () => clearTimeout(t);
  }, [data, userId]);

  /* The document is saved whole, so a copy that went stale while the app sat in
     the background would overwrite whatever changed meanwhile (during the merge
     the old Nutrition app may still be open on the same phone). On coming back,
     re-read the row: if it changed elsewhere and nothing is waiting to be saved
     here, take it. If both changed, this copy is kept and saved, as before. */
  const lastSynced = useRef(null);
  const dataRef = useRef(data);
  dataRef.current = data;
  useEffect(() => {
    if (!userId || !supabase) return;
    const pull = async () => {
      if (document.visibilityState !== 'visible' || lastSynced.current == null) return;
      try {
        const { data: row, error } = await supabase.from('nutrition_data').select('data').eq('id', userId).single();
        if (error || !row?.data) return;
        const remote = normalizeData(row.data);
        const remoteJson = JSON.stringify(remote);
        const localPending = JSON.stringify(dataRef.current) !== lastSynced.current;
        if (remoteJson !== lastSynced.current && !localPending) {
          lastSynced.current = remoteJson;
          setData(remote);
        }
      } catch {}
    };
    document.addEventListener('visibilitychange', pull);
    return () => document.removeEventListener('visibilitychange', pull);
  }, [userId]);

  // Load photos from IndexedDB; run one-time migration of old localStorage photos
  useEffect(() => {
    reloadMealPhotos();

    try {
      const raw = JSON.parse(localStorage.getItem(STORE) || 'null');
      const old = extractOldPhotos(raw);
      const entries = [
        ...Object.entries(old.slots).flatMap(([date, slotMap]) =>
          Object.entries(slotMap).map(([slot, photo]) => [`slot:${date}:${slot}`, photo])
        ),
        ...Object.entries(old.meals).map(([id, photo]) => [`meal:${id}`, photo]),
      ];
      if (!entries.length) return;

      Promise.all(entries.map(([key, photo]) => photoSet(key, photo))).then(() => {
        setSlotPhotos(old.slots);
        setMealPhotos(old.meals);
        // Strip photos from localStorage now that they're safely in IndexedDB
        const { photos: _p, ...stripped } = raw || {};
        const cleaned = { ...stripped, savedMeals: (stripped.savedMeals || []).map(({ photo: _ph, ...m }) => m) };
        try { localStorage.setItem(STORE, JSON.stringify(cleaned)); } catch {}
      }).catch(() => {});
    } catch {}
  }, []); // run once on mount

  /* ── derived week ── */
  const weekStart = useMemo(() => getWeekStart(day), [day]);
  const weekDates = useMemo(() => getWeekDates(weekStart), [weekStart]);
  // the week on screen brings its own photos (and again after a sign-out empties memory)
  const visibleWeek = useRef([]);
  visibleWeek.current = weekDates;
  useEffect(() => { ensurePhotos(weekDates); }, [weekDates, ensurePhotos, photoEpoch]);

  const prevWeek = () => setDay(shiftISO(day, -7));
  const nextWeek = () => setDay(shiftISO(day, 7));

  /* ── derived day ── */
  const meta       = getDayMeta(day);
  const goals      = data.goals || { kcal:1800, protein:150, carbs:200, fat:60, focus:'protein' };
  const sel = data.selections[day] || {};
  const chk        = data.checked[day]    || {};
  const photos     = slotPhotos[day]      || {};

  // Merge meal photos from IndexedDB back into savedMeals objects
  const savedMeals = useMemo(() =>
    (data.savedMeals || []).map(m => ({ ...m, photo: mealPhotos[m.id] ?? null })),
    [data.savedMeals, mealPhotos]
  );

  // Ingredients are savedMeals entries with kind:'ingredient' — same features, own section
  const ingredientsList = useMemo(() => savedMeals.filter(m => m.kind === 'ingredient'), [savedMeals]);

  const eaten = useMemo(() => SLOTS.reduce((a, s) => {
    if (chk[s.key]) { const t = sumSlot(sel[s.key]); a.k+=t.k; a.p+=t.p; a.c+=t.c; a.f+=t.f; }
    return a;
  }, { k:0, p:0, c:0, f:0 }), [sel, chk]);

  const planned = useMemo(() =>
    SLOTS.reduce((a, s) => { a.k += sumSlot(sel[s.key]).k; return a; }, { k:0 }), [sel]);

  /* ── exercise (deficit display) ── */
  /* Activity = what was typed + what the Workout half logged (autoActivity.js). */
  const autoSource = useLiveQuery(async () => {
    const [acts, sessions, golf] = await Promise.all([
      workoutDb.sharedActivity.where('date').aboveOrEqual(AUTO_ACTIVITY_FROM).toArray(),
      workoutDb.session.where('date').aboveOrEqual(AUTO_ACTIVITY_FROM).toArray(),
      workoutDb.golfDay.where('date').aboveOrEqual(AUTO_ACTIVITY_FROM).toArray(),
    ]);
    return { workouts: workoutEntries(acts, sessions), golf };
  }, [], { workouts: [], golf: [] });
  const exerciseByDate = useMemo(
    () => activityByDate(data.exercise || {}, autoSource.workouts, autoSource.golf, localDateISO()),
    [data.exercise, autoSource],
  );
  const exercise  = toArr(exerciseByDate[day]);
  const exerciseK = exercise.reduce((s, e) => s + (+e.k || 0), 0);

  const addExercise = (n, k) =>
    setData(d => ({ ...d, exercise: { ...(d.exercise || {}), [day]: [...toArr((d.exercise || {})[day]), { n, k }] } }));

  const removeExercise = (idx) =>
    setData(d => {
      const arr = [...toArr((d.exercise || {})[day])];
      arr.splice(idx, 1);
      return { ...d, exercise: { ...(d.exercise || {}), [day]: arr } };
    });

  const adh = useMemo(() => {
    let done = 0, total = 0;
    weekDates.forEach(date => {
      const dm = getDayMeta(date);
      const s  = data.selections[date] || {};
      const c  = data.checked[date]    || {};
      SLOTS.forEach(sl => { if (!isSkipOnly(s[sl.key])) { total++; if (c[sl.key]) done++; } });
    });
    return { done, total, pct: total ? Math.round((done / total) * 100) : 0 };
  }, [data, weekDates]);

  const weights = data.weights || [];
  // Mean of entries in the 7 days ending at `iso` (inclusive); null if fewer than `min` entries
  const avgAround = (entries, iso, min = 3) => {
    const from = shiftISO(iso, -6);
    const w = entries.filter(e => e.date >= from && e.date <= iso);
    return w.length >= min ? w.reduce((s, e) => s + e.kg, 0) / w.length : null;
  };
  const wStats  = useMemo(() => {
    if (weights.length < 2) return weights.length === 1 ? { current: weights[0].kg, change: null, perWk: null, avg7: null, recentPerWk: null } : null;
    const first = weights[0], last = weights[weights.length - 1];
    const change = +(last.kg - first.kg).toFixed(1);
    const days   = Math.max(1, (new Date(last.date) - new Date(first.date)) / 86400000);
    const avg7   = avgAround(weights, last.date, 1);
    // 4-week rate from smoothed endpoints: 7-day average now vs 7-day average 28 days ago
    const prev   = avgAround(weights, shiftISO(last.date, -28));
    const recentPerWk = (avg7 != null && prev != null) ? +(((avg7 - prev) / 28) * 7).toFixed(2) : null;
    return { current: last.kg, change, perWk: +((change / days) * 7).toFixed(2),
      avg7: avg7 != null ? +avg7.toFixed(2) : null, recentPerWk };
  }, [weights]);

  /* ── waist log ── */
  const waist = data.waist || [];
  const waistStats = useMemo(() => {
    if (!waist.length) return null;
    const last = waist[waist.length - 1];
    const first = waist[0];
    const prev = [...waist].reverse().find(w => w.date <= shiftISO(last.date, -28));
    return { current: last.cm, date: last.date,
      change: waist.length > 1 ? +(last.cm - first.cm).toFixed(1) : null,
      change4wk: prev ? +(last.cm - prev.cm).toFixed(1) : null };
  }, [waist]);
  const logWaist = () => {
    const v = parseFloat(waistInput); if (!v || v <= 0) return;
    setData(d => {
      const others = (d.waist || []).filter(w => w.date !== day);
      return { ...d, waist: [...others, { date: day, cm: v }].sort((a, b) => a.date.localeCompare(b.date)) };
    });
    setWaistInput('');
  };

  /* ── per-day eaten kcal (checked slots only), used by the 28-day analytics below ── */
  const dayKcal = (date) => {
    const s = data.selections[date] || {}, c = data.checked[date] || {};
    return SLOTS.reduce((a, sl) => c[sl.key] ? a + sumSlot(s[sl.key]).k : a, 0);
  };
  const dayExercise = (date) => toArr(exerciseByDate[date]).reduce((s, e) => s + (+e.k || 0), 0);

  /* ── weekday vs weekend average over the last 28 days ── */
  const splitAvg = useMemo(() => {
    const end = localDateISO();
    const wd = [], we = [];
    for (let i = 0; i < 28; i++) {
      const date = shiftISO(end, -i);
      const k = dayKcal(date);
      if (k > 0) (isWeekendISO(date) ? we : wd).push(k);
    }
    const mean = a => a.length ? Math.round(a.reduce((s, v) => s + v, 0) / a.length) : null;
    if (!wd.length && !we.length) return null;
    return { weekday: mean(wd), weekend: mean(we), weekdayDays: wd.length, weekendDays: we.length };
  }, [data]);

  /* ── self-calibrating maintenance ──
     Over the window: Σ(maint + exercise − eaten) = −Δkg × 7700, with Δkg from 7-day-averaged weight
     at each end. Solving for maint gives the intake at which weight would have held steady. */
  const calibrate = (windowDays) => {
    if (!weights.length) return null;
    const end   = weights[weights.length - 1].date;
    const start = shiftISO(end, -windowDays);
    const wEnd = avgAround(weights, end), wStart = avgAround(weights, start);
    if (wEnd == null || wStart == null) return null;
    let eaten = 0, ex = 0, n = 0;
    for (let i = 0; i < windowDays; i++) {
      const date = shiftISO(end, -i);
      const k = dayKcal(date);
      if (k > 0) { eaten += k; ex += dayExercise(date); n++; }
    }
    if (n < Math.min(14, windowDays * 0.6)) return null;
    const deltaKg = wEnd - wStart;
    const maint = Math.round((eaten - ex - deltaKg * 7700) / n);
    return { maint, days: n, windowDays, deltaKg: +deltaKg.toFixed(2), avgEaten: Math.round(eaten / n), avgEx: Math.round(ex / n), from: start, to: end };
  };
  const calibration = useMemo(() => ({ w4: calibrate(28), w8: calibrate(56), w12: calibrate(84) }), [data, exerciseByDate]);

  const weekData = useMemo(() => weekDates.map(date => {
    const entry = weights.find(w => w.date === date);
    const dm    = getDayMeta(date);
    return { day: dm.label, date, kg: entry?.kg ?? null };
  }), [weights, weekDates]);

  const weeklyNutrition = useMemo(() => weekDates.map(date => {
    const dm = getDayMeta(date);
    const s  = data.selections[date] || {};
    const c  = data.checked[date] || {};
    const eaten = SLOTS.reduce((a, sl) => {
      if (c[sl.key]) { const t = sumSlot(s[sl.key]); a.k+=t.k; a.p+=t.p; a.c+=t.c; a.f+=t.f; }
      return a;
    }, { k:0, p:0, c:0, f:0 });
    return { date, day: dm.label, eaten };
  }), [data, weekDates]);

  const weeklyAvg = useMemo(() => {
    const active = weeklyNutrition.filter(d => d.eaten.k > 0);
    if (!active.length) return null;
    const n = active.length;
    // Eyeballed (conf:'estimated') items carry roughly ±25% error; weighed/labelled ones ~±5%.
    // Surface that as a ± on the daily calorie average so restaurant-heavy weeks read as less certain.
    let estK = 0, estItems = 0;
    active.forEach(d => {
      const s = data.selections[d.date] || {}, c = data.checked[d.date] || {};
      SLOTS.forEach(sl => { if (c[sl.key]) toArr(s[sl.key]).forEach(v => {
        const o = one(v); if (o && !o.skip && o.conf === 'estimated') { estK += o.k; estItems++; }
      }); });
    });
    return {
      k: Math.round(active.reduce((s, d) => s + d.eaten.k, 0) / n),
      p: Math.round(active.reduce((s, d) => s + d.eaten.p, 0) / n),
      c: Math.round(active.reduce((s, d) => s + d.eaten.c, 0) / n),
      f: Math.round(active.reduce((s, d) => s + d.eaten.f, 0) / n),
      days: n,
      kPlusMinus: Math.round((estK * 0.25) / n), estItems,
    };
  }, [weeklyNutrition, data]);

  const weeklyDeficit = useMemo(() => {
    const maint = goals.maintenance || 2200;
    const days = weeklyNutrition
      .filter(dd => dd.eaten.k > 0)
      .map(dd => {
        const ex = toArr(exerciseByDate[dd.date]).reduce((s, e) => s + (+e.k || 0), 0);
        return maint + ex - dd.eaten.k;
      });
    if (!days.length) return null;
    const total = Math.round(days.reduce((s, v) => s + v, 0));
    const logged = weeklyNutrition.filter(dd => dd.eaten.k > 0);
    const avgEaten = Math.round(logged.reduce((s, dd) => s + dd.eaten.k, 0) / logged.length);
    const avgEx    = Math.round(logged.reduce((s, dd) => s + toArr(exerciseByDate[dd.date]).reduce((a, e) => a + (+e.k || 0), 0), 0) / logged.length);
    const avgDeficit = total / days.length;
    return { total, days: days.length, kg: total / 7700, avgEaten, avgEx, avgDeficit, paceKgWk: (avgDeficit * 7) / 7700 };
  }, [weeklyNutrition, exerciseByDate, goals]);

  const streak = useMemo(() => {
    let count = 0;
    const d = new Date(localDateISO() + 'T12:00:00');
    d.setDate(d.getDate() - 1);
    for (let i = 0; i < 365; i++) {
      const dateStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      const s  = data.selections[dateStr] || {};
      const c  = data.checked[dateStr] || {};
      const eaten = SLOTS.reduce((a, sl) => {
        if (c[sl.key]) { const t = sumSlot(s[sl.key]); a.k+=t.k; a.p+=t.p; a.c+=t.c; a.f+=t.f; }
        return a;
      }, { k:0, p:0, c:0, f:0 });
      const met = goals.focus === 'protein'
        ? eaten.p >= goals.protein
        : (eaten.k > 0 && eaten.k <= goals.kcal);
      if (!met) break;
      count++;
      d.setDate(d.getDate() - 1);
    }
    return count;
  }, [data, goals]);

  /* ── item mutators ── */

  /*
   * Logging a meal means it was eaten: there is no tick to press any more. Every
   * add / edit / paste marks the slot eaten, and emptying a slot clears it, so the
   * averages (which count eaten slots only) keep working with no extra tap. The one
   * thing that still fills a slot WITHOUT eating it is the AI day/week plan, which
   * writes items and leaves the slot unchecked — MealCard shows "Planned · Mark eaten".
   */
  const withEaten = (d, slot, items) => ({
    ...d.checked, [day]: { ...(d.checked[day] || {}), [slot]: toArr(items).length > 0 },
  });

  const addItem = (slot, val) =>
    setData(d => {
      const cur = toArr((d.selections[day] || {})[slot]);
      const isNewSkip = typeof val === 'string' && OPT[val]?.skip;
      const next = isNewSkip ? [val] : [...cur.filter(v => !(typeof v === 'string' && OPT[v]?.skip)), val];
      const base = d.selections[day] ? { ...d.selections[day] } : {};
      return { ...d, selections: { ...d.selections, [day]: { ...base, [slot]: next } }, checked: withEaten(d, slot, next) };
    });

  const replaceItem = (slot, idx, val) =>
    setData(d => {
      const arr = [...toArr((d.selections[day] || {})[slot])];
      arr[idx] = val;
      const base = d.selections[day] ? { ...d.selections[day] } : {};
      return { ...d, selections: { ...d.selections, [day]: { ...base, [slot]: arr } }, checked: withEaten(d, slot, arr) };
    });

  const removeItem = (slot, idx) => {
    const currentArr = toArr((data.selections[day] || {})[slot]);
    if (currentArr.length === 1) removeSlotPhoto(slot);
    setData(d => {
      const arr = [...toArr((d.selections[day] || {})[slot])];
      arr.splice(idx, 1);
      const base = d.selections[day] ? { ...d.selections[day] } : {};
      // Removing one item of an eaten meal leaves it eaten; emptying it clears the flag.
      const checked = arr.length ? d.checked : withEaten(d, slot, arr);
      return { ...d, selections: { ...d.selections, [day]: { ...base, [slot]: arr } }, checked };
    });
  };

  const setSlotItems = (slot, items) =>
    setData(d => {
      const base = d.selections[day] ? { ...d.selections[day] } : {};
      return { ...d, selections: { ...d.selections, [day]: { ...base, [slot]: items } }, checked: withEaten(d, slot, items) };
    });

  /* ── photo mutators — write to IndexedDB + update local state ── */

  const setSlotPhoto = (slotKey, photo) => {
    const idbKey = `slot:${day}:${slotKey}`;
    touchSlot(day, slotKey, photoSet(idbKey, photo).catch(() => {}));
    storageUpload(userId, idbKey, photo);
    setSlotPhotos(p => ({ ...p, [day]: { ...(p[day] || {}), [slotKey]: photo } }));
  };

  // Adding a second item to a slot must not replace the photo of the first (a Coke after the
  // chicken). Adds go through this; only an explicit re-analysis of the first item overwrites.
  // Checks the phone's store, not just what is loaded, so a photo of a day whose
  // photos are still loading is never overwritten.
  /* Adds keep the meal's first photo (a Coke after the chicken never replaces
     it). "Empty" is checked in memory, then on the phone, then in the cloud
     backup: on a new phone, or before the background check has run, the phone
     can be empty while the cloud holds the meal's photo, and uploading over it
     would replace that original. One check per slot at a time, so two quick
     adds cannot both pass. If the cloud cannot be reached, the photo is kept
     locally and uploaded as before. */
  const ifEmptyBusy = useRef(new Set());
  const setSlotPhotoIfEmpty = async (slotKey, photo) => {
    const key = `slot:${day}:${slotKey}`;
    if ((slotPhotos[day] || {})[slotKey] || ifEmptyBusy.current.has(key)) return;
    ifEmptyBusy.current.add(key);
    try {
      if (await photoGet(key).catch(() => null)) { ensurePhotos([day], true); return; }
      const remote = userId ? await storageFetch(userId, key) : null;
      if (remote) { await photoSet(key, remote); ensurePhotos([day], true); return; }
      setSlotPhoto(slotKey, photo);
    } finally {
      ifEmptyBusy.current.delete(key);
    }
  };

  const removeSlotPhoto = (slotKey) => {
    const idbKey = `slot:${day}:${slotKey}`;
    touchSlot(day, slotKey, photoDel(idbKey).catch(() => {}));
    storageDelete(userId, idbKey);
    setSlotPhotos(p => {
      const dp = { ...(p[day] || {}) }; delete dp[slotKey];
      return { ...p, [day]: dp };
    });
  };

  const setSavedMealPhoto = (id, photo) => {
    const idbKey = `meal:${id}`;
    photoSet(idbKey, photo).catch(() => {});
    storageUpload(userId, idbKey, photo);
    setMealPhotos(p => ({ ...p, [id]: photo }));
  };

  const syncPhotoToMealLib = (slotKey, photo) => {
    const items = toArr(sel[slotKey]).map(v => one(v)).filter(o => o && !o.skip);
    if (!items.length) return;
    (data.savedMeals || []).forEach(m => {
      if (m.kind !== 'ingredient' && items.some(o => o.n.toLowerCase() === m.n.toLowerCase())) {
        const idbKey = `meal:${m.id}`;
        photoSet(idbKey, photo).catch(() => {});
        storageUpload(userId, idbKey, photo);
        setMealPhotos(p => ({ ...p, [m.id]: photo }));
      }
    });
  };

  /* ── other mutators ── */

  const toggleCheck = slot =>
    setData(d => ({ ...d, checked: { ...d.checked, [day]: { ...(d.checked[day] || {}), [slot]: !(d.checked[day]?.[slot]) } } }));

  const resetWeek = () =>
    setData(d => {
      const nc = { ...d.checked };
      weekDates.forEach(date => { nc[date] = {}; });
      return { ...d, checked: nc };
    });

  const logWeight = () => {
    const v = parseFloat(wInput); if (!v || v <= 0) return;
    setData(d => {
      const others = (d.weights || []).filter(w => w.date !== day);
      return { ...d, weights: [...others, { date: day, kg: v }].sort((a, b) => a.date.localeCompare(b.date)) };
    });
    setWInput('');
  };

  const updateGoals = (updates) =>
    setData(d => ({ ...d, goals: { ...(d.goals || {}), ...updates } }));

  const markers = data.markers || [];
  const addMarker = (date, label) => {
    const l = (label || '').trim();
    if (!date || !l) return;
    setData(d => ({
      ...d,
      markers: [...(d.markers || []), { date, label: l }].sort((a, b) => a.date.localeCompare(b.date)),
    }));
  };
  const removeMarker = (idx) =>
    setData(d => ({ ...d, markers: (d.markers || []).filter((_, i) => i !== idx) }));

  const saveMeal = (item, photo = null) => {
    const id = String(Date.now() + Math.random());
    const existing = (data.savedMeals || []).find(m => m.kind !== 'ingredient' && m.n.toLowerCase() === item.n.toLowerCase());
    if (existing) {
      if (!mealPhotos[existing.id] && photo) {
        photoSet(`meal:${existing.id}`, photo).catch(() => {});
        storageUpload(userId, `meal:${existing.id}`, photo);
        setMealPhotos(p => ({ ...p, [existing.id]: photo }));
      }
      return;
    }
    if (photo) {
      photoSet(`meal:${id}`, photo).catch(() => {});
      storageUpload(userId, `meal:${id}`, photo);
      setMealPhotos(p => ({ ...p, [id]: photo }));
    }
    setData(d => ({ ...d, savedMeals: [...(d.savedMeals || []), { id, ...item }] }));
  };

  const removeSavedMeal = (id) => {
    photoDel(`meal:${id}`).catch(() => {});
    storageDelete(userId, `meal:${id}`);
    setMealPhotos(p => { const n = { ...p }; delete n[id]; return n; });
    setData(d => ({ ...d, savedMeals: (d.savedMeals || []).filter(m => m.id !== id) }));
  };

  const setSavedMealPhotoAlias = setSavedMealPhoto; // keep name consistent

  const updateSavedMeal = (id, updates) =>
    setData(d => ({ ...d, savedMeals: (d.savedMeals || []).map(m => m.id === id ? { ...m, ...updates } : m) }));

  const createSavedMeal = (item, photo = null) => {
    const id = String(Date.now() + Math.random());
    if (photo) {
      photoSet(`meal:${id}`, photo).catch(() => {});
      storageUpload(userId, `meal:${id}`, photo);
      setMealPhotos(p => ({ ...p, [id]: photo }));
    }
    setData(d => ({ ...d, savedMeals: [...(d.savedMeals || []), { id, ...item }] }));
  };

  const applyWeekPlan = (planByDayId) =>
    setData(d => {
      const newSelections = { ...d.selections };
      weekDates.forEach(date => {
        const dm      = getDayMeta(date);
        const dayPlan = planByDayId[dm.id];
        if (!dayPlan) return;
        const base = d.selections[date] ? { ...d.selections[date] } : {};
        SLOTS.forEach(sl => {
          const mealName = dayPlan[sl.key];
          if (!mealName) return;
          const saved = (d.savedMeals || []).find(m => m.n === mealName && m.kind !== 'ingredient');
          if (saved) {
            const { id: _id, ...item } = saved;
            base[sl.key] = [{ ...item, custom: true }];
          }
        });
        newSelections[date] = base;
      });
      return { ...d, selections: newSelections };
    });

  const applyDayPlan = (date, slotPlan) =>
    setData(d => {
      const dm   = getDayMeta(date);
      const base = d.selections[date] ? { ...d.selections[date] } : {};
      SLOTS.forEach(sl => {
        const existing = toArr(base[sl.key]).map(v => one(v)).filter(v => v && !v.skip);
        if (existing.length > 0) return;
        const mealName = slotPlan[sl.key];
        if (!mealName) return;
        const saved = (d.savedMeals || []).find(m => m.n === mealName && m.kind !== 'ingredient');
        if (saved) {
          const { id: _id, ...item } = saved;
          base[sl.key] = [{ ...item, custom: true }];
        }
      });
      return { ...d, selections: { ...d.selections, [date]: base } };
    });

  /* ── sign-out cleanup ── */
  const clearLocalData = () => {
    localStorage.removeItem(STORE);
    photoClear().catch(() => {});
    setData(freshData());
    setSlotPhotos({});
    setMealPhotos({});
    loadedDates.current.clear();
    // the phone's copy is gone, so the next sign-in must run the cloud check,
    // and the visible week must be read again even if the day doesn't change
    try { localStorage.removeItem(PHOTO_SYNC_KEY); } catch {}
    setPhotoEpoch(e => e + 1);
    setDay(localDateISO());
  };

  /* ── backup / restore ── */

  const getQuickBackup = () => ({ ...data, _version: 2, _photoSource: 'supabase' });

  const getArchiveBackup = async () => {
    const { default: JSZip } = await import('jszip');
    const photoData = await photoGetAll();
    const zip = new JSZip();
    zip.file('data.json', JSON.stringify({ ...data, _version: 2 }, null, 2));
    const folder = zip.folder('photos');
    Object.entries(photoData.slots || {}).forEach(([date, slotMap]) => {
      Object.entries(slotMap || {}).forEach(([slot, url]) => {
        const b64 = url?.split(',')[1];
        if (b64) folder.file(`slot_${date}_${slot}.jpg`, b64, { base64: true });
      });
    });
    Object.entries(photoData.meals || {}).forEach(([id, url]) => {
      const b64 = url?.split(',')[1];
      if (b64) folder.file(`meal_${id}.jpg`, b64, { base64: true });
    });
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  };

  const importData = async (raw) => {
    try {
      if (raw._photoSource === 'supabase') {
        // Quick backup — text only, pull photos back from Supabase Storage
        await photoClear();
        const normalized = normalizeData(raw);
        setData(normalized);
        try { localStorage.setItem(STORE, JSON.stringify(normalized)); } catch {}
        if (userId) {
          await supabase.from('nutrition_data').upsert({ id: userId, data: normalized });
          await storageSync(userId, { force: true });
          await reloadPhotos();
        }
        return;
      }

      // Full backup with embedded photos (_photos from archive ZIP or old JSON backup)
      await photoClear();
      const toMigrate = raw._photos ? raw._photos : extractOldPhotos(raw);
      const writes = [];
      Object.entries(toMigrate.slots || {}).forEach(([date, slotMap]) =>
        Object.entries(slotMap).forEach(([slot, photo]) => {
          if (photo) writes.push(photoSet(`slot:${date}:${slot}`, photo));
        })
      );
      Object.entries(toMigrate.meals || {}).forEach(([id, photo]) => {
        if (photo) writes.push(photoSet(`meal:${id}`, photo));
      });
      await Promise.all(writes);

      const all = await photoGetAll();   // a restore is the one time every photo is read
      await reloadPhotos();
      setData(normalizeData(raw));
      if (userId) storageUploadAll(userId, all);
    } catch {}
  };

  return {
    data,
    day, setDay, tab, setTab,
    meta, sel, chk, photos, slotPhotos, ensurePhotos, savedMeals,
    eaten, planned, adh,
    exercise, exerciseK, exerciseByDate, addExercise, removeExercise, weeklyDeficit,
    weights, wStats, weekData,
    waist, waistStats, waistInput, setWaistInput, logWaist,
    splitAvg, calibration,
    markers, addMarker, removeMarker,
    wInput, setWInput,
    goals, updateGoals,
    weekStart, weekDates, prevWeek, nextWeek,
    addItem, replaceItem, removeItem, setSlotItems,
    setSlotPhoto, setSlotPhotoIfEmpty, removeSlotPhoto,
    toggleCheck, resetWeek, logWeight,
    saveMeal, removeSavedMeal, setSavedMealPhoto: setSavedMealPhotoAlias,
    updateSavedMeal, createSavedMeal,
    ingredientsList,
    applyWeekPlan, applyDayPlan, syncPhotoToMealLib,
    weeklyNutrition, weeklyAvg, streak,
    getQuickBackup, getArchiveBackup, importData, clearLocalData,
  };
}
