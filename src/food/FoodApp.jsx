import { useState, useEffect, useMemo, lazy, Suspense } from 'react';
import { ChevronLeft, ChevronRight, MessageSquare } from 'lucide-react';
import { T, NF, sf, SLOTS, toArr, one, sumSlot, isSkipOnly, getDayMeta, localDateISO, shiftISO, pickItemMeta } from './constants.js';
import { useFood } from './FoodProvider.jsx';
import { LoginScreen } from './components/LoginScreen.jsx';
import { useItemSheet } from './hooks/useItemSheet.js';
import { ScreenTitle, RoundBtn, Ring, Segmented } from './components/ui.jsx';
import { MealCard, SnackChips } from './components/MealCard.jsx';
import { ActivityCard } from './components/ActivityCard.jsx';
import { AddItemSheet } from './components/AddItemSheet.jsx';
import { AnalyzeSheet } from './components/AnalyzeSheet.jsx';
import { SettingsTab } from './components/SettingsTab.jsx';
import { SavedMealsTab } from './components/SavedMealsTab.jsx';
import { aiWeeklySummary, aiGenerateDayPlan, compressImage } from './api.js';
import { pastMealIndex } from './pastMeals.js';

// Heavy, not-on-first-paint pieces load on demand: Progress pulls in recharts, and the
// Coach chat is never needed to see today's food.
const ProgressTab = lazy(() => import('./components/ProgressTab.jsx').then(m => ({ default: m.ProgressTab })));
const AiChat      = lazy(() => import('./components/AiChat.jsx').then(m => ({ default: m.AiChat })));

const TabFallback = () => (
  <div style={{ padding:'40px 16px', textAlign:'center', ...NF, fontSize:13, color:T.muted }}>Loading…</div>
);

/*
 * The Food half of the merged app: the Nutrition app's screens, moved across
 * (2026-11-29). One component, three places, chosen by `view`:
 *   'log'      — the Food tab: the day's meals (Log) or the library (Saved)
 *   'progress' — the Progress tab
 *   'settings' — the Food section inside Settings
 * All three read the one food store from FoodProvider; each has its own sheets.
 */
