import { useState, useEffect } from 'react';
import { supabase } from '../supabase.js';

export function useAuth() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // A build without Supabase configured (local dev, a preview) runs signed out
    // instead of throwing at the root and taking the whole app down.
    if (!supabase) { setLoading(false); return; }
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
    });

    return () => subscription.unsubscribe();
  }, []);

  const signIn = async (email, password) => {
    if (!supabase) return new Error('Cloud sign-in is not configured in this build.');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return error;
  };

  const signUp = async (email, password) => {
    if (!supabase) return new Error('Cloud sign-in is not configured in this build.');
    const { error } = await supabase.auth.signUp({ email, password });
    return error;
  };

  const signOut = () => supabase?.auth.signOut();

  return { session, loading, signIn, signUp, signOut, user: session?.user ?? null };
}
