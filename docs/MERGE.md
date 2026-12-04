# Food: the Nutrition app, merged in (2026-11-29)

The Nutrition Tracer app (repo `Nutrition-Tracer`) now lives inside this app as **Food**.
Plan and mock-ups: https://claude.ai/artifact/Q8dzvFWdNbiNLwc8zoV14D

## Where things are
- `src/food/` — the Nutrition app's code, still JavaScript (`tsconfig.app.json` has `allowJs`).
  `FoodApp.jsx` renders three places by `view`: `'log'` (Food tab: Log | Saved), `'progress'`
  (Progress tab) and `'settings'` (the Food card in Settings).
- `FoodProvider.jsx` — the one food store, at the app root. Everything food reads `useFood()`.
  Never call `useAppData` anywhere else: the food document is saved whole, so two copies overwrite.
- `src/lib/supabaseClient.ts` — the one Supabase client for both halves (two clients race on
  token refresh and sign the user out).
- `food.css` — Food's colour names mapped onto this app's palette, so Food follows the theme picker.
- Nav: Home · Food · (coach) · Train · Progress. Train = Program / History / Levels (`TrainSwitch`);
  routes still use the specific tab names.

## Data (unchanged tables, nothing migrated)
- Food data: Supabase `nutrition_data` (one JSONB document) + localStorage `nt-v2`. Shared with the
  old Nutrition app on the same origin. On `visibilitychange` the document is re-read and taken if it
  changed elsewhere and nothing is pending locally.
- Photos: IndexedDB `nt-media` (base64, keys `slot:{date}:{slot}` / `meal:{id}`) + Storage `photos/`.
  Loaded on demand (visible week, Saved library, past-meal search results). The cloud check pages past
  1,000 files, compares keys only, runs once a day (stamp `food-photo-sync-at`, cleared on sign-out,
  written only when every download succeeded). A meal's first photo checks the cloud before uploading.
  Base64 is kept until the old Nutrition app is retired, because both read the same IndexedDB.

## Automatic activity (`autoActivity.js`)
From 2026-11-29: a saved workout (net of resting burn, ×2.5/3.5) and a golf day (650 kcal per 18
holes, half for 9; a planned round counts once its day is over, a played one that day) are added to the
day's Activity, unless a typed entry of that kind exists. Never written into the food document.

## Removed
FatSecret search and its proxy calls, the grounded estimate, the unused USDA search, the bundled AFCD table.

## Deploy
`VITE_OPENAI_KEY` must be a secret in this repo (Food's photo analysis and food chat). Without it
Food still works, but its AI features fail.

## Not done yet (see the plan)
Real-image photo storage with thumbnails, the AI key moving to the server function, switching the
Nutrition address over, one Coach, plan-based calorie targets, the combined Progress view.

## One coach (2026-12-04)

There is one coach: the black centre button, the same on every screen. The Food screen's "Ask about food" chat (GPT-4o, `aiDayChat`) and its two shortcuts ("Summarise my week", "Plan today's empty meals") are gone, at the user's request; they never used the shortcuts.

The coach is the training coach's engine (Claude with lookups, memory and streaming, `aiCoach.ts`) with the food coach's knowledge folded in:

- **Persona**: strength coach and sports dietitian in one, in the training coach's plain, data-led tone (the food coach's blunt persona was tried for both and the user chose this instead, 2026-12-04). It works out what a question needs and looks it up; it never asks whether a question is about food or training.
- **Always sent** (`food` in the context, `src/lib/coachFood.ts` `foodContext`): targets, the daily burn setting, today's meals (eaten or only planned), today's activity and net, each day of this week with its deficit, waist, water-shift markers. Activity is the Food screen's: typed entries plus sessions and golf that log themselves (`autoActivity.js`).
- **Lookups** (`coachTools.ts`): `food_log` (any day or up to 14, meal by meal, with activity and deficit), `food_library` (the whole saved-meal and ingredient library ranked by protein per 100 kcal; a query only narrows, because a name search for "protein" missed the casein shake), `food_trend` (weekly averages, weekday vs weekend, the implied burn over 4/8/12 weeks flagging water shifts, weight 7-day average and 4-week rate, waist).
- **Weight**: the coach's weekly weights merge the Food side's weigh-ins (Progress logs there) over `sharedBodyWeight`, which only catches up on the next sync.
- The food coach's reading rules moved across as principles, not thresholds: eyeballed items ±25%, ingredient facts as ground truth, judge weight by the 7-day average and 4-week rate, water shifts make the scale under-read fat loss, think in weeks, a hard day may earn more food as a judgement.
- After an assessed answer (2026-12-04), three principles: add up any suggestion against what is left before calling it a fit; when protein is the gap, choose by protein per calorie across the whole library; say when advice rests on eating back estimated activity calories.
- Second assessed answer (2026-12-04): the sums were still wrong (protein 182 for 148, a deficit 45 kcal too kind) and the estimate caveat was skipped. Arithmetic moved to the app: `food_check` takes the foods the coach means to suggest (saved names or given macros, with servings) and returns the day before and after, what is left and the net; the coach is told to quote it, never its own sums. Every deficit and net figure now carries the word "estimate" on the number itself, and activity entries are `estimatedKcal`.
