import { useState, useRef, useEffect } from 'react';
import { Sparkles, X, Send, Trash2 } from 'lucide-react';
import { T, sf } from '../constants.js';
import { aiDayChat } from '../api.js';
import { trainingDigest } from '../../lib/crossCoach';

// Opened from the black centre button in the nav (App.jsx), as Workout's coach is.
export function AiChat({ dayContext, open, onClose, onAiSummary, onAiPlan }) {
  const [messages, setMessages] = useState([]);
  const [input,    setInput]    = useState('');
  const [loading,  setLoading]  = useState(false);
  const bottomRef = useRef(null);
  const inputRef  = useRef(null);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 100);
  }, [open]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const STARTERS = [
    'What should I have for dinner?',
    'How is my week going?',
    'Am I getting enough protein today?',
    'Can I have a treat tonight?',
  ];

  const send = async (preset) => {
    const text = (typeof preset === 'string' ? preset : input).trim();
    if (!text || loading) return;
    const next = [...messages, { role: 'user', text }];
    setMessages(next);
    setInput('');
    setLoading(true);
    try {
      // What they trained, read fresh each question (a session can finish mid-chat)
      const training = await trainingDigest().catch(() => null);
      const reply = await aiDayChat(next, { ...dayContext, training });
      setMessages(m => [...m, { role: 'assistant', text: reply }]);
    } catch {
      setMessages(m => [...m, { role: 'assistant', text: "Couldn't reach AI — check your connection and try again." }]);
    }
    setLoading(false);
  };

  const close = () => onClose?.();

  /*
   * The two AI tools that used to sit on Progress, as one-tap actions here: the
   * week's summary arrives as a coach message, and the day plan fills the open
   * day's empty meals from Saved (they show as Planned until marked eaten).
   */
  const runAction = async (label, run) => {
    if (loading) return;
    setMessages(m => [...m, { role: 'user', text: label }]);
    setLoading(true);
    let text;
    try { text = await run(); }
    catch (e) { text = e?.message || "Couldn't reach AI — check your connection and try again."; }
    setMessages(m => [...m, { role: 'assistant', text }]);
    setLoading(false);
  };
  const summariseWeek = () => runAction('Summarise my week', async () => {
    const r = await onAiSummary();
    return [
      r.summary,
      r.wins?.length ? `Wins:\n${r.wins.map(w => `• ${w}`).join('\n')}` : null,
      r.improvements?.length ? `To improve:\n${r.improvements.map(w => `• ${w}`).join('\n')}` : null,
      r.tip ? `Tip: ${r.tip}` : null,
    ].filter(Boolean).join('\n\n');
  });
  const planDay = () => runAction(`Plan ${dayContext.dayName}'s empty meals`, async () => {
    await onAiPlan();
    return `Done. ${dayContext.dayName}'s empty meals are filled from your saved meals and show as Planned on Today. Tap Mark eaten on each one you actually have, or remove it.`;
  });
  const actionChip = { padding:'7px 12px', borderRadius:99, border:'none', background:T.surface2, color:T.ink,
    fontSize:12.5, fontWeight:700, cursor:'pointer', whiteSpace:'nowrap', ...sf };

  return (
    <>
      {/* Backdrop */}
      {open && <div onClick={close}
        style={{ position:'fixed', inset:0, background:T.scrim, zIndex:100 }} />}

      {/* Sheet */}
      {open && (
        <div style={{ position:'fixed', bottom:0, left:0, right:0, zIndex:101,
          background:T.surface, borderRadius:'22px 22px 0 0',
          maxHeight:'72vh', display:'flex', flexDirection:'column',
           }}>

          {/* handle + header */}
          <div style={{ padding:'10px 16px 0', flexShrink:0 }}>
            <div style={{ width:36, height:4, background:T.border, borderRadius:2, margin:'0 auto 10px' }} />
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:10,
              paddingBottom:10, borderBottom:`1px solid ${T.border}` }}>
              <div style={{ display:'flex', alignItems:'center', gap:7 }}>
                <Sparkles size={15} color={T.ink} />
                <span style={{ fontSize:14, fontWeight:700, color:T.ink }}>Coach</span>
                <span style={{ fontSize:11, color:T.faint }}>— {dayContext.dayName}</span>
              </div>
              <div style={{ display:'flex', alignItems:'center', gap:4 }}>
                {messages.length > 0 && (
                  <button onClick={() => setMessages([])} title="Clear history"
                    style={{ background:'none', border:'none', cursor:'pointer', padding:4,
                      display:'flex', alignItems:'center' }}>
                    <Trash2 size={15} color={T.faint} />
                  </button>
                )}
                <button onClick={close}
                  style={{ background:'none', border:'none', cursor:'pointer', padding:4,
                    display:'flex', alignItems:'center' }}>
                  <X size={17} color={T.muted} />
                </button>
              </div>
            </div>
          </div>

          {(onAiSummary || onAiPlan) && (
            <div style={{ display:'flex', gap:6, padding:'0 16px 8px', overflowX:'auto', scrollbarWidth:'none', flexShrink:0 }}>
              {onAiSummary && <button onClick={summariseWeek} disabled={loading} style={actionChip}>Summarise my week</button>}
              {onAiPlan && <button onClick={planDay} disabled={loading} style={actionChip}>Plan {dayContext.dayName}'s empty meals</button>}
            </div>
          )}

          {/* messages */}
          <div style={{ flex:1, overflowY:'auto', padding:'4px 16px 8px' }}>
            {messages.length === 0 && (
              <div style={{ padding:'14px 0 6px' }}>
                <p style={{ textAlign:'center', color:T.faint, fontSize:13, lineHeight:1.5, marginBottom:12 }}>
                  Your coach sees today's meals, this week's averages, your weight trend and your saved meals. It won't sugar-coat.
                </p>
                <div style={{ display:'flex', flexWrap:'wrap', gap:6, justifyContent:'center' }}>
                  {STARTERS.map(q => (
                    <button key={q} onClick={() => send(q)}
                      style={{ padding:'7px 12px', borderRadius:20, border:`1px solid ${T.border}`, background:T.bg,
                        color:T.ink, fontSize:12, fontWeight:600, cursor:'pointer', ...sf }}>
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} style={{ marginBottom:10,
                display:'flex', justifyContent: m.role === 'user' ? 'flex-end' : 'flex-start' }}>
                <div style={{ maxWidth:'82%', padding:'9px 13px', fontSize:14, lineHeight:1.5, whiteSpace:'pre-wrap',
                  borderRadius: m.role === 'user' ? '16px 16px 3px 16px' : '16px 16px 16px 3px',
                  background: m.role === 'user' ? T.accent : T.surface2,
                  color: m.role === 'user' ? T.accentInk : T.ink, ...sf }}>
                  {m.text}
                </div>
              </div>
            ))}
            {loading && (
              <div style={{ display:'flex', alignItems:'center', gap:5, marginBottom:10 }}>
                <div style={{ padding:'9px 14px', background:T.bg, borderRadius:'16px 16px 16px 3px',
                  fontSize:13, color:T.faint, ...sf }}>
                  Thinking…
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* input row */}
          <div style={{ padding:'10px 16px',
            paddingBottom:'calc(10px + env(safe-area-inset-bottom))',
            borderTop:`1px solid ${T.border}`, flexShrink:0, display:'flex', gap:8, alignItems:'flex-end' }}>
            <textarea ref={inputRef}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
              placeholder="Ask your coach…"
              rows={1}
              style={{ flex:1, padding:'9px 13px', borderRadius:13, border:`1.5px solid ${T.border}`,
                color:T.ink, background:T.surface2, resize:'none', outline:'none',
                ...sf, fontSize:16, lineHeight:1.4,
                maxHeight:90, overflowY:'auto' }} />
            <button onClick={() => send()} disabled={!input.trim() || loading}
              style={{ width:38, height:38, borderRadius:11, border:'none', flexShrink:0,
                background: input.trim() && !loading ? T.accent : T.border,
                cursor: input.trim() && !loading ? 'pointer' : 'default',
                display:'flex', alignItems:'center', justifyContent:'center',
                transition:'background 0.15s' }}>
              <Send size={15} color={input.trim() && !loading ? T.accentInk : T.muted} />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
