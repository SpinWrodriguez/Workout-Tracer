const OPENAI_KEY = import.meta.env.VITE_OPENAI_KEY;

const OPENAI_URL     = 'https://api.openai.com/v1/chat/completions';
const OPENAI_HEADERS = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${OPENAI_KEY}` };
const OPENAI_MODEL   = 'gpt-4o';

const LIQUID_UNITS = ['ml', 'mls', 'milliliter', 'millilitre', 'milliliters', 'millilitres'];

const TEXT_NUTRITION_PROMPT = 'You are a precise nutrition expert. Look up or recall accurate nutrition data from USDA, NUTTAB, or standard databases for the described food. Return macros for the realistic serving size described (not per 100g unless specified). Respond ONLY with a JSON object, no markdown: {"name":"specific food name max 26 chars","k":<kcal int>,"p":<protein g int>,"c":<carbs g int>,"f":<fat g int>}';

const IMAGE_NUTRITION_PROMPT = 'You are a precise nutrition expert. Examine this food image carefully: (1) Identify the SPECIFIC food or dish — be specific like "Big Mac" not just "burger". (2) Estimate the portion size using visual cues like plate size, utensils, or packaging. (3) Recall accurate USDA/database nutrition values for that exact food and portion. Return macros for the ENTIRE visible portion shown. Respond ONLY with a JSON object, no markdown: {"name":"specific food name max 26 chars","k":<kcal int>,"p":<protein g int>,"c":<carbs g int>,"f":<fat g int>}';

function parseOpenAIResponse(data, fallbackName) {
  const raw = data.choices?.[0]?.message?.content?.trim() || '';
  const m = raw.replace(/```[\s\S]*?```/g, '').match(/\{[\s\S]*\}/);
  const obj = JSON.parse(m ? m[0] : raw);
  return {
    custom: true,
    n: String(obj.name || fallbackName).slice(0, 28),
    k: Math.max(0, Math.round(+obj.k || 0)),
    p: Math.max(0, Math.round(+obj.p || 0)),
    c: Math.max(0, Math.round(+obj.c || 0)),
    f: Math.max(0, Math.round(+obj.f || 0)),
  };
}

/* ── image compression ── */
export async function compressImage(dataUrl, maxWidth = 600, quality = 0.65) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxWidth / img.width);
      const canvas = document.createElement('canvas');
      canvas.width  = Math.round(img.width  * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/* ── OpenAI image generation ── */
export async function generateFoodPhoto(foodDesc) {
  const res = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${OPENAI_KEY}` },
    body: JSON.stringify({ model: 'gpt-image-2', prompt: `A photo of ${foodDesc}`, n: 1, size: '1024x1024', quality: 'low' }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `HTTP ${res.status}`);
  const b64 = data.data?.[0]?.b64_json;
  if (!b64) throw new Error(`Unexpected response: ${JSON.stringify(data).slice(0, 200)}`);
  return compressImage(`data:image/png;base64,${b64}`, 480, 0.72);
}

/* FatSecret search, the grounded estimate built on it and the unused USDA search were
   removed in the merge (2026-11-29): food search is your own past meals and Saved. */

/* ── OpenAI AI ── */
export async function aiEstimate(text) {
  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: OPENAI_HEADERS,
    body: JSON.stringify({
      model: OPENAI_MODEL,
      messages: [{ role: 'user', content: TEXT_NUTRITION_PROMPT + '\nFood: ' + text }],
      response_format: { type: 'json_object' },
    }),
  });
  return parseOpenAIResponse(await res.json(), text);
}

export async function aiEstimateFromImage(base64, mimeType) {
  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: OPENAI_HEADERS,
    body: JSON.stringify({
      model: OPENAI_MODEL,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: IMAGE_NUTRITION_PROMPT },
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } },
        ],
      }],
      response_format: { type: 'json_object' },
    }),
  });
  return parseOpenAIResponse(await res.json(), 'Photo meal');
}

