import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const DEFAULT_PROXY_TARGET = 'http://127.0.0.1:8000';

function blankToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

export default defineConfig(({ mode }) => {
  // The proxy target is a dev-server concern only; it is not exposed to the browser bundle.
  const fileEnv = loadEnv(mode, process.cwd(), 'VITE_');
  // An empty value (as in .env.example when blanked) must fall back to the default.
  const target = blankToUndefined(fileEnv.VITE_API_PROXY_TARGET) ?? DEFAULT_PROXY_TARGET;

  // The backend has no CORS middleware (docs/API_CONTRACT.md), so the browser always
  // calls same-origin relative URLs and the dev server forwards them.
  const proxy = {
    // ML cluster requests run for minutes (client allows 15 min); keep the proxy from
    // cutting them off. /health stays on the defaults.
    '/api': { target, changeOrigin: true, timeout: 960_000, proxyTimeout: 960_000 },
    '/health': { target, changeOrigin: true },
  };

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    server: { port: 5173, strictPort: true, proxy },
    preview: { port: 4173, strictPort: true, proxy },
    build: {
      sourcemap: true,
      target: 'es2022',
    },
  };
});
