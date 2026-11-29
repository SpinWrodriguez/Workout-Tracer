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
