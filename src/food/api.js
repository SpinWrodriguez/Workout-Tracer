import { askModel } from '../lib/askModel';

const OPENAI_KEY = import.meta.env.VITE_OPENAI_KEY;

/* The food estimate's reply, as Claude must return it. */
const FOOD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'name', 'named_by_user', 'items', 'photo_index', 'basis', 'confidence'],
  properties: {
    reply: { type: 'string' },
    name: { type: 'string' },
    named_by_user: { type: 'array', items: { type: 'string' } },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['food', 'amount', 'k', 'p', 'c', 'f', 'covers'],
        properties: {
          food: { type: 'string' },
          amount: { type: 'string' },
          k: { type: 'integer' },
          p: { type: 'integer' },
          c: { type: 'integer' },
          f: { type: 'integer' },
          covers: { type: 'string' },
        },
      },
    },
    photo_index: { type: 'integer' },
    basis: { type: 'string', enum: ['cooked', 'raw', 'labelled', 'mixed'] },
    confidence: { type: 'string', enum: ['weighed', 'labelled', 'estimated'] },
  },
};

/* The analyze sheet keeps its chat in the OpenAI shape (image_url data URLs,
   the assistant's JSON as text); Claude wants image blocks. */
function imageBlock(url) {
  const m = /^data:(image\/[a-z+.-]+);base64,(.*)$/i.exec(url || '');
  return m
    ? { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } }
    : { type: 'image', source: { type: 'url', url } };
}
export function toClaudeMessages(messages) {
  return messages.map(m => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: typeof m.content === 'string'
      ? m.content
      : m.content.map(part => part.type === 'image_url' ? imageBlock(part.image_url?.url) : { type: 'text', text: part.text ?? '' }),
  }));
}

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
3. SAVED INGREDIENT LIBRARY — The user's personal ground-truth values learned from their past meals (listed at the end of this prompt, if any). If a component of THIS meal matches a library entry, use the library values, scaled to the portion actually eaten. Match by meaning, not exact wording ("Bega cheese" can be their "Bega High Protein Cheese"; "a slice of cheese" can be a cheese they keep): when an entry plausibly fits, use it and say so in one line. A fresh label or user-stated value (1–2) overrides the library.
4. BEST ESTIMATE — Only if none of the above are available, use your best knowledge of typical nutrition values for that specific food, brand, or restaurant item.

ACCURACY RULES (apply to every estimate):
- WEIGHT BASIS: the user weighs dry goods RAW (pasta, rice, harina PAN, oats, flour) and everything else COOKED or as labelled. Assume that unless they say otherwise, use the matching raw/cooked nutrition values, and say which basis you used. Meat is the exception that depends: when a meat weight does not say raw or cooked, use cooked and give the raw-weight total in the Biggest swing line.
- NAME THE CUT/TYPE and use its values, do not blend them. Per 100 g cooked: skinless chicken breast ~165 kcal, 31 g P, 3.6 g F; chicken thigh with skin ~230 kcal, 25 g P, 15 g F; lean white fish (snapper, barramundi, basa, cod, flathead) ~125 kcal, 25 g P, 2 g F; only oily fish (salmon, mackerel, sardines) is ~200 kcal. Lean beef/pork ~200 kcal, 27 g P, 10 g F.
- COOKING FAT: add oil or butter only when the food is pan-fried, scrambled with butter, or visibly oily, and state the assumption (e.g. "+1 tsp oil, 40 kcal"). Do not add it to grilled, roasted, boiled or labelled foods.
- RECONCILE before answering: each component's kcal and the total must be within 10% of 4×P + 4×C + 9×F (alcoholic drinks excepted); crumbed or battered food carries the coating's carbs. If it is not, find the component that is wrong and fix it, do not just adjust the total.
- READ THE NOTE CAREFULLY: users type fast. Work out which food each number belongs to, and read misspellings as the nearest likely food ("cos cos 80gr" is 80 g couscous, "meet pie" a meat pie); when two readings are possible, say which you chose.
- NATURAL READING: a partial amount ("ate 75%") applies to the item it follows unless they say the whole meal; a saved meal or ingredient whose name fits the note ("tomato sauce and black beans" and a saved chili) is offered in one line as a possible match.
- REAL PORTIONS: size restaurant, takeaway and bakery items at their real commercial size, not a supermarket or textbook serve. Count food that is partly hidden (noodles under broth, rice under a curry) at a full serve unless the photo shows otherwise. Count every component the user names, and the obvious ones they don't (a burger has a bun). When unsure between two sizes, choose the more likely one, not the smaller. Australian reference sizes: a bakery meat pie ~200–250 g (~500–650 kcal); an individual bakery quiche ~180–220 g; a restaurant wonton ~25–30 g with a meat filling (~45 kcal); a full serve of noodles in soup ~200 g cooked.
- BIGGEST SWING: end the reply with the one assumption that moves the total most and roughly by how much. When the wording can be read two ways ("ate 75%" of one item or all; meat weighed raw or cooked), use the likelier reading for the numbers and give the other total in one line.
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
- Return the CURRENT items UNCHANGED — do not modify them.
- Reply can be 2-4 sentences.

