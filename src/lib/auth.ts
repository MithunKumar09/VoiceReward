import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

let client: SupabaseClient | undefined;

export function isBrowserAuthConfigured(): boolean {
  return Boolean(supabaseUrl && publishableKey);
}

/** One Supabase Auth client per browser context. It is used for identity only, never for data access. */
export function getBrowserClient(): SupabaseClient {
  if (!supabaseUrl || !publishableKey) throw new Error('Supabase browser configuration is missing');
  client ??= createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'voicereward-auth' }
  });
  return client;
}

/**
 * Creates the anonymous account after explicit user action and a CAPTCHA token.
 * An origin-scoped Web Lock serializes concurrent tabs, and the session is rechecked inside the lock,
 * so two tabs never create two identities.
 */
export async function createAnonymousAccount(captchaToken: string): Promise<Session> {
  const supabase = getBrowserClient();
  const create = async (): Promise<Session> => {
    const existing = await supabase.auth.getSession();
    if (existing.data.session) return existing.data.session;
    const { data, error } = await supabase.auth.signInAnonymously({ options: { captchaToken } });
    if (error || !data.session) throw error ?? new Error('Anonymous sign-in returned no session');
    return data.session;
  };
  if (typeof navigator !== 'undefined' && 'locks' in navigator) {
    return navigator.locks.request('voicereward-identity', { mode: 'exclusive' }, create);
  }
  return create();
}

export async function getAccessToken(): Promise<string | null> {
  const { data } = await getBrowserClient().auth.getSession();
  return data.session?.access_token ?? null;
}

/** Refreshes once and confirms the identity is unchanged. */
export async function refreshForUser(expectedUserId: string): Promise<boolean> {
  const { data, error } = await getBrowserClient().auth.refreshSession();
  return !error && data.session?.user.id === expectedUserId;
}
