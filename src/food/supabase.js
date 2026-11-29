// The Food half shares the app's single Supabase client (src/lib/supabaseClient.ts).
// A second client on the same origin would race the first on token refresh.
export { supabase } from '../lib/supabaseClient';
