import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { T, NF, LABEL, EXERCISE_PRESETS } from '../constants.js';

/*
 * Exercise for the day, on Today under the meals (it lived on the Coach tab).
 * A preset chip fills the form rather than logging straight away, so the kcal can
 * be adjusted first; the form only shows once a chip or "Other" is picked.
 * Exercise never raises the eating target — it only deepens the deficit shown on
 * Progress (deficit-display model, see CLAUDE.md).
 */
export function ActivityCard({ exercise, exerciseK, addExercise, removeExercise }) {
  const [exName, setExName] = useState('');
  const [exKcal, setExKcal] = useState('');
  const [editing, setEditing] = useState(false);

  const submit = () => {
    const k = Math.round(parseFloat(exKcal));
    const n = exName.trim();
    if (!n || !Number.isFinite(k) || k <= 0) return;
    addExercise(n.slice(0, 28), k);
    setExName(''); setExKcal(''); setEditing(false);
  };
  const field = { fontSize:16, color:T.ink, background:T.surface2, border:'none', borderRadius:10, padding:'9px 10px', outline:'none' };
  const chip = (on) => ({ flexShrink:0, padding:'7px 11px', borderRadius:99, border:'none', cursor:'pointer', whiteSpace:'nowrap',
    background: on ? T.accent : T.surface2, color: on ? T.accentInk : T.ink, fontSize:12.5, fontWeight:600 });

  return (
    <div style={{ background:T.surface, borderRadius:16, marginBottom:10, padding:'12px 14px' }}>
      <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom: exercise.length ? 6 : 8 }}>
        <span style={{ ...LABEL, flex:1 }}>Activity</span>
        <span style={{ ...NF, fontSize:13, fontWeight:700, color:T.muted }}>
          {exerciseK > 0 ? `${exerciseK.toLocaleString()} kcal` : 'none yet'}
        </span>
      </div>

      {exercise.map((e, i) => (
        <div key={i} style={{ display:'flex', alignItems:'center', gap:8, padding:'4px 0' }}>
          <span style={{ flex:1, fontSize:15, fontWeight:600, color:T.ink, minWidth:0 }}>{e.n}</span>
          {/* Logged by the Workout half (a saved session, a golf day). Typed entries
              come first in the list, so `i` is their index in the typed array. */}
          {e.auto && (
            <span title={e.auto === 'golf' ? 'From the golf calendar' : 'From your saved workout'}
              style={{ fontSize:9, fontWeight:800, letterSpacing:0.5, color:T.ok, padding:'1px 6px', borderRadius:99,
                background:'color-mix(in oklab, var(--ok) 15%, transparent)' }}>AUTO</span>
          )}
          <span style={{ ...NF, fontSize:13, fontWeight:700, color:T.muted }}>{(+e.k || 0).toLocaleString()} kcal</span>
          {e.auto ? <span style={{ width:23 }} /> : (
            <button onClick={() => removeExercise(i)} aria-label={`Remove ${e.n}`}
              style={{ background:'none', border:'none', cursor:'pointer', padding:4, display:'flex' }}>
              <X size={15} color={T.faint} />
            </button>
          )}
        </div>
      ))}

      <div style={{ display:'flex', gap:6, overflowX:'auto', scrollbarWidth:'none', marginTop: exercise.length ? 6 : 0 }}>
        {EXERCISE_PRESETS.map(p => (
          <button key={p.n} onClick={() => { setExName(p.n); setExKcal(String(p.k)); setEditing(true); }} style={chip(editing && exName === p.n)}>
            {p.n} · {p.k}
          </button>
        ))}
        <button onClick={() => { setExName(''); setExKcal(''); setEditing(true); }} style={chip(editing && !EXERCISE_PRESETS.some(p => p.n === exName))}>
          Other
        </button>
      </div>

      {editing && (
        <div style={{ display:'flex', gap:6, marginTop:8 }}>
          <input value={exName} onChange={e => setExName(e.target.value)} placeholder="What did you do?" aria-label="Activity"
            onKeyDown={e => { if (e.key === 'Enter') submit(); }} style={{ ...field, flex:1, minWidth:0 }} />
          <input value={exKcal} onChange={e => { if (/^\d*$/.test(e.target.value)) setExKcal(e.target.value); }}
            placeholder="kcal" inputMode="numeric" aria-label="Calories burned"
            onKeyDown={e => { if (e.key === 'Enter') submit(); }}
            style={{ ...field, width:70, textAlign:'center', fontWeight:700 }} />
          <button onClick={submit} aria-label="Log activity"
            style={{ background:T.accent, border:'none', borderRadius:99, width:40, cursor:'pointer',
              display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
            <Plus size={17} color={T.accentInk} />
          </button>
        </div>
      )}
    </div>
  );
}
