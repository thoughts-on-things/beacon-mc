import { cn } from "@thoughts-on-things/beacon-ui";

import { renderFieldValue } from "@/components/world-field-value";

export interface WorldDetailFieldsProps {
  fields: { label: string; value: string }[];
  className?: string;
}

/** Compact label → value list for admin world rows. The home card uses
 *  the same renderer through `renderFieldValue` so a URL becomes a link
 *  in both places. */
export function WorldDetailFields({
  fields,
  className,
}: WorldDetailFieldsProps) {
  if (fields.length === 0) return null;
  return (
    <dl
      className={cn(
        "grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-[max-content_minmax(0,1fr)]",
        className,
      )}
    >
      {fields.map((f, i) => (
        <div
          key={`${f.label}-${i}`}
          className="contents"
        >
          <dt className="font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-text-faint">
            {f.label}
          </dt>
          <dd className="text-text-secondary break-words">
            {renderFieldValue(f.value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}
