import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

// Flat config for the Vite + React launcher frontend. The other Beacon apps
// extend `eslint-config-next`; this one is a plain React SPA (no Next), so it
// composes the core, TypeScript, and React-hooks presets directly.
export default defineConfig([
  globalIgnores(["dist", "src-tauri"]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommended,
      reactHooks.configs.flat["recommended-latest"],
    ],
    languageOptions: {
      ecmaVersion: 2023,
      globals: { ...globals.browser },
    },
    rules: {
      // eslint-plugin-react-hooks 7 turns on the React Compiler ruleset by
      // default. `set-state-in-effect` flags the intentional "flip to a loading
      // state, then kick off an async fetch" pattern used across our hooks and
      // views — a correct, deliberate use of effects, not a cascading-render
      // bug. Leave it off until/unless we adopt the compiler wholesale.
      "react-hooks/set-state-in-effect": "off",
    },
  },
]);
