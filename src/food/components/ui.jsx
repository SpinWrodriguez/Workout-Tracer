import { useState, useEffect, useRef } from 'react';
import { X, ChevronDown } from 'lucide-react';
import { T, NF, TITLE } from '../constants.js';

export function PhotoBanner({ photo, onRemove }) {
  return (
    <div style={{ position:'relative', borderTopLeftRadius:14, borderTopRightRadius:14, overflow:'hidden' }}>
      <img src={photo} alt="meal"
        style={{ width:'100%', height:140, objectFit:'cover', display:'block' }} />
      <button onClick={onRemove}
        style={{ position:'absolute', top:6, right:6, background:'rgba(0,0,0,0.5)',
          border:'none', borderRadius:'50%', width:26, height:26, cursor:'pointer',
          display:'flex', alignItems:'center', justifyContent:'center' }}>
        <X size={13} color="#fff" />
      </button>
    </div>
  );
}

/* Workout's screen head: a big uppercase Archivo title, an optional dim line
   under it, and anything on the right (week arrows, a button). */
export function ScreenTitle({ title, sub, right }) {
  return (
    <div style={{ display:'flex', alignItems:'flex-end', justifyContent:'space-between', gap:12,
      padding:'calc(env(safe-area-inset-top, 0px) + 18px) 0 12px' }}>
      <div style={{ minWidth:0 }}>
        <h1 style={{ ...TITLE, margin:0, color:T.ink }}>{title}</h1>
        {sub && <div style={{ fontSize:13, color:T.muted, fontWeight:500, marginTop:4 }}>{sub}</div>}
      </div>
      {right && <div style={{ display:'flex', gap:6, flexShrink:0 }}>{right}</div>}
    </div>
  );
}

