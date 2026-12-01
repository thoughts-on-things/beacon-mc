import { fileURLToPath, URL } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Tauri serves the frontend from a fixed dev port and a static build dir. The
// `TAURI_ENV_*` vars are injected by the Tauri CLI during `tauri dev|build`.
const host = process.env.TAURI_DEV_HOST;

// The Atlas origin the launcher reads its live directory from. One var drives
// both the dev/preview proxy target (below) and the public-link base the
// frontend uses for `/b/<slug>` profile links (see src/lib/atlas.ts).
const atlasUrl = process.env.VITE_ATLAS_URL || "https://beacon-mc.io";

// `/api/directory` carries no CORS headers, so a browser fetch from the dev
// server (:1420) to Atlas (:3100) is cross-origin and blocked. Proxy a
// same-origin `/atlas-api/*` path through Vite instead — works in `vite dev`
// and `vite preview`, no Rust. The packaged Tauri build talks to Atlas
// directly through the http plugin (deferred), so this is dev/preview-only.
const atlasProxy = {
  "/atlas-api": {
    target: atlasUrl,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/atlas-api/, ""),
  },
};

// https://vite.dev/config/ — tuned for the Tauri v2 dev/build pipeline.
export default defineConfig({
  plugins: [react(), tailwindcss()],

  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },

  // Tauri owns the terminal; don't let Vite wipe Rust compiler output.
  clearScreen: false,

  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? { protocol: "ws", host, port: 1421 }
      : undefined,
    // The Rust crate is watched by Tauri itself; ignore it here.
    watch: { ignored: ["**/src-tauri/**"] },
    proxy: atlasProxy,
  },

  // `vite preview` (the verification surface) needs the same proxy — it does
  // not inherit `server.proxy`.
  preview: {
    port: 1420,
    proxy: atlasProxy,
  },

  // Only expose VITE_ and Tauri build-time vars to the frontend bundle.
  envPrefix: ["VITE_", "TAURI_ENV_"],

  build: {
    // macOS-first: WKWebView tracks Safari. (Windows -> chrome105 later.)
    // safari15 is the floor: Vite 8's Rolldown bundler transforms via esbuild,
    // which refuses to lower destructuring for safari13/14 ("not supported
    // yet"). A fully-updated Catalina (Tauri v2's minimum macOS) ships Safari
    // 15.6, which runs destructuring natively, so nothing needs lowering there.
    target:
      process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari15",
    minify: process.env.TAURI_ENV_DEBUG ? false : "esbuild",
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    // Don't inline Vite's modulepreload polyfill. The inline <script> it emits
    // would be blocked by the `script-src 'self'` CSP (see tauri.conf.json);
    // the webview supports native ES modules, so this only drops a preload
    // perf hint, not functionality.
    modulePreload: { polyfill: false },
  },
});
