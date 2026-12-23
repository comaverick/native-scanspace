import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { localShop } from './local/server.mjs';

const here = path => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, here('.'), 'VITE_');
  const live = Boolean(env.VITE_SUPABASE_URL && env.VITE_SUPABASE_PUBLISHABLE_KEY);
  if (command === 'build' && !live) {
    throw new Error('Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to build the POS. The local shop is for `npm run dev` only.');
  }
  return {
    plugins: [react(), !live && localShop()],
    define: { __LOCAL_SHOP__: JSON.stringify(!live) },
    server: {
      host: '127.0.0.1',
      port: 4190,
      strictPort: true,
      watch: { ignored: ['**/.local-db*/**'] },
      fs: {
        allow: [here('.'), here('../../packages/shared'), here('../ecommerce/assets/store')],
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local-db*/**']
      }
    }
  };
});
