import * as React from "react";

const URL_PATTERN = /^https?:\/\/\S+$/i;

/** Renders a custom-field value. A bare http(s) URL becomes an external
 *  link; anything else renders as text with newlines preserved. We don't
 *  rich-parse mid-string URLs because most custom fields fall cleanly into
 *  the "label = value" or "label = link" shape, and partial linkification
 *  would invite XSS-shaped review questions on every change. */
export function renderFieldValue(value: string): React.ReactNode {
  const trimmed = value.trim();
  if (URL_PATTERN.test(trimmed)) {
    return (
      <a
        href={trimmed}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline-offset-2 hover:underline"
      >
        {trimmed.replace(/^https?:\/\//, "")}
      </a>
    );
  }
  // Preserve newlines so a multi-line value renders as a short list.
  return <span className="whitespace-pre-line">{value}</span>;
}
