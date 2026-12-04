import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  transpilePackages: ["@thoughts-on-things/beacon-protocol", "@thoughts-on-things/beacon-minecraft", "@beacon/shared", "@thoughts-on-things/beacon-ui"],
  typedRoutes: false,
  // Agent guidance lives once, in the repo-root AGENTS.md; don't let `next dev`
  // generate per-app AGENTS.md/CLAUDE.md copies.
  agentRules: false,
  // Rewrite barrel imports to per-module imports so a page that pulls one
  // `@thoughts-on-things/beacon-ui` primitive doesn't drag the whole Radix-backed library
  // (dialog, popover, tooltip, …) into its bundle. lucide-react and the
  // other popular barrels are already covered by Next's built-in defaults.
  experimental: {
    optimizePackageImports: ["@thoughts-on-things/beacon-ui"],
  },
};

export default config;
