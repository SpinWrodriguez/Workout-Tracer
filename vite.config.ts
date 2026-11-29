import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';
import { buildStamp } from './src/lib/buildStamp.ts';

/*
 * GitHub Pages serves a project repo from a subpath, so every asset URL, the
 * service worker scope and the manifest have to agree on it.
 *
 * Applied in dev too, on purpose. Serving dev from the root and the build from
 * a subpath is how a base-path bug stays invisible until it is deployed — and
 * `vite preview` reports itself as `serve`, so keying off the command silently
 * broke preview as well. Dev now lives at /Workout-Tracer/ like everything
 * else. Set VITE_BASE=/ for a host that serves from the root.
 */
const BASE = process.env.VITE_BASE ?? '/Workout-Tracer/';

/*
 * Which build you are looking at. Without this there is no way to tell a
 * deployed fix from the cached version the service worker is still serving,
 * which turns every "is it fixed?" into guesswork.
 */
/*
 * Melbourne, not UTC. The point of the stamp is comparing it to the clock in
 * your pocket, and UTC made that a ten- or eleven-hour subtraction done in
 * your head at the exact moment you are trying to tell whether the fix you
 * pushed is the one being served.
 */
const BUILD_ID = [
  buildStamp(),
  (process.env.GITHUB_SHA ?? 'local').slice(0, 7),
].join(' · ');

export default defineConfig(() => ({
  base: BASE,
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      /* 'prompt', not 'autoUpdate': a new build waits until UpdateToast is
         tapped, so it is visible that one is there and it lands on a tap
         rather than on some later reopen nobody can see. */
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Workout Tracer',
        short_name: 'Workout',
        description: 'Garage-gym hypertrophy and strength tracker.',
        // Installed to the iPhone home screen; no App Store, no dev account.
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#0A0A0A',
        theme_color: '#0A0A0A',
        start_url: BASE,
        scope: BASE,
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Fonts are bundled rather than fetched, so everything the app needs
        // is precached: it has to work in a garage with no wifi.
        globPatterns: ['**/*.{js,css,html,svg,png,webp,woff,woff2}'],
        // The UI is English; the Cyrillic/Greek/Vietnamese subsets would add
        // ~120 KiB to the precache that no browser here will ever request.
        globIgnores: ['**/*-{cyrillic,cyrillic-ext,greek,greek-ext,vietnamese}-*.woff2'],
      },
    }),
  ],
  test: {
    /*
     * node by default. The DOM suites opt in per file with a
     * `// @vitest-environment jsdom` docblock: jsdom is ~10x slower to set up
     * and the several hundred pure-logic tests have no use for it.
     */
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    /*
     * The DOM suites wait on real things: the session draft is written on a
     * one-second debounce, and its tests allow up to 4 s for each of two such
     * writes. Vitest's default of 5 s for the WHOLE test cannot hold that on
     * the CI runner, which is about half the speed of a laptop, and the deploy
     * failed on exactly those tests. A test that is truly stuck still fails.
     */
    testTimeout: 15_000,
  },
}));
