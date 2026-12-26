import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'
import tailwindcss from '@tailwindcss/vite'
import vueI18n from '@intlify/unplugin-vue-i18n/vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    vue(),
    vueDevTools(),
    tailwindcss(),
    vueI18n({
      // Precompile locale messages at build time so the runtime ships
      // without the message compiler (smaller, CSP-friendly bundle).
      include: [fileURLToPath(new URL('./src/i18n/locales/**', import.meta.url))],
      strictMessage: true,
      escapeHtml: true,
    }),
    VitePWA({
      // Ship updates silently: a new deploy's service worker activates and
      // reloads clients without an in-app prompt.
      registerType: 'autoUpdate',
      strategies: 'generateSW',
      // Register via an external /registerSW.js script (not an inline script)
      // so registration complies with the strict `script-src 'self'` CSP.
      injectRegister: 'script-defer',
      // The installable manifest is the hand-authored public/site.webmanifest
      // already linked from index.html; let it remain the single source.
      manifest: false,
      workbox: {
        // Precache the hashed app shell for offline launch + installability.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest,woff2}'],
        // env.js is written at container start (docker/start.sh) and is NOT
        // content-hashed; precaching it would freeze each tenant's runtime
        // config to a stale build-time snapshot.
        //
        // The default login background is a multi-MB decorative image used on
        // a single screen; it is above Workbox's 2 MiB precache cap and would
        // bloat the install payload for every client, so it is fetched from
        // the network instead.
        //
        // The password strength meter's zxcvbn dictionaries (~1.6 MB) are only
        // needed on screens that set a password, so they load on demand too.
        globIgnores: ['**/env.js', '**/assets/login-*.png', '**/assets/passwordScorer-*.js'],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        // SPA navigations fall back to the app shell, except runtime config
        // and API/WebSocket calls which must always hit the network.
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/env\.js$/, /^\/api\//, /^\/ws(?:\/|$)/],
        // Deliberately no runtimeCaching for the API: responses are
        // authenticated (and the backend may be a different origin), so
        // caching them in CacheStorage would persist user data on disk past
        // logout. TanStack Query already provides in-memory server caching.
      },
      // Keep the service worker out of dev so it never interferes with HMR.
      devOptions: {
        enabled: false,
        type: 'module',
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
