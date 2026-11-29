import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  BarChart, Bar, Cell, LabelList, XAxis, YAxis, ResponsiveContainer, Tooltip, ReferenceLine, CartesianGrid,
  LineChart, Line,
} from 'recharts';
import { T, LABEL, NF, localDateISO, shiftISO } from '../constants.js';
import { ScreenTitle, RoundBtn, Segmented } from './ui.jsx';
import { BodyCard } from './BodyCard.jsx';

const card = { background:T.surface, borderRadius:16, padding:'16px', marginBottom:10 };
const tooltipStyle = { borderRadius:10, border:'none', background:'var(--surface-2)', color:'var(--ink)', fontSize:12 };

/*
 * Progress, cut to the two things that get used (redesign 2026-11-29, round 2):
 * the week's daily bars against the target, and the weight trend. The deficit
 * card, weekly-average bars, weekday/weekend split and streak are gone — the
 * deficit rested on a burn setting that turned out ~200 kcal high, and the
 * rest repeated the bars in harder-to-read form. One plain sentence above the
 * bars says what they add up to. AI summary and AI day plan moved into the
 * Coach chat. The bar chart and weight chart themselves are unchanged.
 */
export function ProgressTab({ weekLabel, prevWeek, nextWeek, onOpenDay, weeklyNutrition, weeklyAvg, wStats, weekData, allWeights, markers = [], goals, body }) {
  const isProtein = goals.focus === 'protein';
  const [weightFilter, setWeightFilter] = useState('week');

  // Trailing 7-day average for every logged date — the line to read the trend from.
  // Daily readings swing ±0.5 kg with water; the average is what the fat trend actually looks like.
  const avg7ByDate = (() => {
    const w = allWeights || [];
    const map = {};
    w.forEach((e, i) => {
      const from = shiftISO(e.date, -6);
      let s = 0, n = 0;
      for (let j = i; j >= 0 && w[j].date >= from; j--) { s += w[j].kg; n++; }
      map[e.date] = +(s / n).toFixed(2);
    });
    return map;
  })();

  const weightChartData = (() => {
    if (weightFilter === 'week') return weekData.map(d => ({ ...d, avg7: d.kg != null ? avg7ByDate[d.date] ?? null : null }));
    const weights = allWeights || [];
    if (weightFilter === 'month') {
      const cutoffStr = shiftISO(localDateISO(), -30); // local calendar date, never UTC
      return weights
        .filter(w => w.date >= cutoffStr)
        .map(w => {
          const d = new Date(w.date + 'T12:00:00');
          return { day: d.toLocaleDateString('en-US', { month:'short', day:'numeric' }), date: w.date, kg: w.kg, avg7: avg7ByDate[w.date] };
        });
    }
    // 'all' — group by month, average kg
    const byMonth = {};
    weights.forEach(w => {
      const key = w.date.slice(0, 7);
      if (!byMonth[key]) byMonth[key] = [];
      byMonth[key].push(w.kg);
    });
    return Object.entries(byMonth)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, kgs]) => {
        const d = new Date(key + '-15T12:00:00');
        return {
          day: d.toLocaleDateString('en-US', { month:'short', year:'2-digit' }),
          date: key,
          kg: +( kgs.reduce((s, k) => s + k, 0) / kgs.length ).toFixed(1),
        };
      });
  })();
  const hasWeight = weightChartData.some(d => d.kg !== null);
  // Axis labels as precise as the range needs: a week moves by tenths, so whole
  // tenths would print the same tick twice; the all-time view moves by kilos.
  const axisDecimals = (() => {
    const vals = weightChartData.flatMap(d => [d.kg, d.avg7]).filter(v => v != null);
    const span = vals.length ? Math.max(...vals) - Math.min(...vals) : 0;
    return span < 1 ? 2 : span < 5 ? 1 : 0;
  })();

  // Map each marker onto the x value ('day') of the chart point it belongs to.
  // week/month views: first point on or after the marker date; 'all' view: the point for its month.
  const markerLines = markers.flatMap(m => {
    const pt = weightFilter === 'all'
      ? weightChartData.find(p => p.date === m.date.slice(0, 7))
      : weightChartData.find(p => p.date >= m.date);
    return pt ? [{ x: pt.day, label: m.label, key: `${m.date}:${m.label}` }] : [];
  });

  const todayIso = localDateISO();
  const barData  = weeklyNutrition.map(d => ({
    day:     d.day,
    date:    d.date,
    value:   isProtein ? d.eaten.p : d.eaten.k,
    goal:    isProtein ? goals.protein : goals.kcal,
    isToday: d.date === todayIso,
  }));
  const barGoal   = isProtein ? goals.protein : goals.kcal;
  const barLabel  = isProtein ? 'Protein (g)' : 'Calories (kcal)';
  const barColor  = isProtein ? T.protein : T.kcal;
  /* Calories: orange under the target, red over. Protein: teal once the target
     is reached, a faded teal short of it. Today is drawn lighter: it is not over. */
  const barStatusColor = d => isProtein
    ? (d.value >= d.goal ? T.protein : 'color-mix(in oklab, var(--protein) 45%, var(--surface-2))')
    : (d.value > d.goal ? T.over : T.kcal);


  /* What the bars add up to, said plainly. Calorie focus: under the target is
     good. Protein focus: reaching it is. Days count only when food was logged. */
  const chip = { background:T.surface2, borderRadius:99, padding:'5px 10px', fontSize:12, fontWeight:600, color:T.ink };
  const summary = (() => {
    if (!weeklyAvg) return null;
    const logged = weeklyNutrition.filter(d => d.eaten.k > 0);
    if (isProtein) {
      const gap = Math.round(goals.protein - weeklyAvg.p);
      return {
        avg: weeklyAvg.p, unit: 'g protein',
        good: gap <= 0,
        verdict: gap <= 0 ? `${Math.abs(gap)} g over your ${goals.protein} g target` : `${gap} g short of your ${goals.protein} g target`,
        hit: logged.filter(d => d.eaten.p >= goals.protein).length, days: logged.length,
        other: `Calories ${weeklyAvg.k.toLocaleString()} a day · target ${goals.kcal.toLocaleString()}`,
      };
    }
    const gap = Math.round(goals.kcal - weeklyAvg.k);
    return {
      avg: weeklyAvg.k, unit: 'kcal',
      good: gap >= 0,
      verdict: gap >= 0 ? `${gap.toLocaleString()} under your ${goals.kcal.toLocaleString()} target` : `${Math.abs(gap).toLocaleString()} over your ${goals.kcal.toLocaleString()} target`,
      hit: logged.filter(d => d.eaten.k <= goals.kcal).length, days: logged.length,
      other: `Protein ${weeklyAvg.p} g a day · target ${goals.protein}`,
    };
  })();

  return (
    <div style={{ padding:'0 16px 8px' }}>
      <ScreenTitle title="Progress" sub={weekLabel}
        right={<>
          <RoundBtn onClick={prevWeek} label="Previous week"><ChevronLeft size={17} /></RoundBtn>
          <RoundBtn onClick={nextWeek} label="Next week"><ChevronRight size={17} /></RoundBtn>
        </>} />

      {/* daily bar chart */}
      <div style={{ ...card, padding:'16px 8px 12px 0' }}>
        <div style={{ paddingLeft:16, paddingRight:16, marginBottom:10 }}>
          <div style={LABEL}>This week</div>
          {!summary ? (
            <p style={{ fontSize:13, color:T.muted, marginTop:6 }}>Log meals to see the week.</p>
          ) : (
            <>
              <div style={{ display:'flex', alignItems:'baseline', gap:6, marginTop:6 }}>
                <span style={{ ...NF, fontSize:34, fontWeight:800, lineHeight:1, color: barColor }}>{summary.avg.toLocaleString()}</span>
                <span style={{ fontSize:13, color:T.muted }}>{summary.unit} a day on average</span>
              </div>
              <div style={{ fontSize:14, fontWeight:600, marginTop:4, color: summary.good ? T.ok : T.over }}>{summary.verdict}</div>
              <div style={{ display:'flex', gap:6, flexWrap:'wrap', marginTop:10 }}>
                <span style={chip}>On target {summary.hit} of {summary.days} day{summary.days === 1 ? '' : 's'}</span>
                <span style={chip}>{summary.other}</span>
              </div>
            </>
          )}
        </div>
        <div style={{ width:'100%', height:210 }}>
          <ResponsiveContainer>
            <BarChart data={barData} margin={{ top:22, right:44, bottom:2, left:8 }}>
              <XAxis dataKey="day" axisLine={false} tickLine={false} interval={0} height={34}
                tick={({ x, y, payload, index }) => {
                  const d = barData[index];
                  return (
                    <g transform={`translate(${x},${y})`}>
                      <text dy={12} textAnchor="middle" fontSize={11} fontWeight={d?.isToday ? 800 : 600} fill={d?.isToday ? T.ink : T.muted}>{payload.value}</text>
                      {d?.isToday && <text dy={25} textAnchor="middle" fontSize={9} fill={T.muted}>so far</text>}
                    </g>
                  );
                }} />
              {/* no axis: every bar carries its own number, and the target line is labelled */}
              <YAxis hide domain={[0, dataMax => Math.max(dataMax, barGoal) * 1.08]} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill:'var(--surface-2)' }}
                formatter={v => [`${v} ${isProtein ? 'g' : 'kcal'}`, isProtein ? 'Protein' : 'Calories']} />
              <ReferenceLine y={barGoal} stroke={T.ink} strokeOpacity={0.55} strokeDasharray="4 3" strokeWidth={1.5}
                label={{ value: barGoal.toLocaleString(), position:'right', fontSize:11, fontWeight:700, fill:T.muted }} />
              <Bar dataKey="value" radius={[6,6,2,2]} maxBarSize={38} cursor={onOpenDay ? 'pointer' : undefined}
                onClick={d => d?.date && onOpenDay?.(d.date)} isAnimationActive={false}>
                {barData.map(d => (
                  <Cell key={d.date} fill={barStatusColor(d)} fillOpacity={d.isToday ? 0.5 : 1} />
                ))}
                <LabelList dataKey="value" position="top" offset={6}
                  formatter={v => (v > 0 ? v.toLocaleString() : '')}
                  style={{ fontSize:10.5, fontWeight:700, fill:'var(--ink)', fontFamily:"'Archivo Variable','Archivo',sans-serif" }} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* weigh-in, right above the trend it feeds */}
      <BodyCard {...body} wStats={wStats} />

      {/* weight chart */}
      <div style={{ ...card, padding:'16px 8px 12px 0' }}>
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', paddingLeft:16, paddingRight:12, marginBottom:8 }}>
          <div style={LABEL}>Weight trend</div>
          <Segmented small value={weightFilter} onChange={setWeightFilter}
            options={[['week','Week'],['month','Month'],['all','All']]} />
        </div>
        {hasWeight && wStats?.avg7 != null && (
          <div style={{ paddingLeft:16, marginBottom:4, display:'flex', alignItems:'baseline', gap:6 }}>
            <span style={{ ...NF, fontSize:30, fontWeight:800, color:T.weight, lineHeight:1 }}>{wStats.avg7.toFixed(1)}</span>
            <span style={{ fontSize:12, color:T.muted }}>kg, 7-day average</span>
          </div>
        )}
        {hasWeight && wStats && (
          <div style={{ display:'flex', alignItems:'center', gap:12, paddingLeft:16, paddingRight:12, marginBottom:6, fontSize:11, color:T.muted, flexWrap:'wrap' }}>
            {weightFilter !== 'all' && (
              <>
                <span style={{ display:'flex', alignItems:'center', gap:4 }}><span style={{ width:14, height:3, background:T.weight, borderRadius:2, display:'inline-block' }} /> 7-day avg{wStats.avg7 != null ? ` ${wStats.avg7.toFixed(1)} kg` : ''}</span>
                <span style={{ display:'flex', alignItems:'center', gap:4 }}><span style={{ width:6, height:6, background:T.faint, borderRadius:'50%', display:'inline-block' }} /> daily</span>
              </>
            )}
            {wStats.recentPerWk != null && (
              <span style={{ marginLeft:'auto', ...NF, fontWeight:700, color: wStats.recentPerWk < 0 ? T.ok : wStats.recentPerWk > 0 ? T.over : T.muted }}>
                {wStats.recentPerWk > 0 ? '+' : ''}{wStats.recentPerWk.toFixed(2)} kg/wk <span style={{ fontWeight:400, color:T.faint }}>last 4 wks</span>
              </span>
            )}
          </div>
        )}
        {!hasWeight ? (
          <p style={{ padding:'20px 16px', textAlign:'center', color:T.muted, fontSize:13 }}>
            Log your weight in Settings to build the trend.
          </p>
        ) : (
          <div style={{ width:'100%', height:180 }}>
            <ResponsiveContainer>
              <LineChart data={weightChartData} margin={{ top:4, right:16, bottom:2, left:0 }}>
                <CartesianGrid stroke={T.border} vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize:10, fill:T.muted }} axisLine={false} tickLine={false} />
                <YAxis domain={['auto','auto']} tick={{ fontSize:10, fill:T.muted }} axisLine={false} tickLine={false} width={40}
                  tickFormatter={v => v.toFixed(axisDecimals)} />
                <Tooltip contentStyle={tooltipStyle}
                  formatter={(v, name) => v == null ? ['—', name === 'avg7' ? '7-day avg' : 'Weight'] : [`${v} kg`, name === 'avg7' ? '7-day avg' : 'Weight']} />
                {markerLines.map(m => (
                  <ReferenceLine key={m.key} x={m.x} stroke={T.gold} strokeDasharray="3 3" strokeWidth={1.5}
                    label={{ value: m.label, position:'insideTopLeft', fontSize:9, fill:T.gold, fontWeight:600 }} />
                ))}
                {weightFilter === 'all' ? (
                  <Line type="monotone" dataKey="kg" stroke={T.weight} strokeWidth={2.5}
                    dot={{ r:3, fill:T.weight, strokeWidth:0 }} activeDot={{ r:5 }} connectNulls={false} />
                ) : (
                  <>
                    <Line type="monotone" dataKey="kg" stroke={T.faint} strokeWidth={1.5}
                      dot={{ r:2.5, fill:T.faint, strokeWidth:0 }} activeDot={{ r:4 }} connectNulls={false} />
                    <Line type="monotone" dataKey="avg7" stroke={T.weight} strokeWidth={2.75}
                      dot={false} activeDot={{ r:5, fill:T.weight }} connectNulls />
                  </>
                )}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

    </div>
  );
}
