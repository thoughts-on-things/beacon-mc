"use client";

import * as React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeExternalLinks from "rehype-external-links";

import { cn } from "@thoughts-on-things/beacon-ui";

// Shared markdown renderer for untrusted third-party bodies (Modrinth
// project pages, GitHub release notes). The pipeline is deliberately
// ordered for safety:
//
//   1. remark-gfm        → tables, strikethrough, task lists, autolinks
//   2. rehype-raw        → parse embedded HTML (img, <details>, badges)
//      into the hast tree so it can be sanitized rather than dropped
//   3. rehype-sanitize   → strict allowlist: keeps formatting + images,
//      strips <script>/<style>/<iframe>/event handlers. This is the
//      security boundary — Modrinth bodies are operator-untrusted.
//   4. rehype-external-links → force target/rel on outbound links AFTER
//      sanitize so the added attributes aren't stripped.
//
// Styling matches the block/pixel design system via a components map
// (the repo has no @tailwindcss/typography, by design).

// Extend GitHub's default schema: allow images + a few layout elements
// Modrinth bodies lean on, and the alignment/sizing attributes they use.
const schema: typeof defaultSchema = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    "img",
    "details",
    "summary",
    "picture",
    "source",
    "kbd",
  ],
  attributes: {
    ...defaultSchema.attributes,
    img: [
      ...(defaultSchema.attributes?.img ?? []),
      "src",
      "alt",
      "title",
      "width",
      "height",
      "align",
      "loading",
    ],
    a: [...(defaultSchema.attributes?.a ?? []), "target", "rel"],
    source: ["src", "srcset", "type", "media"],
    "*": [
      ...(defaultSchema.attributes?.["*"] ?? []),
      "align",
    ],
  },
  // Allow protocol-relative (//cdn…) image/link hosts in addition to the
  // default http(s); Modrinth and shields.io occasionally emit them.
  protocols: {
    ...defaultSchema.protocols,
    src: [...(defaultSchema.protocols?.src ?? []), "http", "https"],
    href: [...(defaultSchema.protocols?.href ?? []), "http", "https", "mailto"],
  },
};

const COMPONENTS: Components = {
  h1: ({ children }) => (
    <h2 className="mt-5 mb-2 font-pixel text-sm uppercase tracking-[0.14em] text-foreground first:mt-0">
      {children}
    </h2>
  ),
  h2: ({ children }) => (
    <h3 className="mt-5 mb-2 font-pixel text-sm uppercase tracking-[0.14em] text-foreground first:mt-0">
      {children}
    </h3>
  ),
  h3: ({ children }) => (
    <h4 className="mt-4 mb-1.5 font-pixel text-xs uppercase tracking-[0.14em] text-text-faint first:mt-0">
      {children}
    </h4>
  ),
  h4: ({ children }) => (
    <h5 className="mt-4 mb-1.5 font-pixel text-xs uppercase tracking-[0.14em] text-text-faint first:mt-0">
      {children}
    </h5>
  ),
  p: ({ children }) => (
    <p className="my-2 text-sm leading-relaxed text-text-secondary first:mt-0 last:mb-0">
      {children}
    </p>
  ),
  a: ({ children, href }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer nofollow"
      className="font-medium text-primary underline-offset-2 hover:underline"
    >
      {children}
    </a>
  ),
  ul: ({ children }) => (
    <ul className="my-2 ml-4 list-disc space-y-1 marker:text-text-faint">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 ml-4 list-decimal space-y-1 marker:text-text-faint">
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="text-sm leading-relaxed text-text-secondary">{children}</li>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  em: ({ children }) => <em className="italic">{children}</em>,
  code: ({ className, children }) => {
    // Block code arrives wrapped in <pre>; react-markdown gives those a
    // language-* className. Inline code has none — style it as a chip.
    const isBlock = Boolean(className);
    if (isBlock) {
      return <code className={cn("font-mono text-xs", className)}>{children}</code>;
    }
    return (
      <code className="rounded bg-muted/60 px-1 py-0.5 font-mono text-[0.85em] text-foreground">
        {children}
      </code>
    );
  },
  pre: ({ children }) => (
    <pre className="my-3 overflow-x-auto rounded-block border border-border bg-card/60 p-3 text-xs leading-relaxed text-text-secondary">
      {children}
    </pre>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-3 border-l-2 border-border-strong pl-3 text-sm italic text-text-muted">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-border" />,
  img: ({ src, alt, title, width, height }) => (
    // Modrinth screenshots are real raster art (not pixel sprites), so no
    // `pixelated`. Honour explicit width/height (bodies use them for inline
    // icons and small badges) but never overflow the column. Inline-block
    // so a sized badge sits in the text flow rather than forcing a break.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={typeof src === "string" ? src : undefined}
      alt={alt ?? ""}
      title={title}
      width={width}
      height={height}
      loading="lazy"
      className={cn(
        "max-w-full rounded-block border border-border-strong bg-muted/30",
        width ? "inline-block align-middle" : "my-3 block",
      )}
    />
  ),
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="border-b border-border-strong text-left">{children}</thead>
  ),
  th: ({ children }) => (
    <th className="px-2 py-1.5 font-pixel text-2xs uppercase tracking-[0.12em] text-text-faint">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-border/60 px-2 py-1.5 text-text-secondary">
      {children}
    </td>
  ),
  details: ({ children }) => (
    <details className="my-3 rounded-block border border-border bg-card/40 p-3">
      {children}
    </details>
  ),
  summary: ({ children }) => (
    <summary className="cursor-pointer font-pixel text-2xs uppercase tracking-[0.14em] text-text-faint">
      {children}
    </summary>
  ),
};

export function Markdown({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <div className={cn("text-sm text-text-secondary", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[
          rehypeRaw,
          [rehypeSanitize, schema],
          [
            rehypeExternalLinks,
            { target: "_blank", rel: ["noreferrer", "nofollow"] },
          ],
        ]}
        components={COMPONENTS}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
