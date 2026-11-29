import { Plus } from 'lucide-react';
import { T, LABEL, inp } from '../constants.js';
import { StatCard } from './ui.jsx';

/*
 * Weight and waist logging, with the weight stats. Moved from Settings to
 * Progress (2026-11-29, user's request) so the weigh-in sits right above the
 * weight trend it feeds. Logs for the day open on Today (`day`).
 */
export function BodyCard({ wInput, setWInput, day, logWeight, wStats, waistInput, setWaistInput, logWaist, waistStats }) {
  const dayLabel = (() => {
    try { return new Date(day + 'T12:00:00').toLocaleDateString('en-AU', { weekday:'long', month:'short', day:'numeric' }); }
    catch { return day; }
  })();

  return (
    <div style={{ background:T.surface, borderRadius:16, padding:16, marginBottom:10 }}>
      <div style={{ ...LABEL, marginBottom:8 }}>Body</div>
      <div style={{ fontSize:12.5, color:T.muted, marginBottom:10 }}>
        Logging for <b style={{ color:T.ink }}>{dayLabel}</b>. Pick another day on Food to log that day.
      </div>
      <div style={{ display:'flex', gap:8, alignItems:'center', marginBottom:6 }}>
        <input value={wInput} onChange={e => setWInput(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && logWeight()}
          inputMode="decimal" placeholder={wStats?.current != null ? `${wStats.current}` : '87.5'}
          style={{ ...inp, flex:1 }} />
        <span style={{ color:T.muted, fontSize:14, flexShrink:0 }}>kg</span>
        <button onClick={logWeight}
          style={{ flexShrink:0, padding:'12px 18px', borderRadius:99, border:'none',
            background:T.accent, color:T.accentInk, fontSize:14, fontWeight:700, cursor:'pointer',
            display:'flex', alignItems:'center', gap:5 }}>
          <Plus size={16} /> Log
        </button>
      </div>
      {wStats && (() => {
        const rate = wStats.recentPerWk ?? wStats.perWk;
        const recent = wStats.recentPerWk != null;
        return (
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr', gap:8, marginTop:10 }}>
            <StatCard label="Current" value={wStats.current.toFixed(1)} unit={wStats.avg7 != null ? `kg · 7d avg ${wStats.avg7.toFixed(1)}` : 'kg'}
              description="Most recent weigh-in. The 7-day average is the number to judge progress by — daily readings swing with water." />
            <StatCard label="Change"
              value={wStats.change === null ? '—' : `${wStats.change > 0 ? '+' : ''}${wStats.change.toFixed(1)}`}
              unit="kg"
              color={wStats.change === null ? T.muted : wStats.change < 0 ? T.ok : wStats.change > 0 ? T.over : T.ink}
              description="Total difference between your first and most recent entry" />
            <StatCard label={recent ? '4-wk rate' : 'Per week'} unit="kg/wk"
              value={rate == null ? '—' : `${rate > 0 ? '+' : ''}${rate.toFixed(2)}`}
              color={rate == null ? T.muted : rate < 0 ? T.ok : rate > 0 ? T.over : T.ink}
              description={recent
                ? 'Weekly rate over the last 4 weeks, from 7-day-averaged weight at each end. Shows a stall or a whoosh that the lifetime rate hides.'
                : 'Average weekly rate across all entries (needs 4+ weeks of data for the recent rate)'} />
          </div>
        );
      })()}

      {/* waist — unaffected by creatine / glycogen water, so it keeps moving when the scale stalls */}
      <div style={{ marginTop:14, paddingTop:12, borderTop:`1px solid ${T.border}` }}>
        <div style={{ display:'flex', gap:8, alignItems:'center' }}>
          <span style={{ fontSize:13, color:T.muted, flexShrink:0 }}>Waist</span>
          <input value={waistInput} onChange={e => setWaistInput(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && logWaist()}
            inputMode="decimal" placeholder={waistStats?.current != null ? `${waistStats.current}` : '92.0'}
            style={{ ...inp, flex:1, padding:'9px 12px', fontSize:15 }} />
          <span style={{ color:T.muted, fontSize:13, flexShrink:0 }}>cm</span>
          <button onClick={logWaist}
            style={{ flexShrink:0, padding:'10px 14px', borderRadius:99, border:'none',
              background:T.surface2, color:T.ink, fontSize:13, fontWeight:700, cursor:'pointer' }}>
            Log
          </button>
        </div>
        {waistStats && (
          <div style={{ fontSize:12, color:T.muted, marginTop:8 }}>
            Latest <b style={{ color:T.ink }}>{waistStats.current} cm</b>
            {waistStats.change4wk != null && <> · <b style={{ color: waistStats.change4wk < 0 ? T.ok : waistStats.change4wk > 0 ? T.over : T.ink }}>{waistStats.change4wk > 0 ? '+' : ''}{waistStats.change4wk} cm</b> last 4 wks</>}
            {waistStats.change != null && <> · {waistStats.change > 0 ? '+' : ''}{waistStats.change} cm overall</>}
            <span style={{ color:T.faint }}> — weekly, same spot at the navel, relaxed.</span>
          </div>
        )}
      </div>
    </div>
  );
}
