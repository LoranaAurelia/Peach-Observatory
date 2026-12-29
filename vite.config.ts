import { defaultBranding, renderBrandingHtml } from './packages/config/branding.ts';
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
export default defineConfig({
  plugins: [svelte(), { name: 'site-branding', transformIndexHtml: html => renderBrandingHtml(html, defaultBranding) }],
  build: {
    outDir: 'dist',
    sourcemap: false,
    // Even tiny punctuation subsets must be served from 'self' under font-src.
    assetsInlineLimit: (path) => path.endsWith('.woff2') ? false : undefined,
  },
  // Keep Vite's localhost/IP defaults and allow only the internal QA hostname.
  // Never accept arbitrary Host values: development source must not be exposed
  // through a DNS-rebinding origin or a public CDN.
  server: { allowedHosts: ['terminal.local'] },
  worker: { format: 'es' },
});
