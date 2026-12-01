import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./styles/globals.css";

// Self-hosted brand fonts, matching the Beacon "Overworld" design system. A
// desktop launcher may run offline on first paint, so we ship the faces rather
// than hot-linking Google Fonts. Bricolage Grotesque is the display face
// (headings + server names) and Space Mono is telemetry/data. Section labels
// use a crisp uppercase treatment of the system font — a scaled-up pixel face
// (Silkscreen) renders blurry in the webview. Body text defers to the OS system
// font (SF Pro on macOS, Segoe on Windows) for a native feel.
import "@fontsource/bricolage-grotesque/400.css";
import "@fontsource/bricolage-grotesque/500.css";
import "@fontsource/bricolage-grotesque/600.css";
import "@fontsource/bricolage-grotesque/700.css";
import "@fontsource/space-mono/400.css";
import "@fontsource/space-mono/700.css";

import { App } from "./app";

const container = document.getElementById("root");
if (!container) throw new Error("Launcher root element #root not found");

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