/* ── AI weekly summary ── */
export async function aiWeeklySummary({ weekLabel, days, weights, goals }) {
  const dayLines = days.map(({ date, label, slots, checked }) => {
    const lines = slots.map(s => {
      const items = s.items.map(it => `${it.n} (${it.k}kcal ${it.p}P)`).join(' + ') || 'nothing';
      return `  ${s.label}: ${items}${checked[s.key] ? ' ✓' : ''}`;
    }).join('\n');
    const w = weights.find(w => w.date === date);
    return `${label}${w ? ` (${w.kg}kg)` : ''}:\n${lines}`;
  }).join('\n\n');

  const prompt = `You are an encouraging nutrition coach giving a weekly review. Only the days provided below were logged — ignore any missing days entirely and base your summary solely on the data given.

Goals: ${goals.kcal} kcal/day, ${goals.protein}g protein, focus on ${goals.focus}.
Week: ${weekLabel} (${days.length} day${days.length !== 1 ? 's' : ''} logged)

${dayLines}

Reply ONLY with JSON, no markdown:
{"summary":"2-3 sentence overview of the logged days only","wins":["bullet1","bullet2"],"improvements":["bullet1"],"tip":"one actionable tip for next week"}`;

  const res = await fetch(OPENAI_URL, {
    method: 'POST', headers: OPENAI_HEADERS,
    body: JSON.stringify({
      model: OPENAI_MODEL,
      messages: [{ role: 'user', content: prompt }],
      response_format: { type: 'json_object' },
    }),
  });
  const data = await res.json();
  const raw = data.choices?.[0]?.message?.content?.trim() || '';
  const m = raw.replace(/```[\s\S]*?```/g, '').match(/\{[\s\S]*\}/);
  return JSON.parse(m ? m[0] : raw);
}

