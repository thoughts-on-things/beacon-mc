/**
 * The launcher's OS idiom — picks the native window chrome + token set.
 *
 * macOS gets the Tahoe / Liquid-Glass toolbar (traffic lights drawn by the
 * system under the Overlay title bar); Linux gets the GNOME header bar (CSD —
 * the window is undecorated, see tauri.linux.conf.json); everything else gets
 * the Windows 11 Fluent caption.
 *
 * This is COSMETIC only. The launch-critical platform (Mojang os/arch for rule
 * filtering + the classpath separator) comes from the Rust `launcher_target`
 * command, never from here — so the two can't be confused.
 */
export type OsClass = "mac" | "win" | "gnome";

/**
 * Detect the OS idiom from the user agent. Synchronous (no Tauri IPC) so the
 * first paint already has the right chrome — no mac→win flash on Windows. The
 * webview reports the host OS: WKWebView → "Macintosh", WebView2 → "Windows",
 * WebKitGTK → "X11; Linux".
 */
export function osClass(
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): OsClass {
  if (/Mac/i.test(userAgent)) return "mac";
  if (/\b(Linux|X11)\b/i.test(userAgent) && !/Android/i.test(userAgent)) {
    return "gnome";
  }
  return "win";
}
