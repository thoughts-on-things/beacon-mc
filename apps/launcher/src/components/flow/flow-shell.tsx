import type { ReactNode } from "react";

/** Full-bleed dark backdrop shared by the first-run flow screens
 *  (sign-in / confirm / launching): the gradient + grid + scanlines.
 *
 *  `children` render inside a scroll container, so a panel taller than the
 *  window scrolls instead of clipping against the window edges. `aside` is for
 *  decorative layers that must stay pinned to the shell while the content
 *  scrolls (the confirm screen's globe).
 */
export function FlowShell({
  className = "",
  aside,
  children,
}: {
  className?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`flow ${className}`.trim()}>
      <div className="gh-grid" />
      <div className="gh-scan" />
      {aside}
      <div className="flow-scroll">{children}</div>
    </div>
  );
}