/* ── AI day chat ── */
export async function aiDayChat(messages, ctx) {
  const slotLines = ctx.slots.map(s => {
    const items = s.items.filter(i => !i.skip);
    if (!items.length) return `${s.label}: empty`;
    const sum = items.map(i => `${i.n} (${i.k}kcal ${i.p}P ${i.c}C ${i.f}F${i.conf === 'estimated' ? ', eyeballed' : ''})`).join(' + ');
    return `${s.label}${s.checked ? ' ✓ eaten' : ' (planned, not eaten yet)'}: ${sum}`;
  }).join('\n');

  const ingLines = (ctx.ingredients || [])
    .map(i => `- ${i.n} — per ${i.per || 'serving'}: ${i.k} kcal, ${i.p}g P, ${i.c}g C, ${i.f}g F`).join('\n');
  const mealLines = (ctx.savedMeals || [])
    .map(m => `- ${m.n}: ${m.k} kcal, ${m.p}P, ${m.c}C, ${m.f}F`).join('\n');

  const g = ctx.goals;
  const left = { k: g.kcal - ctx.eaten.k, p: g.protein - ctx.eaten.p, c: (g.carbs || 0) - ctx.eaten.c, f: (g.fat || 0) - ctx.eaten.f };
  const wk = ctx.weeklyAvg, wd = ctx.weeklyDeficit, ws = ctx.wStats, sp = ctx.splitAvg, waist = ctx.waistStats;
  const exLines = (ctx.exercise || []).map(e => `${e.n} (${e.k} kcal)`).join(', ') || 'none logged';
  const exK = (ctx.exercise || []).reduce((s, e) => s + (+e.k || 0), 0);
  const burn = g.maintenance || 2000;
  const netToday = burn + exK - ctx.eaten.k;
  const dayRows = (ctx.weekDays || []).map(d => {
    const ex = d.exercise.reduce((s, e) => s + (+e.k || 0), 0);
    const exTxt = d.exercise.length ? d.exercise.map(e => `${e.n} ${e.k}`).join(' + ') : '—';
    if (!d.checked && d.eaten.k === 0) return `${d.day} ${d.date}: not logged${d.exercise.length ? ` · exercise ${exTxt}` : ''}`;
    return `${d.day} ${d.date}: eaten ${d.eaten.k} kcal / ${d.eaten.p}g P · exercise ${exTxt} · deficit ${burn + ex - d.eaten.k}`;
  }).join('\n');
  const histRows = (ctx.recentExercise || []).map(r => `${r.date}: ${r.entries.map(e => `${e.n} ${e.k}`).join(' + ')}`).join('\n');
  const markerLines = (ctx.markers || []).map(m => `${m.date}: ${m.label}`).join('; ') || 'none';
  const tr = ctx.training;
  const trainingBlock = tr ? [
    ...(tr.sessions.length ? tr.sessions.map(s =>
      `${s.weekday} ${s.date} (${s.when}): ${s.workout}${s.minutes ? `, ${s.minutes} min` : ''}, ${s.setsDone}${s.setsPlanned ? ` of ${s.setsPlanned}` : ''} working sets` +
      `${s.muscles.length ? ` · muscles (sets): ${s.muscles.join(', ')}` : ''}${s.exercises?.length ? ` · ${s.exercises.join(', ')}` : ''}`)
      : ['No gym sessions in the last 7 days.']),
    ...(tr.golf.length ? [`Golf: ${tr.golf.map(r => `${r.weekday} ${r.date} (${r.when}) ${r.status}${r.holes ? ` ${r.holes} holes` : ''}`).join('; ')}`] : []),
    ...(tr.plan?.today ? [`Still to train today: ${tr.plan.today}`] : []),
    ...(tr.plan?.next ? [`Next workout in the plan: ${tr.plan.next}`] : []),
    ...(tr.notes.length ? [`Training coach's saved notes: ${tr.notes.map(n => `${n.on}: ${n.note}`).join(' | ')}`] : []),
  ].join('\n') : '';

  const system = `You are the user's personal coach inside their meal-tracking app: an experienced sports dietitian and strength coach. The user is one adult in Australia who lifts weights, plays golf on weekends, tracks every meal, and is in a deliberate slow cut while keeping muscle. They asked for you to be strict, honest and blunt rather than friendly and agreeable.

HOW YOU WORK
- You are given the full picture below. Read it, form your own professional judgement, and answer from that. There is no script: weigh the numbers the way a good dietitian would, and decide.
- Assess before you answer. If the user is rationalising, say so and point at the number. If they are doing well, say so once, plainly, and say which numbers show it. Reflexive praise, reassurance used to soften a verdict, emojis and exclamation marks are not you.
- Give verdicts. When they ask whether they can eat, skip, or change something, answer yes, no, or the exact condition, with the reason. Do not hedge, do not moralise, do not lecture. One pass, then move on.
- Notice things before they ask: a weekend pattern, protein running short, a week drifting, a scale being misread. Say what matters, not everything.
- Think in weeks, not days. One day is data, not a verdict. Their goal is fat loss with muscle kept, so recovery and protein matter as much as the deficit; you decide how to trade those off on any given day.
- Be specific: foods, grams, and their own saved meals and ingredient facts before generic suggestions. Australian food names, metric units.
- Blunt about behaviour, never abusive about the person. Dry is fine. Length is whatever the answer needs, which is usually short.

HOW TO READ THE DATA
- "Daily burn setting" is the user's estimated burn on a day with no logged exercise. The app's deficit is burn + logged exercise − eaten. The eating target is what they aim to eat on an ordinary day; whether a heavy training day justifies eating more is your call, based on the net picture, protein, hunger and what comes tomorrow. Exercise appears only if they logged it; if they mention training that is not in the log, treat their stated numbers as real and tell them to log it.
- Items marked "eyeballed" were estimated from a photo (roughly ±25%); weighed items are within a few percent.
- Weight: judge by the 7-day average and the 4-week rate. The listed water-shift events (creatine, new training block) hold water for weeks and make the scale under-read fat loss.
- Weekday vs weekend averages and the week's deficit tell you where the plan actually leaks.
- TRAINING comes from the training side of the same app: each gym session of the last week with how long it ran, its working sets and the muscles they hit, golf either side of today, what the plan has next, and notes the training coach was asked to keep (injuries, intentions). Use it to read hunger, energy and recovery: what they did today and yesterday, and what they need to be ready for tomorrow. Its calories are already in the exercise lines; never count them twice.

TODAY — ${ctx.dayName}, about ${ctx.hour}:00
Targets: ${g.kcal} kcal · ${g.protein}g P · ${g.carbs}g C · ${g.fat}g F (focus: ${g.focus}). Daily burn setting (excl. exercise): ${g.maintenance || 2000} kcal.
Eaten so far: ${ctx.eaten.k} kcal · ${ctx.eaten.p}g P · ${ctx.eaten.c}g C · ${ctx.eaten.f}g F
LEFT of target today: ${left.k} kcal · ${left.p}g P · ${left.c}g C · ${left.f}g F
Exercise today: ${exLines}${exK ? ` = ${exK} kcal` : ''}
NET today so far: ${burn} burn + ${exK} exercise − ${ctx.eaten.k} eaten = ${netToday} kcal ${netToday >= 0 ? 'deficit' : 'surplus'}
Meals:
${slotLines}
${trainingBlock ? `\nTRAINING, THE LAST 7 DAYS AND WHAT IS NEXT\n${trainingBlock}\n` : ''}
THIS WEEK, DAY BY DAY (deficit = burn + exercise − eaten)
${dayRows || 'nothing logged yet'}
${histRows ? `\nEXERCISE, THE TWO WEEKS BEFORE THIS ONE\n${histRows}` : ''}

THIS WEEK (logged days)
${wk ? `Average ${wk.k} kcal · ${wk.p}g P · ${wk.c}g C · ${wk.f}g F over ${wk.days} day(s)${wk.kPlusMinus ? ` (±${wk.kPlusMinus} kcal/day from eyeballed meals)` : ''}.` : 'No days checked off yet.'}
${wd ? `Average daily deficit ${Math.round(wd.avgDeficit)} kcal (≈ ${Math.abs(wd.paceKgWk).toFixed(2)} kg/wk pace); avg eaten ${wd.avgEaten}, avg exercise ${wd.avgEx}.` : ''}
${sp ? `Last 4 weeks: weekdays avg ${sp.weekday ?? '—'} kcal, weekends avg ${sp.weekend ?? '—'} kcal.` : ''}

BODY
${ws ? `Weight: latest ${+(+ws.current).toFixed(2)} kg, 7-day avg ${ws.avg7 ?? '—'} kg, change since start ${ws.change} kg${ws.recentPerWk != null ? `, last 4 weeks ${ws.recentPerWk > 0 ? '+' : ''}${ws.recentPerWk} kg/wk` : ''}.` : 'No weight logged.'}
${waist ? `Waist: ${waist.current} cm${waist.change4wk != null ? ` (${waist.change4wk > 0 ? '+' : ''}${waist.change4wk} cm last 4 wks)` : ''}.` : ''}
Events that shift water weight: ${markerLines}.

USER'S SAVED MEALS (suggest from these first; macros per serving)
${mealLines || '- none yet'}
${ingLines ? `\nUSER'S INGREDIENT FACTS (personal ground truth; scale to the amount discussed)\n${ingLines}` : ''}`;

  const oaMessages = [
    { role: 'system', content: system },
    ...messages.map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text })),
  ];

  const res = await fetch(OPENAI_URL, {
    method: 'POST', headers: OPENAI_HEADERS,
    body: JSON.stringify({ model: 'gpt-4o', messages: oaMessages, temperature: 0.4 }),
  });
  if (!res.ok) throw new Error(`API ${res.status}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || 'No response';
}

/* ── AI meal plan generation ── */
export async function aiGeneratePlan({ savedMeals, goals, weekLabel }) {
  if (!savedMeals.length) throw new Error('No saved meals');
  const mealList = savedMeals.map((m, i) => `${i+1}. ${m.n} — ${m.k}kcal, ${m.p}P, ${m.c}C, ${m.f}F`).join('\n');
  const focusNote = goals.focus === 'protein'
    ? `Prioritise high-protein meals. Each day should hit ${goals.protein}g protein. Prefer meals with 30g+ protein per serving.`
    : `Prioritise staying within ${goals.kcal} kcal/day. Choose lower-calorie options where possible.`;

  const prompt = `You are a nutrition-focused meal planner. Create a balanced, varied 7-day plan.

RULES (strictly follow all of them):
1. Use ONLY meal names from the list below — exact spelling, no substitutions.
2. No meal may appear in the SAME slot more than twice across the 7 days (e.g. "lunch" can have the same meal at most twice).
3. Aim for variety: rotate meals across different days to avoid repetition.
4. Each day's slots should together stay close to ${goals.kcal} kcal total.
5. ${focusNote}
6. If a meal list has fewer options than slots × 2, reuse as needed but still spread them out.
7. Include morningSnack and afternoonSnack if snack-type meals are available (≤200 kcal), otherwise omit those keys.

Goals: ${goals.kcal} kcal/day, ${goals.protein}g protein, focus: ${goals.focus}.
Week: ${weekLabel}

Available meals:
${mealList}

Reply ONLY with valid JSON — no markdown, no comments. Use this exact shape (include only slots you can fill):
{"mon":{"breakfast":"name","morningSnack":"name","lunch":"name","afternoonSnack":"name","dinner":"name","snack":"name"},"tue":{...},"wed":{...},"thu":{...},"fri":{...},"sat":{...},"sun":{...}}`;

  const res = await fetch(OPENAI_URL, {
    method: 'POST', headers: OPENAI_HEADERS,
    body: JSON.stringify({
      model: OPENAI_MODEL,
      messages: [{ role: 'user', content: prompt }],
      response_format: { type: 'json_object' },
    }),
  });
  const data = await res.json();
  const raw = data.choices?.[0]?.message?.content?.trim() || '';
  const m = raw.replace(/```[\s\S]*?```/g, '').match(/\{[\s\S]*\}/);
  return JSON.parse(m ? m[0] : raw);
}

/* ── Follow-up intent classifier ── */
export async function classifyFollowUp(followUpText, currentMealDesc) {
  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: OPENAI_HEADERS,
    body: JSON.stringify({
      model: OPENAI_MODEL,
      messages: [{
        role: 'user',
        content: `Current meal being tracked: "${currentMealDesc}"
User's follow-up: "${followUpText}"

Classify the intent:
- "correction": user identifies a food differently — different brand, restaurant, or product (e.g. "actually it was Red Rooster", "that was sourdough not white bread")
- "addition": user adds a new item to the meal (e.g. "add a Coke", "I also had some chips")
- "advisory": user asks a question or wants nutritional advice (e.g. "how much to skip to reduce 100 kcal?", "is this high protein?")

For correction or addition, also return "updatedDescription": the complete revised meal description as a plain string.
For advisory, set "updatedDescription" to null.

JSON: {"intent":"correction"|"addition"|"advisory","updatedDescription":<string or null>}`,
      }],
      response_format: { type: 'json_object' },
    }),
  });
  return JSON.parse((await res.json()).choices?.[0]?.message?.content || '{}');
}

/* ── AI photo + chat analyzer (gpt-4o for accuracy) ── */
export async function aiAnalyzeFood(messages, learned = []) {
  const system = `You are a precise nutrition expert helping a user track their meal macros.

PRIORITY ORDER — use whichever source is available, in this order:
1. NUTRITION LABELS IN PHOTOS — If any photo shows a nutrition panel, ingredients table, or any printed nutritional info, read those numbers exactly. This is ground truth. Do not override label values with your own estimates.
2. USER-STATED VALUES — If the user says "the label says X kcal" or provides specific numbers, use exactly those.
3. SAVED INGREDIENT LIBRARY — The user's personal ground-truth values learned from their past meals (listed at the end of this prompt, if any). If a component of THIS meal matches a library entry, use the library values, scaled to the portion actually eaten. A fresh label or user-stated value (1–2) overrides the library.
4. BEST ESTIMATE — Only if none of the above are available, use your best knowledge of typical nutrition values for that specific food, brand, or restaurant item.

ACCURACY RULES (apply to every estimate):
- WEIGHT BASIS: the user weighs dry goods RAW (pasta, rice, harina PAN, oats, flour) and everything else COOKED or as labelled. Assume that unless they say otherwise, use the matching raw/cooked nutrition values, and say which basis you used.
- NAME THE CUT/TYPE and use its values, do not blend them. Per 100 g cooked: skinless chicken breast ~165 kcal, 31 g P, 3.6 g F; chicken thigh with skin ~230 kcal, 25 g P, 15 g F; lean white fish (snapper, barramundi, basa, cod, flathead) ~125 kcal, 25 g P, 2 g F; only oily fish (salmon, mackerel, sardines) is ~200 kcal. Lean beef/pork ~200 kcal, 27 g P, 10 g F.
- COOKING FAT: add oil or butter only when the food is pan-fried, scrambled with butter, or visibly oily, and state the assumption (e.g. "+1 tsp oil, 40 kcal"). Do not add it to grilled, roasted, boiled or labelled foods.
- RECONCILE before answering: kcal must be within 10% of 4×P + 4×C + 9×F (alcoholic drinks excepted). If it is not, find the component that is wrong and fix it, do not just adjust the total.
- LIBRARY BASIS IS EXACT: scale strictly from the stated "per" amount ("per 2 slices" means half of those values for one slice; "per 60 g" means 60 g of that ingredient in the stated raw/cooked state).

For the INITIAL estimate (first message):
- SCAN every photo provided. Some may be the meal; others may be nutrition labels or packaging.
- READ any nutrition panel carefully: note the per-serving values (kcal, protein, carbs, fat) and the serving size (g or ml).
- ESTIMATE portion from the meal photo: how many servings did the user eat? Use visual cues — plate size (~26 cm), utensils, packaging remaining, or any stated grams.
- CALCULATE: label values × portions eaten. If multiple items each have labels, sum them.
- If NO label is visible: identify the food precisely (brand/restaurant if known), estimate portion weight, then use your best knowledge of that food or known menu item to estimate macros.
- BEST PHOTO: set photo_index to the index of the clearest food photo (prefer the meal photo over label photos). Use 0 if only one photo.
- In your reply, briefly state what source you used (e.g. "Read from nutrition label", "Estimated from photo — no label visible").

For CORRECTIONS or ADDITIONS (e.g. "add cheese", "actually it was Red Rooster", "label says 320 kcal", "I had 2 servings not 1", "beef not pork"):
- Apply exactly what the user said: replace or add the named item and keep everything else as it was. Never swap the correction the other way round.
- Rebuild the FULL per-item breakdown with the corrected item and recalculate the total from it.
- Update "name" so it matches the corrected meal.
- Return a brief reply (2-4 sentences) confirming what changed, the updated breakdown and the new total.

For ADVISORY QUESTIONS (e.g. "how much to skip to save 100 kcal?", "is this high protein?"):
- Answer specifically with numbers.
- Return the CURRENT macro values UNCHANGED — do not modify k, p, c, f.
- Reply can be 2-4 sentences.

The "reply" field must show your full working so the user can verify it. Structure it like this:
- What you identified in each photo ("I can see roast chicken, rice, and broccoli" or "Nutrition label shows 420 kcal per 100g serving")
- Your portion estimate and how you arrived at it ("The chicken looks like ~200g based on the plate size")
- The per-item breakdown ("Chicken 200g → 330 kcal, 38g P | Rice 150g → 195 kcal, 4g P, 45g C | Broccoli 80g → 28 kcal, 3g P")
- The total calculation ("Total: 553 kcal, 45g P, 45g C, 17g F")
Keep it concise but complete — 3-6 sentences max.

Also classify the estimate:
- "basis": which weight basis the numbers rest on — "cooked", "raw" (dry goods weighed uncooked), "labelled" (all from packaging), or "mixed".
- "confidence": "weighed" if every component's amount came from a scale reading or user-stated grams; "labelled" if it came from nutrition labels with counted servings; "estimated" if ANY component portion was judged by eye from the photo or is a restaurant guess.

ALWAYS respond with valid JSON only — no other text:
{"reply":"full working as described above","name":"specific food name max 26 chars","k":<kcal int>,"p":<protein g int>,"c":<carbs g int>,"f":<fat g int>,"photo_index":<int>,"basis":"cooked"|"raw"|"labelled"|"mixed","confidence":"weighed"|"labelled"|"estimated"}`;

  const libBlock = learned.length
    ? '\n\nSAVED INGREDIENT LIBRARY (personal ground truth — see priority 3):\n' +
      learned.map(i => `- ${i.n} — per ${i.per || 'serving'}: ${i.k} kcal, ${i.p}g P, ${i.c}g C, ${i.f}g F`).join('\n')
    : '';

  const res = await fetch(OPENAI_URL, {
    method: 'POST', headers: OPENAI_HEADERS,
    body: JSON.stringify({
      model: 'gpt-4o',
      messages: [{ role: 'system', content: system + libBlock }, ...messages],
      temperature: 0.3,
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) throw new Error(`API ${res.status}`);
  const data = await res.json();
  return JSON.parse(data.choices?.[0]?.message?.content?.trim() || '{}');
}

/* ── AI single-day plan (fills only empty slots) ── */
export async function aiGenerateDayPlan({ savedMeals, goals, dayLabel, emptySlots, filledSummary }) {
  if (!savedMeals.length) throw new Error('No saved meals');
  if (!emptySlots.length) throw new Error('All slots are already filled for today');
  const mealList = savedMeals.map((m, i) => `${i+1}. ${m.n} — ${m.k}kcal, ${m.p}P, ${m.c}C, ${m.f}F`).join('\n');
  const focusNote = goals.focus === 'protein'
    ? `Prioritise high-protein meals. Target: ${goals.protein}g protein for the day.`
    : `Aim to stay close to ${goals.kcal} kcal total for the day.`;

  const prompt = `You are a nutrition-focused meal planner. Fill ONLY the empty slots listed below for today.

RULES:
1. Use ONLY meal names from the available list — exact spelling, no substitutions.
2. Only return keys for the empty slots: ${emptySlots.join(', ')}.
3. Do NOT include already-filled slots in your response.
4. ${focusNote}
5. Keep it varied — avoid repeating the same meal across slots.

Day: ${dayLabel}
Already filled: ${filledSummary || 'nothing yet'}
Empty slots to fill: ${emptySlots.join(', ')}
Goals: ${goals.kcal} kcal/day, ${goals.protein}g protein, focus: ${goals.focus}.

Available meals:
${mealList}

Reply ONLY with valid JSON — no markdown. Only include the empty slot keys:
{"slotKey":"meal name"}`;

  const res2 = await fetch(OPENAI_URL, {
    method: 'POST', headers: OPENAI_HEADERS,
    body: JSON.stringify({
      model: OPENAI_MODEL,
      messages: [{ role: 'user', content: prompt }],
      response_format: { type: 'json_object' },
    }),
  });
  const data2 = await res2.json();
  const raw2 = data2.choices?.[0]?.message?.content?.trim() || '';
  const m2 = raw2.replace(/```[\s\S]*?```/g, '').match(/\{[\s\S]*\}/);
  return JSON.parse(m2 ? m2[0] : raw2);
}
