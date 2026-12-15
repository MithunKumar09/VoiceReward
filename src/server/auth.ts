import 'server-only';
import { createClient, isAuthApiError, type SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from './env.ts';
import { boundedFetch } from './fetch.ts';

export type Identity =
  | { kind: 'verified'; userId: string }
  | { kind: 'unauthenticated' }
  | { kind: 'unavailable' };

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

let verifier: SupabaseClient | undefined;

// Verification uses the publishable credential only and never shares a client with privileged calls.
function getVerifier(config: ServerConfig): SupabaseClient {
  verifier ??= createClient(config.supabaseUrl, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: boundedFetch(5_000) }
  });
  return verifier;
}

/** Verifies the bearer token with Supabase Auth. Ownership derives only from the returned user. */
export async function verifyRequest(request: Request, config: ServerConfig): Promise<Identity> {
  const header = request.headers.get('authorization');
  if (header === null || header.length > 8_192) return { kind: 'unauthenticated' };
  const token = BEARER.exec(header)?.[1];
  if (token === undefined) return { kind: 'unauthenticated' };
  try {
    const { data, error } = await getVerifier(config).auth.getUser(token);
    if (error) {
      return isAuthApiError(error) && error.status >= 400 && error.status < 500
        ? { kind: 'unauthenticated' }
        : { kind: 'unavailable' };
    }
    return { kind: 'verified', userId: data.user.id };
  } catch {
    return { kind: 'unavailable' };
  }
}
