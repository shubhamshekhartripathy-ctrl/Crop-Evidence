import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

// Offline-first rules encoded here (spec section 8):
// * precache the app shell (js/css/html/svg/png/woff2)
// * NetworkOnly for /api/* and object-storage URLs so private data never
//   enters Cache Storage
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      // Do not also list favicon/icons here. globPatterns already precaches
      // svg/png, and includeAssets was inserting a second copy of each
      // (about 20 KiB counted twice against the 650 KiB budget).
      manifest: {
        name: "Crop Damage Evidence Companion",
        short_name: "Crop Evidence",
        description:
          "Collect and keep evidence of crop damage offline. Not an official report.",
        lang: "en",
        theme_color: "#0f766e",
        background_color: "#ffffff",
        display: "standalone",
        // The installed app opens the report shell, not the
        // marketing landing page (Tier 1).
        start_url: "/report",
        icons: [
          { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "icons/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // Officer route + map chunks (js AND css) and the ?demo=1 toolbar
        // are online-only / reviewer-only tools: keep them out of the
        // farmer's 650 KiB precache budget entirely (phase 6: +Demo*).
        // Landing page and webcam modal are lazy chunks too
        // (Tier 1) — keep them out of the farmer precache budget.
        globIgnores: [
          "**/Officer*",
          "**/leaflet*",
          "**/Demo*",
          "**/Landing*",
          "**/Webcam*",
          // The manifest plugin injects these. Globbing public/icons as well
          // listed each PNG twice in sw.js and counted ~20 KiB twice.
          "**/icons/**",
        ],
        navigateFallback: "index.html",
        // Never let the SPA fallback swallow API calls (a precached
        // index.html answer would hide a real 404/401 from the client).
        navigateFallbackDenylist: [/^\/api\//],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            // API responses are private: never cache.
            urlPattern: /\/api\//,
            handler: "NetworkOnly",
          },
          {
            // Object storage (Supabase signed URLs) - same rule.
            urlPattern: /^https:\/\/[^/]+\.supabase\.(co|in)\//,
            handler: "NetworkOnly",
          },
          {
            // OpenStreetMap tiles: the officer map is an online-only tool -
            // NetworkOnly keeps tiles out of Cache Storage entirely.
            urlPattern: /^https:\/\/tile\.openstreetmap\.org\//,
            handler: "NetworkOnly",
          },
        ],
      },
    }),
  ],
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      // Dev convenience: same-origin /api/* goes to the local FastAPI.
      "/api": {
        target: "http://localhost:8000",
        changeOrigin: true,
      },
    },
  },
  preview: {
    // Phase 6 E2E runs against the BUILT bundle (real Workbox SW) - the
    // preview server needs the same /api proxy the dev server has.
    proxy: {
      "/api": {
        target: "http://localhost:8000",
        changeOrigin: true,
      },
    },
  },
});
