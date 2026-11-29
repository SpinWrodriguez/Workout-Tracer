import { useState, useRef } from 'react';
import { SLOTS, toArr, one, pickItemMeta } from '../constants.js';
import {
  generateFoodPhoto, compressImage,
} from '../api.js';

export function useItemSheet({ sel, day, addItem, replaceItem, setSlotPhoto, setSlotPhotoIfEmpty = setSlotPhoto, saveMeal, syncPhotoToMealLib, savedMeals, onConfirmItem }) {
  const [open,           setOpen]           = useState(null);
  const [editIdx,        setEditIdx]        = useState(null);
  const [query,          setQuery]          = useState('');
  const [hits,           setHits]           = useState([]);
  const [pick,           setPick]           = useState(null);
  const [grams,          setGrams]          = useState('150');
  const [isLiquid,       setIsLiquid]       = useState(false);
  const [draft,          setDraft]          = useState(null);
  const [qty,            setQty]            = useState('1');
  const [busy,           setBusy]           = useState(false);
  const [aiErr,          setAiErr]          = useState(null);
  const [fetchingDetail, setFetchingDetail] = useState(false);
  const [imgPreview,     setImgPreview]     = useState(null);
  const [pickedPhoto,    setPickedPhoto]    = useState(null);
  const [generatingSlot, setGeneratingSlot] = useState(null);
  const [photoErr,       setPhotoErr]       = useState(null);
  const camRef    = useRef(null);

  const slotMeta    = SLOTS.find(s => s.key === open);
  const unit        = isLiquid ? 'ml' : 'g';
  const scaledDraft = pick ? (() => {
    const g = parseFloat(grams);
    if (!Number.isFinite(g) || g <= 0) return null;
    const sc = g / 100;
    return { custom:true, n:pick.name.slice(0, 28),
      k:Math.round(pick.kcal*sc), p:Math.round(pick.p*sc), c:Math.round(pick.c*sc), f:Math.round(pick.f*sc) };
  })() : null;

  const reset = () => {
    setQuery(''); setHits([]);
    setFetchingDetail(false); setImgPreview(null); setPickedPhoto(null); setPick(null);
    setGrams('150'); setDraft(null); setQty('1'); setAiErr(null); setBusy(false);
    setIsLiquid(false); setEditIdx(null);
  };

  const confirmItem = (slot, val, photo = null) => {
    if (onConfirmItem) {
      onConfirmItem(val, photo);
    } else {
      if (editIdx !== null) { replaceItem(slot, editIdx, val); }
      else { addItem(slot, val); }
      // The slot photo belongs to the first item; later items never replace it
      if (photo) (editIdx === 0 ? setSlotPhoto : setSlotPhotoIfEmpty)(slot, photo);
    }
    reset(); setOpen(null);
  };

  /* ── public handlers ── */
  const openSheet = (slot, editItemIdx = null, initialDraft = null) => {
    reset();
    setOpen(slot);
    setDraft(initialDraft || { custom: true, n: '', k: 0, p: 0, c: 0, f: 0 });
    if (editItemIdx === null) return;
    setEditIdx(editItemIdx);
    const items = toArr(sel[slot]);
    const o = one(items[editItemIdx]);
    if (!o || o.skip) return;
    if (o._base) {
      setPick({ name: o.n, kcal: o._base.kcal, p: o._base.p, c: o._base.c, f: o._base.f,
        servingSize: o._servingSize, servingLabel: o._servingLabel });
      setGrams(String(o._servingG || 100));
      setIsLiquid(o._isLiquid || false);
    } else {
      // _portionBase holds the fixed per-portion macros; _portion is the last multiplier
      // applied. Restoring both (instead of the already-scaled totals) means editing again
      // always rescales from the same reference amount rather than compounding on the current total.
      const base = o._portionBase || { k:o.k, p:o.p, c:o.c, f:o.f };
      setDraft({ custom:true, n:o.n, k:base.k, p:base.p, c:base.c, f:base.f, ...pickItemMeta(o) });
      setQty(String(o._portion || 1));
    }
  };

  const closeSheet = () => { setOpen(null); reset(); };

  // Typing filters your own past meals and Saved (AddItemSheet). Nothing goes to the network.
  const onQuery = val => {
    setQuery(val); setAiErr(null); setPick(null); setQty('1');
    setHits([]);
  };

  const clearPick = () => { setPick(null); setIsLiquid(false); };

  const confirmScaled = () => {
    if (!scaledDraft || !pick) return;
    confirmItem(open, {
      ...scaledDraft,
      _base:         { kcal: pick.kcal, p: pick.p, c: pick.c, f: pick.f },
      _servingG:     Math.max(0.1, parseFloat(grams) || 100),
      _isLiquid:     isLiquid,
      _servingSize:  pick.servingSize,
      _servingLabel: pick.servingLabel,
    });
  };

  const confirmDraft = async () => {
    if (!draft) return;
    const q = Math.max(0.1, parseFloat(qty) || 1);
    const base = {
      k: Math.max(0, +draft.k || 0), p: Math.max(0, +draft.p || 0),
      c: Math.max(0, +draft.c || 0), f: Math.max(0, +draft.f || 0),
    };
    const final = {
      ...draft,
      k: Math.round(base.k * q), p: Math.round(base.p * q),
      c: Math.round(base.c * q), f: Math.round(base.f * q),
      _portionBase: base, _portion: q,
    };
    const photo = pickedPhoto || (imgPreview ? await compressImage(imgPreview) : null);
    confirmItem(open, final, photo);
  };

  const confirmCatalog = id => confirmItem(open, id);

  // Adds a saved meal/ingredient straight to the slot at 1x and closes the sheet — the slot
  // was already chosen before opening the sheet, so there's nothing left to review. Portion
  // can still be changed afterward by editing the item, which is why _portionBase/_portion
  // are stamped here (same shape confirmDraft produces).
  const pickSavedMeal = meal => {
    const base = { k: meal.k, p: meal.p, c: meal.c, f: meal.f };
    const final = {
      custom: true,
      // Ingredients go in as one serving, with the basis in the name for clarity
      n: meal.kind === 'ingredient' && meal.per ? `${meal.n} (${meal.per})` : meal.n,
      ...base,
      _portionBase: base, _portion: 1,
      ...pickItemMeta(meal),
    };
    confirmItem(open, final, meal.photo || null);
  };

  // Re-adds something logged on an earlier day, exactly as it was logged: same macros,
  // same portion base (so editing still rescales from it), same AI chat and tags.
  const pickPastItem = (item, photo = null) => {
    const copy = JSON.parse(JSON.stringify(item));
    const base = copy._portionBase || { k: copy.k, p: copy.p, c: copy.c, f: copy.f };
    confirmItem(open, { ...copy, custom: true, _portionBase: base, _portion: copy._portion || 1 }, photo);
  };

  const handleGeneratePhoto = async slotKey => {
    const items = toArr(sel[slotKey]);
    const realItems = items.filter(v => one(v) && !one(v)?.skip);
    const names = realItems.map(v => one(v).n).join(', ');
    if (!names || generatingSlot) return;
    setGeneratingSlot(slotKey); setPhotoErr(null);
    try {
      const photo = await generateFoodPhoto(names);
      setSlotPhoto(slotKey, photo);
      // Only sync to saved meals library when the slot has exactly one item
      if (realItems.length === 1 && syncPhotoToMealLib) syncPhotoToMealLib(slotKey, photo);
    } catch (err) { setPhotoErr(err.message); console.error('Photo generation failed:', err); }
    setGeneratingSlot(null);
  };

  return {
    open, slotMeta, editIdx,
    query, hits, pick, grams, setGrams, unit, scaledDraft,
    draft, setDraft, qty, setQty, busy, aiErr,
    fetchingDetail,
    imgPreview, setImgPreview, isLiquid, setIsLiquid,
    generatingSlot, photoErr, setPhotoErr,
    camRef,
    savedMeals: savedMeals || [],
    openSheet, closeSheet, onQuery,
    clearPick,
    confirmScaled, confirmDraft, pickSavedMeal, pickPastItem,
    handleGeneratePhoto,
  };
}
