import { useEffect, useState } from 'react';
import { Search, Droplets, Plus, X, Camera, History, Star, PencilLine } from 'lucide-react';
import { T, NF, LABEL, inp, parseBasis, singularUnit } from '../constants.js';
import { searchPastMeals } from '../pastMeals.js';
import { photoGet } from '../db.js';

const shortDate = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-AU', { day:'numeric', month:'short' });

export function AddItemSheet({ sheet, onOpenAnalyze, forceEditMode = false, ingredientMode = false, pastIndex = null, pastPhotoFor = () => null, ensurePhotos = null }) {
  const {
    open, slotMeta, editIdx,
    query, pick, grams, setGrams, unit, scaledDraft,
    draft, setDraft, qty, setQty,
    isLiquid, setIsLiquid,
    savedMeals,
    closeSheet, onQuery,
    clearPick,
    confirmScaled, confirmDraft, pickSavedMeal, pickPastItem,
  } = sheet;

  /*
   * Adding to a meal leads with search and three ways in: snap a photo (how most
   * food gets logged), Saved, or Manual. The calories/macros form stays hidden
   * until Manual is tapped. Editing an item, and the Saved-tab library sheet,
   * still open straight on the form — there is nothing to choose there.
   */
  const planAdd = editIdx === null && !forceEditMode && slotMeta?.key !== 'saved';
  const [view, setView] = useState('recent'); // 'recent' | 'saved' | 'manual'
  const showForm = !planAdd || view === 'manual';

  /* Logged on another day but never starred. Saved meals are left out — they have
     their own list below — and an empty search shows the few most recent. */
  const searching = query.trim().length > 0;
  const pastHits = pastIndex && editIdx === null && slotMeta?.key !== 'saved'
    ? searchPastMeals(pastIndex, query, {
        limit: searching ? 12 : 5,
        exclude: new Set(savedMeals.map(m => m.n.trim().toLowerCase())),
      })
    : [];
  // Photos load on demand: ask for the days these results come from (a meal's
  // own photo only — idx 0 — as pastPhotoFor shows).
  const photoDays = pastHits.filter(h => h.idx === 0).map(h => h.date).join(',');
  useEffect(() => { if (photoDays && ensurePhotos) ensurePhotos(photoDays.split(',')); }, [photoDays, ensurePhotos]);

  /* Logged before: anything eaten on another day, one tap to add it again. While
     searching it sits right under the box; otherwise the few most recent wait
     below the buttons. (The gram adjuster below is only for editing the old
     items that came from FatSecret, which was removed in the merge.) */
  const pastList = pastHits.length > 0 && !pick ? (
            <div style={{ marginBottom:12 }}>
              <div style={{ display:'flex', alignItems:'center', gap:6, fontSize:11, color:T.muted, fontWeight:600, letterSpacing:1, marginBottom:8 }}>
                <History size={12} /> {searching ? 'LOGGED BEFORE' : 'RECENTLY LOGGED'}
              </div>
              <div style={{ background:T.surface2, borderRadius:14, overflow:'hidden' }}>
                {pastHits.map((entry, i) => {
                  const o = entry.item;
                  const photo = pastPhotoFor(entry);
                  return (
                    <button key={`${entry.date}:${entry.slot}:${o.n}`} onClick={async () => {
                        // its day's photos may still be loading: read the one we need directly
                        let pic = photo;
                        if (!pic && entry.idx === 0) pic = (await photoGet(`slot:${entry.date}:${entry.slot}`).catch(() => null)) || null;
                        pickPastItem(o, pic);
                      }}
                      style={{ width:'100%', textAlign:'left', padding:'10px 12px', border:'none',
                        borderBottom: i < pastHits.length - 1 ? `1px solid ${T.border}` : 'none',
                        background:'transparent', cursor:'pointer', display:'flex', alignItems:'center', gap:10 }}>
                      {photo
                        ? <img src={photo} alt="" style={{ width:40, height:40, borderRadius:8, objectFit:'cover', flexShrink:0 }} />
                        : <div style={{ width:40, height:40, borderRadius:8, background:T.bg, flexShrink:0,
                            display:'flex', alignItems:'center', justifyContent:'center' }}><History size={15} color={T.faint} /></div>}
                      <div style={{ flex:1, minWidth:0 }}>
                        <div style={{ fontSize:14, fontWeight:500, color:T.ink, display:'flex', alignItems:'center', gap:6 }}>
                          <span style={{ overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{o.n}</span>
                          {o.conf === 'estimated' && (
                            <span style={{ fontSize:9, color:T.gold, fontWeight:700, letterSpacing:0.5, flexShrink:0,
                              padding:'1px 5px', borderRadius:99, background:T.goldLight }}>EST</span>
                          )}
                        </div>
                        <div style={{ ...NF, fontSize:12, color:T.muted, marginTop:1 }}>
                          {o.k} kcal · {o.p}P · {o.c}C · {o.f}F
                        </div>
                        <div style={{ fontSize:11, color:T.faint, marginTop:1 }}>
                          {shortDate(entry.date)}{entry.count > 1 ? ` · eaten ${entry.count}×` : ''}
                        </div>
                      </div>
                      <Plus size={15} color={T.ink} style={{ flexShrink:0 }} />
                    </button>
                  );
                })}
              </div>
            </div>
  ) : null;

  return (
    <>
      <div onClick={closeSheet}
        style={{ position:'fixed', inset:0, background:T.scrim, zIndex:100 }} />

      <div style={{ position:'fixed', bottom:0, left:0, right:0, zIndex:101,
        background:T.surface, borderRadius:'24px 24px 0 0',
        paddingBottom:'calc(20px + env(safe-area-inset-bottom))',
        maxHeight:'88vh', overflowY:'auto' }}>

        <div style={{ width:40, height:4, background:T.border, borderRadius:2, margin:'12px auto 0' }} />

        <div style={{ padding:'12px 18px 0' }}>

          {/* header */}
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:16 }}>
            <div>
              <div style={LABEL}>
                {editIdx !== null || forceEditMode ? 'Editing' : 'Add to'}
              </div>
              <div style={{ ...NF, fontSize:22, fontWeight:800, textTransform:'uppercase', color:T.ink, lineHeight:1.1 }}>{slotMeta?.label}</div>
            </div>
            <button onClick={closeSheet}
              aria-label="Close"
              style={{ width:36, height:36, borderRadius:99, border:'none',
                background:T.surface2, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>
              <X size={16} color={T.muted} />
            </button>
          </div>

          {/* search */}
          <div style={{ position:'relative', marginBottom:12 }}>
            <Search size={16} color={T.muted} style={{ position:'absolute', left:14, top:'50%', transform:'translateY(-50%)' }} />
            <input value={query} onChange={e => onQuery(e.target.value)} aria-label="Search"
              placeholder={pastIndex ? 'Search your meals & foods' : 'Search foods'}
              style={{ ...inp, paddingLeft:38 }} />
          </div>

          {/* three ways in */}
          {planAdd && !searching && !pick && (
            <div style={{ display:'grid', gridTemplateColumns:'1.5fr 1fr 1fr', gap:6, marginBottom:14 }}>
              <button onClick={onOpenAnalyze}
                style={{ padding:'12px 6px', borderRadius:99, border:'none', background:T.accent, color:T.accentInk,
                  fontSize:13.5, fontWeight:700, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:6 }}>
                <Camera size={15} /> Snap photo
              </button>
              {[['saved','Saved', Star], ['manual','Manual', PencilLine]].map(([key, label, Icon]) => (
                <button key={key} onClick={() => setView(v => v === key ? 'recent' : key)} aria-pressed={view === key}
                  style={{ padding:'12px 6px', borderRadius:99, border:'none', cursor:'pointer', fontSize:13.5, fontWeight:700,
                    background: view === key ? T.ink : T.surface2, color: view === key ? T.surface : T.ink,
                    display:'flex', alignItems:'center', justifyContent:'center', gap:5 }}>
                  <Icon size={14} /> {label}
                </button>
              ))}
            </div>
          )}

          {searching && pastList}

          {/* gram / ml adjuster */}
          {pick && (
            <div style={{ border:`2px solid ${T.accentLight}`, borderRadius:16, padding:14, marginBottom:12, background:T.accentLight }}>
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
                <div style={{ fontSize:14, fontWeight:700, color:T.accent, flex:1 }}>{pick.name}</div>
                {!pick.servingLabel && (
                  <button onClick={() => setIsLiquid(v => !v)}
                    style={{ display:'flex', alignItems:'center', gap:4, padding:'4px 8px', borderRadius:8,
                      border:`1.5px solid ${isLiquid ? T.blue : T.border}`,
                      background:isLiquid ? '#EBF3FA' : 'transparent',
                      cursor:'pointer', fontSize:11, fontWeight:600, color:isLiquid ? T.blue : T.muted }}>
                    <Droplets size={12} /> {isLiquid ? 'ml' : 'liquid?'}
                  </button>
                )}
              </div>

              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10, flexWrap:'wrap' }}>
                <span style={{ fontSize:13, color:T.muted, flexShrink:0 }}>Amount</span>
                <input
                  value={grams}
                  onChange={e => {
                    const raw = e.target.value;
                    if (/^\d*\.?\d*$/.test(raw)) setGrams(raw);
                  }}
                  inputMode="decimal"
                  style={{ ...inp, width:90, textAlign:'center', padding:'8px' }}
                />
                <span style={{ fontSize:13, color:T.muted }}>{unit}</span>
                {pick.servingSize && pick.servingLabel && (
                  <span style={{ fontSize:12, color:T.faint }}>
                    Serving: {pick.servingLabel} ({pick.servingSize}{isLiquid ? 'ml' : 'g'})
                  </span>
                )}
                <button onClick={clearPick}
                  style={{ marginLeft:'auto', fontSize:12, color:T.muted, background:'none', border:'none', cursor:'pointer', textDecoration:'underline' }}>
                  change
                </button>
              </div>

              {scaledDraft && (
                <>
                  <div style={{ ...NF, fontSize:13, color:T.accentSoft, marginBottom:10 }}>
                    {scaledDraft.k} kcal · {scaledDraft.p}g P · {scaledDraft.c}g C · {scaledDraft.f}g F
                  </div>
                  <button onClick={confirmScaled}
                    style={{ width:'100%', padding:'13px', borderRadius:12, border:'none',
                      background:T.accent, color:T.accentInk, fontSize:14, fontWeight:600, cursor:'pointer',
                      display:'flex', alignItems:'center', justifyContent:'center', gap:6 }}>
                    <Plus size={16} /> {editIdx !== null || forceEditMode ? 'Save changes' : `Add to ${slotMeta?.label.toLowerCase()}`}
                  </button>
                </>
              )}
            </div>
          )}

          {/* analyze with AI */}
          {!pick && !planAdd && (
            <button onClick={onOpenAnalyze}
              style={{ width:'100%', padding:'13px', borderRadius:12, border:'none',
                background:T.accent, color:T.accentInk,
                fontSize:14, fontWeight:600, cursor:'pointer',
                display:'flex', alignItems:'center', justifyContent:'center', gap:6, marginBottom:8 }}>
              <Camera size={15} />
              Analyze photo with AI
            </button>
          )}

          {/* draft editor - always visible when no food is picked from search */}
          {!pick && draft && showForm && (
            <div style={{ border:`1.5px solid ${T.border}`, borderRadius:16, padding:14, marginBottom:12 }}>
              <input value={draft.n} onChange={e => setDraft(d => ({ ...d, n: e.target.value }))}
                style={{ ...inp, fontWeight:700, fontSize:15, marginBottom:10 }}
                placeholder={ingredientMode ? 'Ingredient name' : 'Meal name'} />

              {/* per-serving basis — the macros below are for exactly this amount */}
              {ingredientMode && (() => {
                const b = parseBasis(draft.per);
                const touched = String(draft.per || '').trim().length > 0;
                const normalise = () => {
                  const div = b.n;
                  setDraft(d => ({ ...d, per: `1 ${singularUnit(b.unit)}`,
                    k: Math.round((+d.k || 0) / div), p: Math.round((+d.p || 0) / div * 10) / 10,
                    c: Math.round((+d.c || 0) / div * 10) / 10, f: Math.round((+d.f || 0) / div * 10) / 10 }));
                };
                return (
                  <div style={{ marginBottom:10 }}>
                    <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                      <span style={{ fontSize:13, color:T.muted, flexShrink:0 }}>per</span>
                      <input value={draft.per || ''} onChange={e => setDraft(d => ({ ...d, per: e.target.value }))}
                        placeholder="e.g. 60 g, 1 slice (22 g)"
                        style={{ ...inp, flex:1, padding:'8px 12px', fontSize:14,
                          borderColor: touched && !b.ok ? T.over : T.border }} />
                    </div>
                    {!b.ok && (
                      <div style={{ fontSize:11, color: touched ? T.over : T.muted, marginTop:5 }}>
                        Basis must be a number and a unit ("60 g", "1 slice", "400 ml"). Macros are for exactly that amount.
                      </div>
                    )}
                    {b.ok && b.countLike && b.n > 1 && (
                      <div style={{ display:'flex', alignItems:'center', gap:8, marginTop:6, fontSize:11, color:T.gold }}>
                        <span>Stated per {b.n} {b.unit}. The AI scales best from a single unit.</span>
                        <button onClick={normalise}
                          style={{ border:`1px solid ${T.gold}`, background:T.goldLight, color:T.gold, borderRadius:8,
                            padding:'3px 8px', fontSize:11, fontWeight:700, cursor:'pointer', flexShrink:0 }}>
                          Make it per 1 {singularUnit(b.unit)}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* macros grid */}
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr 1fr', gap:8, marginBottom:10 }}>
                {[['k','kcal'],['p','Protein'],['c','Carbs'],['f','Fat']].map(([key, lbl]) => (
                  <div key={key}>
                    <div style={{ fontSize:10, color:T.muted, textAlign:'center', marginBottom:4 }}>{lbl}</div>
                    <input value={draft[key]}
                      onChange={e => {
                        const raw = e.target.value;
                        if (/^\d*\.?\d*$/.test(raw)) setDraft(d => ({ ...d, [key]: raw }));
                      }}
                      inputMode="decimal" style={{ ...inp, textAlign:'center', padding:'8px 4px', fontSize:14 }} />
                  </div>
                ))}
              </div>

              {/* quantity row — hidden for ingredients (macros are per the stated basis) */}
              {!ingredientMode && (
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10,
                padding:'8px 12px', background:T.bg, borderRadius:10 }}>
                <span style={{ fontSize:13, color:T.muted, flexShrink:0 }}>Portions x</span>
                <input value={qty} onChange={e => setQty(e.target.value)} inputMode="decimal"
                  style={{ ...inp, width:60, textAlign:'center', padding:'6px 8px', fontSize:14 }} />
                <span style={{ fontSize:12, color:T.faint }}>
                  = {Math.round(draft.k * (parseFloat(qty)||1))} kcal
                </span>
              </div>
              )}

              {(() => {
                const blocked = ingredientMode && !parseBasis(draft.per).ok;
                return (
                  <button onClick={confirmDraft} disabled={blocked}
                    style={{ width:'100%', padding:'13px', borderRadius:12, border:'none',
                      background: blocked ? T.border : T.accent, color: blocked ? T.muted : T.accentInk, fontSize:14, fontWeight:600,
                      cursor: blocked ? 'default' : 'pointer',
                      display:'flex', alignItems:'center', justifyContent:'center', gap:6 }}>
                    <Plus size={16} /> {editIdx !== null || forceEditMode ? 'Save changes' : `Add to ${slotMeta?.label.toLowerCase()}`}
                  </button>
                );
              })()}
            </div>
          )}

          {planAdd && !searching && view === 'recent' && pastList}

          {/* saved meals + ingredients - hidden when editing or when in saved meals context */}
          {planAdd && (searching || view === 'saved') && (
            <div style={{ marginBottom:8 }}>
              <div style={{ fontSize:11, color:T.muted, fontWeight:600, letterSpacing:1, marginBottom:8 }}>
                {searching ? 'SAVED' : 'SAVED MEALS & INGREDIENTS'}
              </div>
              {savedMeals.length === 0 ? (
                <p style={{ fontSize:13, color:T.faint, textAlign:'center', padding:'16px 0' }}>
                  No saved meals yet - analyze a photo or add manually above.
                </p>
              ) : (
                savedMeals
                  .filter(m => !query.trim() || m.n.toLowerCase().includes(query.toLowerCase()))
                  .map(meal => (
                    <button key={meal.id} onClick={() => pickSavedMeal(meal)}
                      style={{ width:'100%', textAlign:'left', padding:'9px 12px', marginBottom:6, borderRadius:14, border:'none',
                        background:T.surface2, cursor:'pointer', display:'flex', alignItems:'center', gap:10 }}>
                      {meal.photo
                        ? <img src={meal.photo} alt="" style={{ width:40, height:40, borderRadius:8, objectFit:'cover', flexShrink:0 }} />
                        : <div style={{ width:40, height:40, borderRadius:8, background:T.surface, flexShrink:0,
                            display:'flex', alignItems:'center', justifyContent:'center' }}><Star size={14} color={T.faint} /></div>}
                      <div style={{ flex:1, minWidth:0 }}>
                        <div style={{ fontSize:14.5, fontWeight:600, color:T.ink, display:'flex', alignItems:'center', gap:6 }}>
                          <span style={{ overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{meal.n}</span>
                          {meal.kind === 'ingredient' && (
                            <span style={{ fontSize:9, color:T.gold, fontWeight:800, letterSpacing:0.5, flexShrink:0 }}>INGREDIENT</span>
                          )}
                        </div>
                        <div style={{ ...NF, fontSize:12, color:T.muted, marginTop:1 }}>
                          {meal.kind === 'ingredient' && meal.per ? `per ${meal.per} · ` : ''}{meal.k} kcal · {meal.p}P · {meal.c}C · {meal.f}F
                        </div>
                      </div>
                      <Plus size={15} color={T.ink} style={{ flexShrink:0 }} />
                    </button>
                  ))
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
