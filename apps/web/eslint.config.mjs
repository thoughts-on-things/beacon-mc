import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Bundled Vantage snapshot — pre-minified vendor JS/CSS, not ours to lint.
    "public/dev-vantage/**",
    "public/map-app/**",
  ]),
]);

export default eslintConfig;
