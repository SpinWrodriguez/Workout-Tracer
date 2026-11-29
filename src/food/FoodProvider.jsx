import { createContext, useContext } from 'react';
import { useAuth } from './hooks/useAuth.js';
import { useAppData } from './hooks/useAppData.js';

/*
 * The one food store for the whole app. Food, Progress, Home's food card and
 * the Food section of Settings all read this, so there is exactly one copy of
 * the food data writing to localStorage and to Supabase's nutrition_data row.
 * Two copies would each save the whole document and overwrite each other.
 */
const FoodContext = createContext(null);

export function FoodProvider({ children }) {
  const { session, loading, signIn, signUp, signOut, user } = useAuth();
  const app = useAppData(user?.id ?? null);
  const value = { session, authLoading: loading, signIn, signUp, signOut, user, app };
  return <FoodContext.Provider value={value}>{children}</FoodContext.Provider>;
}

export function useFood() {
  const ctx = useContext(FoodContext);
  if (!ctx) throw new Error('useFood() outside FoodProvider');
  return ctx;
}