export default function FoodApp({ view = 'log', onOpenDay = () => {} }) {
  const { session, authLoading, signIn, signUp, signOut, user, app } = useFood();
  const sheet = useItemSheet({
    sel:          app.sel,
    day:          app.day,
    addItem:      app.addItem,
    replaceItem:  app.replaceItem,
    setSlotPhoto:       app.setSlotPhoto,
    setSlotPhotoIfEmpty: app.setSlotPhotoIfEmpty,
    saveMeal:           app.saveMeal,
    syncPhotoToMealLib: app.syncPhotoToMealLib,
    savedMeals:         app.savedMeals,
  });

  const [savedEditMeal,  setSavedEditMeal]  = useState(null);
  const [savedSheetKind, setSavedSheetKind] = useState('meal'); // 'meal' | 'ingredient'

  const savedMealsSheet = useItemSheet({
    sel: {}, day: app.day,
    addItem: () => {}, replaceItem: () => {}, setSlotPhoto: () => {},
    saveMeal: null, syncPhotoToMealLib: null,
    savedMeals: app.savedMeals,
    onConfirmItem: (item, photo) => {
      const isIng = savedSheetKind === 'ingredient';
      if (savedEditMeal) {
        app.updateSavedMeal(savedEditMeal.id, { n: item.n, k: item.k, p: item.p, c: item.c, f: item.f,
          ...(isIng ? { per: item.per || savedEditMeal.per || '' } : {}) });
        if (photo) app.setSavedMealPhoto(savedEditMeal.id, photo);
        setSavedEditMeal(null);
      } else {
        app.createSavedMeal(isIng ? { ...item, kind: 'ingredient', per: item.per || '' } : item, photo);
      }
    },
  });

  const openEditSavedMeal = (meal) => {
    setSavedEditMeal(meal);
    setSavedSheetKind(meal.kind === 'ingredient' ? 'ingredient' : 'meal');
    savedMealsSheet.openSheet('saved', null, { custom: true, n: meal.n, k: meal.k, p: meal.p, c: meal.c, f: meal.f,
      ...(meal.kind === 'ingredient' && meal.per ? { per: meal.per } : {}) });
  };

  // clipboard: { slotKey, items, label, fromDay }
  const [clipboard,     setClipboard]    = useState(null);
  const [analyzeSlot,   setAnalyzeSlot]  = useState(null);
  const [analyzeSaved,  setAnalyzeSaved] = useState(false);
  // continue a prior AI analysis: { type:'slot', slotKey, idx, item } | { type:'saved', meal }
  const [analysisCtx,   setAnalysisCtx]  = useState(null);

  const { day, setDay, meta, sel, chk, photos, eaten } = app;
  // Log | Saved inside the Food tab; Progress and Settings are their own places.
  const [foodPane, setFoodPane] = useState('plan');
  const tab = view === 'log' ? foodPane : view;
  const savedMealNames = useMemo(() =>
    new Set(app.savedMeals.filter(m => m.kind !== 'ingredient').map(m => m.n.toLowerCase())), [app.savedMeals]);
  const { openSheet, closeSheet, open, generatingSlot, photoErr, setPhotoErr, handleGeneratePhoto } = sheet;
  // Everything logged on other days, for "Logged before" in the add sheet. Rebuilt only
  // when the log or the day changes, never per keystroke.
  const pastIndex = useMemo(() => pastMealIndex(app.data.selections, day), [app.data.selections, day]);
  // The day's slot photo travels with an item only when it was that slot's first item —
  // the photo belongs to the meal, not to the Coke added after it.
  const pastPhotoFor = entry => entry.idx === 0 ? (app.slotPhotos[entry.date]?.[entry.slot] || null) : null;

  const todayISO = localDateISO();

  const [chatOpen, setChatOpen] = useState(false);

  const handleSignOut = async () => {
    app.clearLocalData();
    await signOut();
  };

  if (authLoading) return (
    <div style={{ minHeight:'100svh', background:T.bg, display:'flex', alignItems:'center', justifyContent:'center' }}>
      <div style={{ ...NF, fontSize:14, color:T.muted }}>Loading…</div>
    </div>
  );

  if (!session && !import.meta.env.DEV) return <LoginScreen signIn={signIn} signUp={signUp} />;

  /* ── week label for header ── */
  const weekLabel = (() => {
    const s = new Date(app.weekStart + 'T12:00:00');
    const e = new Date(app.weekStart + 'T12:00:00'); e.setDate(e.getDate() + 6);
    return `${s.toLocaleDateString('en-AU', { month:'short', day:'numeric' })} – ${e.toLocaleDateString('en-AU', { month:'short', day:'numeric' })}`;
  })();

  /* ── clipboard helpers ── */
  const copySlot = (slotKey) => {
    const items = toArr(sel[slotKey]);
    const label = SLOTS.find(s => s.key === slotKey)?.label || slotKey;
    const photo = photos[slotKey] || null;
    setClipboard({ slotKey, items, label, fromDay: meta.name, photo });
  };

  const pasteToSlot = (slotKey) => {
    if (!clipboard) return;
    app.setSlotItems(slotKey, clipboard.items);
    if (clipboard.photo) app.setSlotPhoto(slotKey, clipboard.photo);
    setClipboard(null);
  };

  /* ── AI callbacks passed to ProgressTab ── */
  const onAiSummary = async () => {
    const days = app.weekDates.map(date => {
      const dm = getDayMeta(date);
      const s  = app.data.selections[date] || {};
      const c  = app.data.checked[date]    || {};
      return {
        date,
        label: dm.name,
        slots: SLOTS.map(sl => ({
          key:   sl.key,
          label: sl.label,
          items: toArr(s[sl.key]).map(v => one(v)).filter(Boolean),
        })),
        checked: c,
      };
    }).filter(d => d.slots.some(s => s.items.length > 0));
    if (!days.length) throw new Error('No meals logged this week yet.');
    return aiWeeklySummary({ weekLabel, days, weights: app.weights, goals: app.goals });
  };

  const onAiPlan = async () => {
    const dm = getDayMeta(day);
    const s  = app.data.selections[day] || {};
    const slotInfo = SLOTS.map(sl => {
      const items = toArr(s[sl.key]).map(v => one(v)).filter(v => v && !v.skip);
      return { key: sl.key, label: sl.label, hasItems: items.length > 0, summary: items.map(i => i.n).join(', ') };
    });
    const emptySlots    = slotInfo.filter(s => !s.hasItems).map(s => s.key);
    const filledSummary = slotInfo.filter(s => s.hasItems).map(s => `${s.label}: ${s.summary}`).join('; ');
    const plan = await aiGenerateDayPlan({
      savedMeals: app.savedMeals.filter(m => m.kind !== 'ingredient'), goals: app.goals,
      dayLabel: dm.name, emptySlots, filledSummary,
    });
    app.applyDayPlan(day, plan);
  };

  const paneBar = (
    <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8, marginBottom:12 }}>
      <Segmented value={foodPane} onChange={setFoodPane} options={[['plan','Log'],['saved','Saved']]} />
      <button onClick={() => setChatOpen(true)} aria-label="Ask about food"
        style={{ display:'flex', alignItems:'center', gap:6, height:32, padding:'0 12px', borderRadius:99, border:'none',
          background:T.surface2, color:T.ink, fontSize:12.5, fontWeight:700, cursor:'pointer' }}>
        <MessageSquare size={14} /> Ask about food
      </button>
    </div>
  );

  return (
    <div style={{ background:T.bg, minHeight:'100%', color:T.ink, ...sf }}>
      <div style={{ maxWidth:430, margin:'0 auto', paddingBottom: view === 'settings' ? 0 : 110 }}>

        {/* ── today ── */}
        {tab === 'plan' && (() => {
          const isToday = day === todayISO;
          const dateLine = new Date(day + 'T12:00:00').toLocaleDateString('en-AU', { weekday:'short', day:'numeric', month:'short' });
          const proteinFirst = app.goals.focus === 'protein';
          const kcalRing = <Ring value={eaten.k} goal={app.goals.kcal} unit="kcal" color={T.kcal} size={proteinFirst ? 72 : 104} stroke={proteinFirst ? 9 : 10} />;
          const protRing = <Ring value={eaten.p} goal={app.goals.protein} unit="g" color={T.protein} overColor={T.protein}
            caption={eaten.p > app.goals.protein ? 'protein, over' : 'protein left'} size={proteinFirst ? 104 : 72} stroke={proteinFirst ? 10 : 9} />;
          const emptySnacks = SLOTS.filter(s => s.optional && toArr(sel[s.key]).length === 0);
          return (
            <div style={{ padding:'0 16px 8px' }}>
              <ScreenTitle
                title={isToday ? 'Food' : meta.name}
                sub={isToday ? dateLine : `${dateLine} · not today`}
                right={<>
                  {!isToday && <button onClick={() => setDay(todayISO)}
                    style={{ height:34, padding:'0 12px', borderRadius:99, border:'none', background:T.accent, color:T.accentInk, fontSize:13, fontWeight:700, cursor:'pointer' }}>Today</button>}
                  <RoundBtn onClick={app.prevWeek} label="Previous week"><ChevronLeft size={17} /></RoundBtn>
                  <RoundBtn onClick={app.nextWeek} label="Next week"><ChevronRight size={17} /></RoundBtn>
                </>}
              />
              {paneBar}

              {/* week strip, Workout-style: black chip for the day open, a dot where food is logged */}
              <div style={{ display:'grid', gridTemplateColumns:'repeat(7, 1fr)', gap:5, marginBottom:12 }}>
                {app.weekDates.map(date => {
                  const active = date === day;
                  const d = new Date(date + 'T12:00:00');
                  const logged = Object.values(app.data.selections[date] || {}).some(v => toArr(v).length > 0);
                  return (
                    <button key={date} onClick={() => { setDay(date); closeSheet(); }} aria-pressed={active}
                      aria-label={d.toLocaleDateString('en-AU', { weekday:'long', day:'numeric', month:'long' })}
                      style={{ padding:'7px 0 6px', borderRadius:12, border: date === todayISO && !active ? `1.5px solid ${T.ink}` : '1.5px solid transparent',
                        cursor:'pointer', background: active ? T.accent : T.surface, color: active ? T.accentInk : T.muted,
                        display:'flex', flexDirection:'column', alignItems:'center', gap:1, position:'relative' }}>
                      <span style={{ fontSize:11, fontWeight:600 }}>{d.toLocaleDateString('en-AU', { weekday:'narrow' })}</span>
                      <span style={{ ...NF, fontSize:17, fontWeight:800, color: active ? T.accentInk : T.ink }}>{d.getDate()}</span>
                      <span style={{ width:4, height:4, borderRadius:9, background: logged && !active ? T.kcal : 'transparent' }} />
                    </button>
                  );
                })}
              </div>

              {/* what is left today: two rings and the numbers behind them */}
              <div style={{ background:T.surface, borderRadius:16, padding:'14px 16px', marginBottom:10, display:'flex', alignItems:'center', gap:14 }}>
                {proteinFirst ? protRing : kcalRing}
                {proteinFirst ? kcalRing : protRing}
                <div style={{ minWidth:0, display:'flex', flexDirection:'column', gap:4, fontSize:12.5, color:T.muted }}>
                  <span><b style={{ ...NF, fontSize:15, color: eaten.k > app.goals.kcal ? T.over : T.ink }}>{eaten.k.toLocaleString()}</b> / {app.goals.kcal.toLocaleString()} kcal</span>
                  <span><b style={{ ...NF, fontSize:15, color:T.ink }}>{eaten.p}</b> / {app.goals.protein} g protein</span>
                  <span>C <b style={{ color: app.goals.carbs && eaten.c > app.goals.carbs ? T.over : T.ink }}>{eaten.c}</b> · F <b style={{ color: app.goals.fat && eaten.f > app.goals.fat ? T.over : T.ink }}>{eaten.f}</b></span>
                </div>
              </div>

              {SLOTS.map(s => {
                const items    = toArr(sel[s.key]);
                if (s.optional && items.length === 0) return null; // folded into the chips below
                const skipOnly = isSkipOnly(items);
                const photo    = photos[s.key] || null;
                return (
                  <MealCard
                    key={s.key}
                    slot={s}
                    items={items}
                    totals={sumSlot(items)}
                    isChecked={!!chk[s.key]}
                    skipOnly={skipOnly}
                    photo={photo}
                    hasFood={!skipOnly && items.filter(v => one(v) && !one(v)?.skip).length > 0}
                    isGenerating={generatingSlot === s.key}
                    photoErr={!generatingSlot ? photoErr : null}
                    clipboard={clipboard}
                    onCheck={() => app.toggleCheck(s.key)}
                    onAdd={() => openSheet(s.key)}
                    onEdit={idx => openSheet(s.key, idx)}
                    onRemoveItem={idx => app.removeItem(s.key, idx)}
                    onRemovePhoto={() => app.removeSlotPhoto(s.key)}
                    onGeneratePhoto={() => handleGeneratePhoto(s.key)}
                    onPickPhoto={async (dataUrl) => app.setSlotPhoto(s.key, await compressImage(dataUrl, 600, 0.75))}
                    onClearError={() => setPhotoErr(null)}
                    onCopy={() => copySlot(s.key)}
                    onPaste={() => pasteToSlot(s.key)}
                    onCancelCopy={() => setClipboard(null)}
                    onSaveItem={item => app.saveMeal({ n:item.n, k:item.k, p:item.p, c:item.c, f:item.f, ...pickItemMeta(item) }, photo)}
                    onViewAnalysis={(item, idx) => setAnalysisCtx({ type:'slot', slotKey: s.key, idx, item })}
                    onUnsaveItem={item => {
                      const saved = app.savedMeals.find(m => m.n.toLowerCase() === item.n.toLowerCase());
                      if (saved) app.removeSavedMeal(saved.id);
                    }}
                    focus={app.goals.focus}
                    savedMealNames={savedMealNames}
                  />
                );
              })}

              <SnackChips slots={emptySnacks} onAdd={key => openSheet(key)} clipboard={clipboard} onPaste={pasteToSlot} />

              <ActivityCard exercise={app.exercise} exerciseK={app.exerciseK}
                addExercise={app.addExercise} removeExercise={app.removeExercise} />
            </div>
          );
        })()}

        {/* ── progress tab ── */}
        {tab === 'progress' && (
          <Suspense fallback={<TabFallback />}>
            <ProgressTab
              weekLabel={weekLabel} prevWeek={app.prevWeek} nextWeek={app.nextWeek}
              onOpenDay={date => { setDay(date); setFoodPane('plan'); onOpenDay?.(); window.scrollTo(0, 0); }}
              weeklyNutrition={app.weeklyNutrition}
              weeklyAvg={app.weeklyAvg}
              wStats={app.wStats}
              weekData={app.weekData}
              allWeights={app.weights}
              markers={app.markers}
              goals={app.goals}
              body={{ wInput: app.wInput, setWInput: app.setWInput, day: app.day, logWeight: app.logWeight,
                waistInput: app.waistInput, setWaistInput: app.setWaistInput, logWaist: app.logWaist, waistStats: app.waistStats }}
            />
          </Suspense>
        )}

        {/* ── settings tab ── */}
        {tab === 'settings' && (
          <SettingsTab
            day={app.day}
            markers={app.markers} addMarker={app.addMarker} removeMarker={app.removeMarker}
            calibration={app.calibration}
            goals={app.goals} updateGoals={app.updateGoals}
            embedded
            getQuickBackup={app.getQuickBackup} getArchiveBackup={app.getArchiveBackup} importData={app.importData}
            userEmail={user?.email} onSignOut={handleSignOut}
          />
        )}

        {/* ── saved meals tab ── */}
        {tab === 'saved' && (
          <SavedMealsTab
            title={<><ScreenTitle title="Saved" sub={`${app.savedMeals.filter(m => m.kind !== 'ingredient').length} meals · ${app.savedMeals.filter(m => m.kind === 'ingredient').length} ingredients`} />{paneBar}</>}
            savedMeals={app.savedMeals}
            removeSavedMeal={app.removeSavedMeal}
            setSavedMealPhoto={app.setSavedMealPhoto}
            addItem={app.addItem}
            setSlotPhoto={app.setSlotPhotoIfEmpty}
            onOpenAddSheet={(kind) => { setSavedSheetKind(kind === 'ingredient' ? 'ingredient' : 'meal'); savedMealsSheet.openSheet('saved'); }}
            onEditSavedMeal={openEditSavedMeal}
            onViewAnalysis={meal => setAnalysisCtx({ type:'saved', meal })}
          />
        )}
      </div>

      {/* ── the food coach, from "Ask about food" ── */}
      {view === 'log' && <Suspense fallback={null}>
      <AiChat open={chatOpen} onClose={() => setChatOpen(false)} onAiSummary={onAiSummary} onAiPlan={onAiPlan} dayContext={{
        dayName: meta.name,
        hour:    new Date().getHours(),
        goals:   app.goals,
        eaten:   eaten,
        exercise: app.exercise,
        ingredients: app.ingredientsList,
        savedMeals: app.savedMeals.filter(m => m.kind !== 'ingredient').map(m => ({ n: m.n, k: m.k, p: m.p, c: m.c, f: m.f })),
        weeklyAvg: app.weeklyAvg,
        weeklyDeficit: app.weeklyDeficit,
        weekDays: app.weeklyNutrition.map(d => ({
          date: d.date, day: d.day, eaten: d.eaten,
          exercise: toArr(app.exerciseByDate[d.date]),
          checked: Object.values(app.data.checked[d.date] || {}).some(Boolean),
        })),
        recentExercise: Object.entries(app.exerciseByDate || {})
          .filter(([date, arr]) => arr?.length && date >= shiftISO(todayISO, -14) && date < app.weekStart)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, arr]) => ({ date, entries: arr })),
        wStats: app.wStats,
        waistStats: app.waistStats,
        splitAvg: app.splitAvg,
        markers: app.markers,
        slots:   SLOTS.map(s => ({
          label:   s.label,
          items:   toArr(sel[s.key]).map(v => one(v)).filter(Boolean),
          checked: !!chk[s.key],
        })),
      }} />
      </Suspense>}

      {/* ── add / edit item sheet (plan) ── */}
      {open && (
        <AddItemSheet sheet={sheet} pastIndex={pastIndex} pastPhotoFor={pastPhotoFor} ensurePhotos={app.ensurePhotos} onOpenAnalyze={() => {
          const key = sheet.slotMeta?.key;
          sheet.closeSheet();
          setAnalyzeSlot(key);
        }} />
      )}

      {/* ── add / edit item sheet (saved meals library) ── */}
      {savedMealsSheet.open && (
        <AddItemSheet
          sheet={{
            ...savedMealsSheet,
            slotMeta: { label: savedEditMeal ? savedEditMeal.n : (savedSheetKind === 'ingredient' ? 'New Ingredient' : 'Saved Meals'), key: 'saved' },
            closeSheet: () => { savedMealsSheet.closeSheet(); setSavedEditMeal(null); setSavedSheetKind('meal'); },
          }}
          forceEditMode={!!savedEditMeal}
          ingredientMode={savedSheetKind === 'ingredient'}
          onOpenAnalyze={() => { savedMealsSheet.closeSheet(); setSavedEditMeal(null); setAnalyzeSaved(true); }}
        />
      )}

      {/* ── photo + chat analyzer sheet (plan slot) ── */}
      <AnalyzeSheet
        open={!!analyzeSlot}
        slotMeta={SLOTS.find(s => s.key === analyzeSlot)}
        learnedLibrary={app.ingredientsList}
        onClose={() => setAnalyzeSlot(null)}
        onConfirm={(item, photo) => { app.addItem(analyzeSlot, item); if (photo) app.setSlotPhotoIfEmpty(analyzeSlot, photo); setAnalyzeSlot(null); }}
      />

      {/* ── photo + chat analyzer sheet (saved meals / ingredients) ── */}
      <AnalyzeSheet
        open={analyzeSaved}
        slotMeta={{ label: savedSheetKind === 'ingredient' ? 'New Ingredient' : 'Saved Meals' }}
        learnedLibrary={app.ingredientsList}
        confirmLabel={savedSheetKind === 'ingredient' ? 'Save as ingredient' : null}
        onClose={() => { setAnalyzeSaved(false); setSavedSheetKind('meal'); }}
        onConfirm={(item, photo) => {
          app.createSavedMeal(savedSheetKind === 'ingredient' ? { ...item, kind: 'ingredient', per: '' } : item, photo);
          setAnalyzeSaved(false); setSavedSheetKind('meal');
        }}
      />

      {/* ── continue a prior AI analysis (tap item / meal name) ── */}
      {analysisCtx && (() => {
        const src   = analysisCtx.type === 'slot' ? analysisCtx.item : analysisCtx.meal;
        const photo = analysisCtx.type === 'slot' ? (photos[analysisCtx.slotKey] || null) : (analysisCtx.meal.photo || null);
        return (
          <AnalyzeSheet
            open
            slotMeta={analysisCtx.type === 'slot'
              ? SLOTS.find(s => s.key === analysisCtx.slotKey)
              : { label: src.n }}
            initial={{
              history: src.aiChat || [{ role: 'assistant', text: src.analysis }],
              photos:  photo ? [photo] : [],
              macros:  src,
            }}
            confirmLabel={analysisCtx.type === 'slot' ? 'Update item' : 'Update saved meal'}
            learnedLibrary={app.ingredientsList}
            onClose={() => setAnalysisCtx(null)}
            onConfirm={(item, newPhoto) => {
              if (analysisCtx.type === 'slot') {
                app.replaceItem(analysisCtx.slotKey, analysisCtx.idx, item);
                // Re-analysing the first item may refresh the slot photo; later items never replace it
                if (newPhoto) (analysisCtx.idx === 0 ? app.setSlotPhoto : app.setSlotPhotoIfEmpty)(analysisCtx.slotKey, newPhoto);
              } else {
                const { custom: _c, ...updates } = item;
                app.updateSavedMeal(analysisCtx.meal.id, updates);
                if (newPhoto) app.setSavedMealPhoto(analysisCtx.meal.id, newPhoto);
              }
              setAnalysisCtx(null);
            }}
          />
        );
      })()}
    </div>
  );
}
