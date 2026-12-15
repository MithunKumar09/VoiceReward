import { readFileSync } from 'node:fs';
import type { NextConfig } from 'next';

// The real package version is shown in Profile. Read at build time; only this string reaches the client.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

// Baseline headers. The document CSP is generated per request in src/proxy.ts.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'microphone=(self), camera=(), geolocation=()' }
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  env: { NEXT_PUBLIC_APP_VERSION: version },
  // The media parser runs only in Node route handlers. Keep it out of every bundle.
  serverExternalPackages: ['mediabunny'],
  headers() {
    return Promise.resolve([{ source: '/:path*', headers: securityHeaders }]);
  }
};

export default nextConfig;
