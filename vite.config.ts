import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte()],
  server: {
    proxy: {
      // Same-origin path for the Gencat normalization service so the browser
      // can call it without CORS: /ovt/... -> https://ovt.gencat.cat/...
      '/ovt': {
        target: 'https://ovt.gencat.cat',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ovt/, ''),
      },
    },
  },
});