The "reply" field must show your full working so the user can verify it. Structure it like this:
- What you identified in each photo ("I can see roast chicken, rice, and broccoli" or "Nutrition label shows 420 kcal per 100g serving")
- Your portion estimate and how you arrived at it ("The chicken looks like ~200g based on the plate size")
- The per-item breakdown ("Chicken 200g → 330 kcal, 38g P | Rice 150g → 195 kcal, 4g P, 45g C | Broccoli 80g → 28 kcal, 3g P")
- The total calculation ("Total: 553 kcal, 45g P, 45g C, 17g F")
- Last, always: "Biggest swing: …" — the assumption that moves the total most and by roughly how much, with the other total when the note can be read two ways. Never question something the user stated (they said noodle soup: the noodles are there).
Keep it concise but complete — 3-7 sentences max.

"items" is the meal one food per entry — "food", "amount" (e.g. "200 g cooked", "2 pieces", "1 bakery pie ~220 g"), and that amount's kcal, p, c, f. The app adds the items up for the total, so every food counts only if it is an item, and each item's numbers must be right for its amount.
"named_by_user" lists every food (not amounts or instructions) the user has named in this conversation, in their words ("2 chicken and prawn dumplings", "noodles"). Each item says in "covers" which of those it accounts for ("" when it is something you added, like broth). Every named food must be covered by at least one item; the app checks.

"name" is what the meal is called in their log, up to about 40 characters: the main dish first, then extras with "+", with counts, brand or restaurant, and partial portions — "Wonton noodle soup + 2 prawn dumplings", "Red Rooster ¼ chicken + ¾ Flava wrap", "Salmon 180 g + fried rice 200 g", "Bakery quiche Lorraine + meat pie". Sentence case, no filler words like "meal" or "plate".

Also classify the estimate:
- "basis": which weight basis the numbers rest on — "cooked", "raw" (dry goods weighed uncooked), "labelled" (all from packaging), or "mixed".
- "confidence" says how the AMOUNTS were known, not where the nutrition values came from: "weighed" when every component has user-stated grams (typical per-100 g values are fine); "labelled" when amounts are counted label servings; "estimated" when ANY component's amount was assumed — a bun nobody weighed, "a bit of butter", a restaurant portion, a photo judged by eye.

ALWAYS respond with valid JSON only — no other text:
{"reply":"full working as described above","name":"meal name, ~40 chars","named_by_user":["…"],"items":[{"food":"…","amount":"…","k":<int>,"p":<int>,"c":<int>,"f":<int>,"covers":"named food or empty"}],"photo_index":<int>,"basis":"cooked"|"raw"|"labelled"|"mixed","confidence":"weighed"|"labelled"|"estimated"}`;

  const libBlock = learned.length
    ? '\n\nSAVED INGREDIENT LIBRARY (personal ground truth — see priority 3):\n' +
      learned.map(i => `- ${i.n} — per ${i.per || 'serving'}: ${i.k} kcal, ${i.p}g P, ${i.c}g C, ${i.f}g F`).join('\n')
    : '';

  /* Claude through the app's relay since 2026-12-05 (the OpenAI account ran
     out of credit; only the photo wand still uses OpenAI). The reply is held to
     the shape below by structured output rather than by asking nicely. */
  const ask = async (msgs) => {
    const res = await askModel({ system: system + libBlock, messages: toClaudeMessages(msgs), schema: FOOD_SCHEMA, effort: 'low', maxTokens: 8000 });
    if (!res.text) throw new Error(res.error || 'No reply');
    return JSON.parse(res.text);
  };
  let result = await ask(messages);
  /* Every food the user named must be an item (2026-12-05: "with extra 2
     chicken and prawn dumplings" came back without the dumplings). One
     retry names what is missing; the answer then stands either way. */
  const missing = missingNamed(result);
  if (missing.length) {
    result = await ask([
      ...messages,
      { role: 'assistant', content: JSON.stringify(result) },
      { role: 'user', content: `Check ${missing.map(m => `"${m}"`).join(', ')}: if it is already an item, keep it as it is and set its covers; otherwise add it as its own item. Keep the rest, and update the reply and name.` },
    ]);
  }
  return withTotals(result);
}

/* Words that say how much or how, not what: "ate 75%", "extra 2". */
const NOT_FOOD = new Set(['a', 'an', 'the', 'and', 'with', 'of', 'extra', 'ate', 'had', 'some', 'bit', 'half', 'piece', 'pieces', 'slice', 'slices', 'serve', 'gr', 'g', 'grams', 'ml', 'no', 'only', 'plus', 'small', 'large', 'big']);
const foodWords = (s) => String(s || '').toLowerCase().replace(/[^a-z\u00c0-\u024f ]+/g, ' ').split(/\s+/)
  .filter(w => w.length > 1 && !NOT_FOOD.has(w)).map(w => w.replace(/(es|s)$/, ''));
/**
 * Foods the user named that no item accounts for. Matched on the words of
 * each item's food and covers, not the exact covers label: the model filled
 * the dumplings in as their own item but left covers empty (eval, 2026-12-05).
 * A "named food" with no food words in it (an amount, "ate 75%") is skipped.
 */
export function missingNamed(result) {
  const itemWords = (result.items || []).map(i => new Set([...foodWords(i.food), ...foodWords(i.covers)]));
  return (result.named_by_user || []).filter(n => {
    const words = foodWords(n);
    if (!words.length) return false;
    return !itemWords.some(set => words.filter(w => set.has(w)).length >= Math.ceil(words.length * 0.6));
  });
}
/** The totals are the items added up, by the app: the model never does the sum. */
export function withTotals(result) {
  const items = result.items || [];
  const sum = (key) => Math.round(items.reduce((s, i) => s + (Number(i[key]) || 0), 0));
  return { ...result, k: sum('k'), p: sum('p'), c: sum('c'), f: sum('f') };
}
