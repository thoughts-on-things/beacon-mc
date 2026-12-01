import type { CSSProperties } from "react";

/** Procedural server icon: a tinted, scan-lined tile with a single glyph. */
export function Srv({
  mono,
  tone,
  className = "",
}: {
  mono: string;
  tone: [string, string];
  className?: string;
}) {
  const style = { "--t1": tone[0], "--t2": tone[1] } as CSSProperties;
  return (
    <div className={`srv ${className}`} style={style}>
      <b>{mono}</b>
    </div>
  );
}

export function LoaderChip({ label }: { label: string }) {
  return <span className="chip loader">{label}</span>;
}

export function VerChip({ label }: { label: string }) {
  return <span className="chip ver">{label}</span>;
}
