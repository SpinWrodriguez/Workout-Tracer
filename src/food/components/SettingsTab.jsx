import { useRef, useState } from 'react';
import { Plus, X, Download, Upload, CheckCircle, AlertCircle, LogOut } from 'lucide-react';
import { T, LABEL, NF, inp, localDateISO } from '../constants.js';
import { Fold, ScreenTitle } from './ui.jsx';

export function SettingsTab({ day, markers = [], addMarker, removeMarker, calibration, goals, updateGoals, embedded = false, getQuickBackup, getArchiveBackup, importData, userEmail, onSignOut }) {
  const fileRef = useRef(null);
  const [calWin, setCalWin] = useState('w8');
  const [markerLabel, setMarkerLabel] = useState('');
  const [markerDate,  setMarkerDate]  = useState(day);
  const submitMarker = () => {
    if (!markerLabel.trim() || !markerDate) return;
    addMarker(markerDate, markerLabel);
    setMarkerLabel('');
  };
  const fmtMarkerDate = (d) => {
    try { return new Date(d + 'T12:00:00').toLocaleDateString('en-AU', { day:'numeric', month:'short', year:'numeric' }); }
    catch { return d; }
  };
  const [importStatus, setImportStatus] = useState(null); // 'ok' | 'err' | 'quick' | 'archive'

  const dateStr = localDateISO(); // local calendar date for the backup filename, never UTC

  const handleQuickBackup = () => {
    try {
      const data = getQuickBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href = url; a.download = `nutrition-backup-${dateStr}.json`; a.click();
      URL.revokeObjectURL(url);
    } catch {}
  };

  const handleArchiveBackup = async () => {
    setImportStatus('archive');
    try {
      const blob = await getArchiveBackup();
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href = url; a.download = `nutrition-archive-${dateStr}.zip`; a.click();
      URL.revokeObjectURL(url);
    } catch {}
    setImportStatus(null);
  };

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      if (file.name.endsWith('.zip')) {
        const { default: JSZip } = await import('jszip');
        const zip = await JSZip.loadAsync(file);
        const dataFile = zip.file('data.json');
        if (!dataFile) throw new Error('Invalid archive');
        const raw = JSON.parse(await dataFile.async('string'));
        const _photos = { slots: {}, meals: {} };
        for (const [path, entry] of Object.entries(zip.files)) {
          if (entry.dir || !path.startsWith('photos/')) continue;
          const filename = path.slice('photos/'.length);
          const b64 = await entry.async('base64');
          const dataUrl = `data:image/jpeg;base64,${b64}`;
          const slotMatch = filename.match(/^slot_(\d{4}-\d{2}-\d{2})_(.+)\.jpg$/);
          if (slotMatch) {
            const [, date, slot] = slotMatch;
            if (!_photos.slots[date]) _photos.slots[date] = {};
            _photos.slots[date][slot] = dataUrl;
          } else if (filename.startsWith('meal_')) {
            const id = filename.replace(/^meal_/, '').replace(/\.jpg$/, '');
            _photos.meals[id] = dataUrl;
          }
        }
        await importData({ ...raw, _photos });
      } else {
        const text = await file.text();
        await importData(JSON.parse(text));
      }
      setImportStatus('ok');
    } catch {
      setImportStatus('err');
    }
    setTimeout(() => setImportStatus(null), 3000);
  };

  return (
    <div style={{ padding: embedded ? 0 : '0 16px 8px' }}>
      {!embedded && <ScreenTitle title="Settings" />}

      <Fold title="Goals" sub={`${goals.kcal} kcal · ${goals.protein} g protein · burn ${goals.maintenance ?? '—'}`} id="goals">

        <div style={{ display:'flex', gap:8, marginBottom:14 }}>
          {['calorie', 'protein'].map(f => (
            <button key={f} onClick={() => updateGoals({ focus: f })}
              style={{ flex:1, padding:'10px 0', borderRadius:99, border:'none',
                background: goals.focus === f ? T.accent : T.surface2,
                color: goals.focus === f ? T.accentInk : T.ink,
                fontSize:13, fontWeight:600, cursor:'pointer' }}>
              {f === 'calorie' ? 'Calorie focused' : 'Protein focused'}
            </button>
          ))}
        </div>

        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
          {[
            { key:'kcal',    label:'Calories', unit:'kcal' },
            { key:'protein', label:'Protein',  unit:'g'    },
            { key:'carbs',   label:'Carbs',    unit:'g'    },
            { key:'fat',     label:'Fat',      unit:'g'    },
          ].map(({ key, label, unit }) => (
            <div key={key}>
              <div style={{ fontSize:11, color:T.muted, marginBottom:4, fontWeight:500 }}>{label} ({unit})</div>
              <input type="text" inputMode="numeric"
                value={goals[key] ?? ''}
                onChange={e => { const v = parseInt(e.target.value); if (!isNaN(v) && v >= 0) updateGoals({ [key]: v }); }}
                style={{ ...inp, padding:'9px 12px', fontSize:15 }}
              />
            </div>
          ))}
        </div>

        {/* daily burn (maintenance) — the number every deficit figure in Coach rests on */}
        <div style={{ marginTop:14, paddingTop:12, borderTop:`1px solid ${T.border}` }}>
          <div style={{ fontSize:11, color:T.muted, marginBottom:4, fontWeight:500 }}>Daily burn without exercise (kcal)</div>
          <input type="text" inputMode="numeric" value={goals.maintenance ?? ''}
            onChange={e => { const v = parseInt(e.target.value); if (!isNaN(v) && v >= 0) updateGoals({ maintenance: v }); }}
            style={{ ...inp, padding:'9px 12px', fontSize:15 }} />
          <div style={{ fontSize:11, color:T.faint, marginTop:4 }}>
            Coach's deficit = this + logged exercise − eaten. Exercise never raises the eating target.
          </div>

          {/* reality check: what your own intake, exercise and 7-day-avg scale imply */}
          {calibration && (calibration.w4 || calibration.w8 || calibration.w12) && (() => {
            const cal = calibration[calWin];
            const inWindow = cal ? markers.filter(m => m.date >= cal.from && m.date <= cal.to) : [];
            const diff = cal ? cal.maint - (goals.maintenance || 0) : null;
            const fmt = d => new Date(d + 'T12:00:00').toLocaleDateString('en-AU', { day:'numeric', month:'short' });
            let verdict = null;
            if (cal && !inWindow.length) {
              if (Math.abs(diff) < 100) verdict = { color:T.ok, text:`Your setting looks right. Your scale over the last ${cal.windowDays / 7} weeks implies about ${cal.maint.toLocaleString()}.` };
              else verdict = { color:T.gold, text:`Your setting looks about ${Math.abs(diff)} too ${diff < 0 ? 'high' : 'low'}. Your scale over the last ${cal.windowDays / 7} weeks implies about ${cal.maint.toLocaleString()}. Edit the number above if this holds for two checks in a row.` };
            }
            return (
              <div style={{ marginTop:10, background:T.surface2, borderRadius:12, padding:'10px 12px' }}>
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:6 }}>
                  <div style={{ fontSize:11, color:T.muted, fontWeight:600 }}>Is this number right?</div>
                  <div style={{ display:'flex', gap:4 }}>
                    {[['w4','4 wk'],['w8','8 wk'],['w12','12 wk']].map(([k, l]) => (
                      <button key={k} onClick={() => setCalWin(k)} disabled={!calibration[k]}
                        style={{ padding:'3px 9px', borderRadius:99, fontSize:10.5, fontWeight:600, cursor: calibration[k] ? 'pointer' : 'default',
                          border:'none', background: calWin === k ? T.accent : T.surface,
                          color: !calibration[k] ? T.faint : calWin === k ? T.accentInk : T.muted }}>{l}</button>
                    ))}
                  </div>
                </div>
                {!cal ? (
                  <div style={{ fontSize:12, color:T.muted }}>Not enough logged days and weigh-ins in this window yet.</div>
                ) : inWindow.length ? (
                  <div style={{ fontSize:12, color:T.muted, lineHeight:1.5 }}>
                    Can't check this window: <b style={{ color:T.gold }}>"{inWindow[0].label}"</b> ({fmt(inWindow[0].date)}) is inside it, and water shifts make the scale misread fat change. Try a window that starts after it, or wait.
                  </div>
                ) : (
                  <div style={{ fontSize:12, color:T.ink, lineHeight:1.5, paddingLeft:8, borderLeft:`3px solid ${verdict.color}` }}>{verdict.text}</div>
                )}
              </div>
            );
          })()}
        </div>
      </Fold>

      <Fold title="Weight chart markers" sub={markers.length ? `${markers.length} marker${markers.length === 1 ? '' : 's'} · ${markers[markers.length - 1].label}` : 'None'} id="markers">
        <div style={{ fontSize:12, color:T.muted, marginBottom:10 }}>
          Flag events that shift the scale without changing fat: starting creatine, a new training block, travel.
        </div>
        {markers.length > 0 && (
          <div style={{ marginBottom:10 }}>
            {markers.map((m, i) => (
              <div key={`${m.date}:${m.label}`} style={{ display:'flex', alignItems:'center', gap:8, padding:'7px 0',
                borderBottom: i < markers.length - 1 ? `1px solid ${T.border}` : 'none' }}>
                <div style={{ ...NF, fontSize:12, color:T.muted, width:92, flexShrink:0 }}>{fmtMarkerDate(m.date)}</div>
                <div style={{ flex:1, fontSize:13, color:T.ink }}>{m.label}</div>
                <button onClick={() => removeMarker(i)} aria-label={`Remove marker ${m.label}`}
                  style={{ border:'none', background:'transparent', color:T.faint, cursor:'pointer', padding:4, display:'flex' }}>
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div style={{ display:'flex', gap:8, alignItems:'center' }}>
          <input type="date" value={markerDate} onChange={e => setMarkerDate(e.target.value)}
            style={{ ...inp, width:150, flexShrink:0 }} />
          <input value={markerLabel} onChange={e => setMarkerLabel(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && submitMarker()}
            placeholder="Label" style={{ ...inp, flex:1, minWidth:0 }} />
          <button onClick={submitMarker} disabled={!markerLabel.trim()}
            style={{ flexShrink:0, padding:'12px 14px', borderRadius:12, border:'none',
              background: markerLabel.trim() ? T.accent : T.surface2, color: markerLabel.trim() ? T.accentInk : T.faint, fontSize:14, fontWeight:600,
              cursor: markerLabel.trim() ? 'pointer' : 'default', display:'flex', alignItems:'center' }}>
            <Plus size={16} />
          </button>
        </div>
      </Fold>

      <Fold title="Backup" sub='Export or restore your data' id="backup">
        <p style={{ fontSize:12, color:T.muted, marginBottom:12, lineHeight:1.5 }}>
          <b style={{ color:T.ink }}>Quick backup</b> saves text data only — photos stay in Supabase and re-sync on next login.{' '}
          <b style={{ color:T.ink }}>Archive</b> packages everything into a ZIP for full offline restoration.
        </p>
        <div style={{ display:'flex', gap:8, marginBottom:8 }}>
          <button onClick={handleQuickBackup}
            style={{ flex:1, padding:'12px', borderRadius:99, border:'none',
              background:T.surface2, cursor:'pointer', display:'flex', alignItems:'center',
              justifyContent:'center', gap:7, fontSize:13, fontWeight:600, color:T.ink }}>
            <Download size={15} /> Quick Backup
          </button>
          <button onClick={handleArchiveBackup} disabled={importStatus === 'archive'}
            style={{ flex:1, padding:'12px', borderRadius:99, border:'none',
              background:T.surface2, cursor: importStatus === 'archive' ? 'default' : 'pointer',
              display:'flex', alignItems:'center', justifyContent:'center', gap:7,
              fontSize:13, fontWeight:600, color: importStatus === 'archive' ? T.faint : T.ink }}>
            <Download size={15} color={importStatus === 'archive' ? T.faint : T.accentSoft} />
            {importStatus === 'archive' ? 'Preparing…' : 'Archive ZIP'}
          </button>
        </div>
        <button onClick={() => fileRef.current?.click()}
          style={{ width:'100%', padding:'12px', borderRadius:99, border:'none',
            background:T.accent, cursor:'pointer', display:'flex', alignItems:'center',
            justifyContent:'center', gap:7, fontSize:13, fontWeight:700, color:T.accentInk }}>
          <Upload size={15} /> Restore backup
        </button>
        <input ref={fileRef} type="file" accept=".json,.zip" style={{ display:'none' }} onChange={handleUpload} />
        {importStatus === 'ok' && (
          <div style={{ display:'flex', alignItems:'center', gap:6, marginTop:10, fontSize:12, color:T.ok }}>
            <CheckCircle size={14} /> Data restored successfully
          </div>
        )}
        {importStatus === 'err' && (
          <div style={{ display:'flex', alignItems:'center', gap:6, marginTop:10, fontSize:12, color:T.over }}>
            <AlertCircle size={14} /> Invalid file — make sure it's a Nutrition Tracer backup
          </div>
        )}
      </Fold>

      {userEmail && (
        <Fold title="Account" sub="Signed in" id="account">
          <div style={{ fontSize:13, color:T.muted, marginBottom:14 }}>
            Signed in as <b style={{ color:T.ink }}>{userEmail}</b>
          </div>
          <button onClick={onSignOut}
            style={{ width:'100%', padding:'12px', borderRadius:99, border:'none',
              background:T.surface2, cursor:'pointer', display:'flex', alignItems:'center',
              justifyContent:'center', gap:7, fontSize:13, fontWeight:600, color:T.over }}>
            <LogOut size={15} /> Sign out
          </button>
        </Fold>
      )}
    </div>
  );
}