/* A round chip button, Workout's icon button. */
export function RoundBtn({ onClick, label, children }) {
  return (
    <button onClick={onClick} aria-label={label} title={label}
      style={{ width:34, height:34, borderRadius:99, border:'none', background:T.surface2, color:T.ink,
        display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}>
      {children}
    </button>
  );
}

/* Progress ring, as on Workout's dashboard. `value` against `goal`; past the
   goal the arc is full and turns `overColor`. The centre shows what is LEFT,
   which is the number a mid-day decision needs. */
export function Ring({ value, goal, unit, color, overColor = T.over, size = 96, stroke = 9, caption }) {
  const r = 50 - stroke / 2 - 1;
  const circ = 2 * Math.PI * r;
  const frac = goal ? Math.min(1, value / goal) : 0;
  const over = goal ? value > goal : false;
  const left = goal ? Math.round(goal - value) : null;
  const big = size >= 90;
  return (
    <div style={{ position:'relative', width:size, height:size, flexShrink:0 }}>
      <svg viewBox="0 0 100 100" width={size} height={size} style={{ transform:'rotate(-90deg)' }} aria-hidden="true">
        <circle cx="50" cy="50" r={r} fill="none" stroke={T.surface2} strokeWidth={stroke} />
        <circle cx="50" cy="50" r={r} fill="none" stroke={over ? overColor : color} strokeWidth={stroke}
          strokeLinecap="round" strokeDasharray={`${frac * circ} ${circ}`} style={{ transition:'stroke-dasharray .35s ease' }} />
      </svg>
      <div style={{ position:'absolute', inset:0, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', lineHeight:1.05 }}>
        <span style={{ ...NF, fontWeight:800, fontSize: big ? 22 : 16, color: over ? overColor : T.ink }}>
          {left == null ? value : over ? `+${Math.abs(left).toLocaleString()}` : left.toLocaleString()}{!big && unit === 'g' ? 'g' : ''}
        </span>
        <span style={{ fontSize: big ? 10.5 : 9.5, color:T.muted, fontWeight:600 }}>
          {caption ?? (over ? `${unit} over` : `${unit} left`)}
        </span>
      </div>
    </div>
  );
}

/* Workout's fold-away card: a title and a one-line summary until opened. */
export function Fold({ title, sub, children, defaultOpen = false, id }) {
  const [open, setOpen] = useState(() => {
    try { const v = id && localStorage.getItem(`nt-fold-${id}`); return v == null || v === false ? defaultOpen : v === '1'; }
    catch { return defaultOpen; }
  });
  const toggle = () => setOpen(v => {
    try { if (id) localStorage.setItem(`nt-fold-${id}`, v ? '0' : '1'); } catch {}
    return !v;
  });
  return (
    <div style={{ background:T.surface, borderRadius:16, marginBottom:10, overflow:'hidden' }}>
      <button onClick={toggle} aria-expanded={open}
        style={{ width:'100%', display:'flex', alignItems:'center', justifyContent:'space-between', gap:10,
          padding:'14px 16px', background:'none', border:'none', cursor:'pointer', textAlign:'left', color:T.ink }}>
        <div style={{ minWidth:0 }}>
          <div style={{ fontSize:15, fontWeight:700 }}>{title}</div>
          {sub && !open && <div style={{ fontSize:12.5, color:T.muted, marginTop:2 }}>{sub}</div>}
        </div>
        <ChevronDown size={17} color={T.muted} style={{ flexShrink:0, transform: open ? 'rotate(180deg)' : 'none', transition:'transform .15s' }} />
      </button>
      {open && <div style={{ padding:'0 16px 16px' }}>{children}</div>}
    </div>
  );
}

/* Segmented pills (Week / Month / All), Workout's filter control. */
export function Segmented({ options, value, onChange, small = false }) {
  return (
    <div style={{ display:'inline-flex', background:T.surface2, borderRadius:99, padding:3, gap:2 }}>
      {options.map(([key, label, disabled]) => (
        <button key={key} onClick={() => !disabled && onChange(key)} disabled={disabled} aria-pressed={value === key}
          style={{ border:'none', borderRadius:99, cursor: disabled ? 'default' : 'pointer',
            padding: small ? '4px 10px' : '6px 14px', fontSize: small ? 11 : 12.5, fontWeight:600,
            background: value === key ? T.accent : 'transparent',
            color: value === key ? T.accentInk : disabled ? T.faint : T.muted }}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function MacroGauge({ icon, label, value, goal, unit, color }) {
  const pct = Math.min(100, goal ? (value / goal) * 100 : 0);
  return (
    <div>
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:7 }}>
        <span style={{ display:'flex', alignItems:'center', gap:5, fontSize:13, color:T.muted }}>
          {icon} {label}
        </span>
        <span style={{ ...NF, fontSize:20, fontWeight:700 }}>
          <span style={{ color }}>{value}</span>
          <span style={{ color:T.faint, fontSize:13 }}> / {goal} {unit}</span>
        </span>
      </div>
      <div style={{ height:8, background:T.surface2, borderRadius:20, overflow:'hidden' }}>
        <div style={{ width:`${pct}%`, height:'100%', background:color, borderRadius:20, transition:'width .35s ease' }} />
      </div>
    </div>
  );
}

export function StatCard({ label, value, unit, color, description }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const t = setTimeout(() => document.addEventListener('click', handler), 0);
    return () => { clearTimeout(t); document.removeEventListener('click', handler); };
  }, [open]);

  return (
    <div ref={ref} onClick={() => description && setOpen(v => !v)}
      style={{ background:T.surface2, borderRadius:12, padding:'10px 8px', textAlign:'center',
        cursor:description ? 'pointer' : 'default',
        userSelect:'none', WebkitUserSelect:'none' }}>
      <div style={{ fontSize:10, color:T.muted, textTransform:'uppercase', letterSpacing:0.8, fontWeight:700, marginBottom:4 }}>{label}</div>
      <div style={{ ...NF, fontSize:22, fontWeight:800, color:color||T.ink, lineHeight:1.1 }}>{value}</div>
      <div style={{ fontSize:11, color:T.muted }}>{unit}</div>
      {open && description && (
        <div style={{ fontSize:11, color:T.muted, marginTop:6, lineHeight:1.4 }}>
          {description}
        </div>
      )}
    </div>
  );
}

export function NavBtn({ active, onClick, icon, label }) {
  return (
    <button onClick={onClick} aria-current={active ? 'page' : undefined}
      style={{ flex:1, padding:'10px 0 8px', border:'none', background:'transparent', cursor:'pointer',
        color:active ? T.ink : T.muted, display:'flex', flexDirection:'column', alignItems:'center', gap:3 }}>
      {icon}
      <span style={{ fontSize:11, fontWeight: active ? 700 : 500 }}>{label}</span>
    </button>
  );
}
