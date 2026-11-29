import { useRef, useState } from 'react';
import { Plus, MoreHorizontal, Pencil, Star, Trash2, MessageSquare, Copy, ClipboardPaste, Wand2, ImagePlus, X, Check } from 'lucide-react';
import { T, NF, LABEL, one } from '../constants.js';

/*
 * One meal of the day, Workout-style: a white card, a small uppercase label, the
 * meal's total, and one clean row per item. There is no eaten-tick: logging a
 * meal means it was eaten (useAppData marks it). The only exception is a meal the
 * AI day plan filled in, which shows "Planned" until it is marked eaten.
 *
 * Every per-item action (edit, star, ask AI, remove) sits behind a tap on the
 * row, and every per-meal action (copy, photo) behind the ⋯ button, so the card
 * is just the food until you want to change something.
 */

const pill = (active) => ({
  display:'flex', alignItems:'center', gap:5, padding:'7px 11px', borderRadius:99, border:'none',
  background: active ? T.accent : T.surface2, color: active ? T.accentInk : T.ink,
  fontSize:12.5, fontWeight:600, cursor:'pointer', whiteSpace:'nowrap',
});

export function MealCard({
  slot, items, totals, isChecked, skipOnly,
  photo, hasFood, isGenerating, photoErr,
  clipboard, focus, savedMealNames,
  onCheck, onAdd, onEdit, onRemoveItem, onRemovePhoto, onGeneratePhoto, onPickPhoto, onClearError, onCopy, onPaste, onCancelCopy, onSaveItem, onUnsaveItem, onViewAnalysis,
}) {
  const fileRef = useRef(null);
  const [openIdx, setOpenIdx] = useState(null);   // item whose actions are showing
  const [menu, setMenu]       = useState(false);  // meal actions
  const handleFilePick = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => onPickPhoto?.(ev.target.result);
    reader.readAsDataURL(file);
    e.target.value = '';
  };
  const macroLine = (o) => focus === 'protein'
    ? `${o.p}P · ${o.c}C · ${o.f}F · ${o.k} kcal`
    : `${o.k} kcal · ${o.p}P · ${o.c}C · ${o.f}F`;
  const real = items.map((v, idx) => ({ o: one(v), idx })).filter(({ o }) => o && !o.skip);
  const planned = hasFood && !isChecked;

  return (
    <div style={{ background:T.surface, borderRadius:16, marginBottom:10, padding:'12px 14px' }}>
      <input ref={fileRef} type="file" accept="image/*" onChange={handleFilePick} style={{ display:'none' }} />

      {/* head: label · total · ⋯ · + */}
      <div style={{ display:'flex', alignItems:'center', gap:8 }}>
        <span style={{ ...LABEL, flex:1, minWidth:0 }}>{slot.label}</span>
        {hasFood && <span style={{ ...NF, fontSize:13, fontWeight:700, color:T.muted }}>{totals.k} kcal</span>}
        {hasFood && (
          <button onClick={() => { setMenu(v => !v); setOpenIdx(null); }} aria-label={`${slot.label} options`} aria-expanded={menu}
            style={{ width:30, height:30, borderRadius:99, border:'none', background: menu ? T.surface2 : 'transparent',
              display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}>
            <MoreHorizontal size={17} color={T.muted} />
          </button>
        )}
        <button onClick={onAdd} aria-label={`Add to ${slot.label}`}
          style={{ width:30, height:30, borderRadius:99, border:'none', background:T.surface2,
            display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}>
          <Plus size={16} color={T.ink} />
        </button>
      </div>

      {/* meal actions */}
      {menu && (
        <div style={{ display:'flex', gap:6, overflowX:'auto', scrollbarWidth:'none', margin:'10px 0 2px' }}>
          <button onClick={() => { onCopy(); setMenu(false); }} style={pill(false)}><Copy size={13} /> Copy meal</button>
          <button onClick={() => { onGeneratePhoto(); setMenu(false); }} disabled={isGenerating} style={pill(false)}><Wand2 size={13} /> AI photo</button>
          <button onClick={() => { fileRef.current?.click(); setMenu(false); }} style={pill(false)}><ImagePlus size={13} /> {photo ? 'Change photo' : 'Add photo'}</button>
          {photo && <button onClick={() => { onRemovePhoto(); setMenu(false); }} style={pill(false)}><X size={13} /> Remove photo</button>}
        </div>
      )}

      {/* body */}
      {!hasFood ? (
        skipOnly && items.length > 0
          ? <p style={{ fontSize:14, color:T.muted, margin:'6px 0 0' }}>{one(items[0])?.n || 'Skipped'}</p>
          : <p style={{ fontSize:14, color:T.faint, margin:'6px 0 0' }}>Nothing yet</p>
      ) : (
        <div style={{ display:'flex', gap:12, marginTop:8, alignItems:'flex-start' }}>
          {/* the meal's photo, or what is making it */}
          {(photo || isGenerating) && (
            <button onClick={() => setMenu(v => !v)} aria-label="Photo options"
              style={{ width:56, height:56, borderRadius:12, overflow:'hidden', flexShrink:0, border:'none', padding:0,
                background:T.surface2, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>
              {photo ? <img src={photo} alt="" style={{ width:'100%', height:'100%', objectFit:'cover' }} />
                     : <Wand2 size={18} color={T.gold} />}
            </button>
          )}
          <div style={{ flex:1, minWidth:0, display:'flex', flexDirection:'column', gap:2 }}>
            {real.map(({ o, idx }) => {
              const open = openIdx === idx;
              const isSaved = savedMealNames?.has(o.n.toLowerCase()) ?? false;
              return (
                <div key={idx}>
                  <button onClick={() => { setOpenIdx(open ? null : idx); setMenu(false); }} aria-expanded={open}
                    style={{ width:'100%', textAlign:'left', background:'none', border:'none', padding:'4px 0', cursor:'pointer', color:T.ink }}>
                    <div style={{ display:'flex', alignItems:'center', gap:6, fontSize:15, fontWeight:600, lineHeight:1.25 }}>
                      <span style={{ minWidth:0 }}>{o.n}</span>
                      {o.conf === 'estimated' && (
                        <span title="Portion estimated by eye — treat as ±25%"
                          style={{ fontSize:9, color:T.gold, fontWeight:800, letterSpacing:0.5, flexShrink:0,
                            padding:'1px 6px', borderRadius:99, background:T.goldLight }}>EST</span>
                      )}
                      {isSaved && <Star size={11} color={T.gold} fill={T.gold} style={{ flexShrink:0 }} aria-label="Saved" />}
                    </div>
                    <div style={{ ...NF, fontSize:12.5, color:T.muted, marginTop:1 }}>{macroLine(o)}</div>
                  </button>
                  {open && (
                    <div style={{ display:'flex', gap:6, overflowX:'auto', scrollbarWidth:'none', padding:'4px 0 6px' }}>
                      <button onClick={() => { setOpenIdx(null); onEdit(idx); }} style={pill(false)}><Pencil size={13} /> Edit</button>
                      <button onClick={() => { setOpenIdx(null); isSaved ? onUnsaveItem?.(o) : onSaveItem?.(o); }} style={pill(false)}>
                        <Star size={13} color={T.gold} fill={isSaved ? T.gold : 'none'} /> {isSaved ? 'Saved' : 'Save'}
                      </button>
                      {o.analysis && onViewAnalysis && (
                        <button onClick={() => { setOpenIdx(null); onViewAnalysis(o, idx); }} style={pill(false)}><MessageSquare size={13} /> Ask AI</button>
                      )}
                      <button onClick={() => { setOpenIdx(null); onRemoveItem(idx); }} style={{ ...pill(false), color:T.over }}><Trash2 size={13} /> Remove</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* filled by the AI plan, not eaten yet */}
      {planned && (
        <div style={{ display:'flex', alignItems:'center', gap:8, marginTop:8 }}>
          <span style={{ fontSize:12, color:T.muted, flex:1 }}>Planned, not eaten yet</span>
          <button onClick={onCheck} style={pill(true)}><Check size={13} /> Mark eaten</button>
        </div>
      )}

      {photoErr && !isGenerating && (
        <button onClick={onClearError} title={photoErr}
          style={{ display:'block', marginTop:6, fontSize:11, color:T.over, background:'none', border:'none', padding:0, cursor:'pointer', textAlign:'left' }}>
          Photo failed: {photoErr.slice(0, 60)} · dismiss
        </button>
      )}

      {/* paste, while something is copied */}
      {clipboard && (
        <div style={{ display:'flex', gap:6, marginTop:10 }}>
          <button onClick={onPaste} style={{ ...pill(true), flex:1, justifyContent:'center' }}>
            <ClipboardPaste size={13} /> Paste {clipboard.label.toLowerCase()} from {clipboard.fromDay}
          </button>
          <button onClick={onCancelCopy} aria-label="Cancel copy" style={pill(false)}><X size={13} /></button>
        </div>
      )}
    </div>
  );
}

/* The empty optional snacks, folded into one row of chips under the meals. */
export function SnackChips({ slots, onAdd, clipboard, onPaste }) {
  if (!slots.length) return null;
  return (
    <div style={{ display:'flex', gap:6, flexWrap:'wrap', marginBottom:10 }}>
      {slots.map(s => (
        <button key={s.key} onClick={() => (clipboard ? onPaste(s.key) : onAdd(s.key))} style={pill(false)}>
          {clipboard ? <ClipboardPaste size={13} /> : <Plus size={13} />} {s.label}
        </button>
      ))}
    </div>
  );
}
