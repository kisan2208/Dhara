import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Content Security Policy for the production build.
 *
 * Added to the built page only. The dev server injects inline scripts for hot
 * reload, which a strict policy would block, so `npm run dev` is left alone.
 *
 * The site holds no secrets and talks to one place, the Appwrite endpoint, so
 * `connect-src` names that origin and nothing else. `style-src` keeps
 * 'unsafe-inline' because React sets style attributes (chart bar widths); no
 * inline script is allowed. `frame-ancestors` cannot be set from a <meta> tag
 * and has to come from the host's response headers.
 */
function contentSecurityPolicy(endpoint: string): string {
  let origin = '';
  try {
    origin = new URL(endpoint).origin;
  } catch {
    origin = '';
  }
  const connect = ["'self'", 'https://*.appwrite.io', origin].filter(Boolean);
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${[...new Set(connect)].join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const endpoint = env.VITE_APPWRITE_ENDPOINT || 'https://sgp.cloud.appwrite.io/v1';

  return {
    plugins: [
      react(),
      {
        name: 'dhara-csp',
        apply: 'build' as const,
        transformIndexHtml(html: string) {
          const tag = `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(endpoint)}" />`;
          return html.replace('<head>', `<head>\n    ${tag}`);
        },
      },
    ],
    build: {
      outDir: 'dist',
      sourcemap: false,
    },
    test: {
      // The logic under test (API envelope parsing, retry, formatting) has no DOM.
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  };
});