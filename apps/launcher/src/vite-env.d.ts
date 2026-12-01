/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Atlas origin for live directory links (e.g. `https://beacon-mc.io`).
   *  Browser dev/preview fetches the live directory through the same-origin
   *  `/atlas-api` dev proxy (see vite.config.ts); native builds fetch this
   *  origin through Tauri's HTTP plugin. Defaults to production Atlas. */
  readonly VITE_ATLAS_URL?: string;

  /** Public client id of the launcher's Microsoft (Azure) app, used for the
   *  device-code sign-in. The app must have "Allow public client flows" enabled
   *  and the `XboxLive.signin` delegated permission. Empty/unset disables
   *  Microsoft sign-in (the sign-in screen shows a "not configured" state). */
  readonly VITE_MICROSOFT_CLIENT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
