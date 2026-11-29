import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/*
 * The one Supabase client in the app. Training sync, the weight pull and the
 * Food half all use this instance: two clients on one origin share the stored
 * session but each refreshes it on its own timer, and Supabase's refresh-token
 * rotation treats the second refresh as a replayed token and signs the user
 * out. Imported lazily by getSupabase() and statically by src/food.
 */
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const supabase: SupabaseClient | undefined = url && key ? createClient(url, key) : undefined;
