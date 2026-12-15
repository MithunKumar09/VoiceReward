import 'server-only';
import packageJson from '../../package.json' with { type: 'json' };

export interface ServerConfig {
  supabaseUrl: string;
  publishableKey: string;
  secretKey: string;
  /** Expected browser origin for mutations. */
  appOrigin: string;
  /** Operational intake switch. Disabled unless explicitly 'true'. */
  submissionsEnabled: boolean;
  release: string;
}

export class ConfigurationError extends Error {
  constructor(variable: string) {
    super('Missing or invalid server configuration: ' + variable);
    this.name = 'ConfigurationError';
  }
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new ConfigurationError(name);
  return value;
}

function origin(name: string, value: string, allowLoopbackHttp: boolean): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigurationError(name);
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(allowLoopbackHttp && loopback && url.protocol === 'http:')) {
    throw new ConfigurationError(name);
  }
  return url.origin;
}

let cached: ServerConfig | undefined;

/** Reads and validates server configuration once. Throws ConfigurationError, so callers fail closed. */
export function getServerConfig(): ServerConfig {
  if (cached) return cached;
  const supabaseUrl = required('NEXT_PUBLIC_SUPABASE_URL');
  origin('NEXT_PUBLIC_SUPABASE_URL', supabaseUrl, true);
  const appOrigin = required('APP_ORIGIN');
  if (origin('APP_ORIGIN', appOrigin, true) !== appOrigin) throw new ConfigurationError('APP_ORIGIN');
  const enabled = process.env.SUBMISSIONS_ENABLED?.trim() ?? 'false';
  if (enabled !== 'true' && enabled !== 'false') throw new ConfigurationError('SUBMISSIONS_ENABLED');
  cached = {
    supabaseUrl,
    publishableKey: required('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'),
    secretKey: required('SUPABASE_SECRET_KEY'),
    appOrigin,
    submissionsEnabled: enabled === 'true',
    release: packageJson.version
  };
  return cached;
}
