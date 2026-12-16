import { defineConfig } from "vitest/config";

// Separate config so the production Vite build stays untouched.
// environment "node" + fake-indexeddb covers Dexie/sync; faking only the
// Date in tests (see sync.test.ts) avoids hanging fake-indexeddb.
export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    // .test.tsx = component tests; they opt into jsdom per-file via the
    // `// @vitest-environment jsdom` docblock so node tests stay fast.
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
