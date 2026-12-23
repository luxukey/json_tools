import { useMemo } from "react";
import { inspectValue } from "../../desktop/lib/valuePreview";

interface Props {
  value: string;
  compact?: boolean;
}

/** Shared local-only value previews used by graph/table popovers and the columns navigator. */
export default function ValuePreviews({ value, compact = false }: Props) {
  const previews = useMemo(() => (typeof value === "string" ? inspectValue(value) : []), [value]);
  if (previews.length === 0) return null;

  return (
    <div className={compact ? "mt-2 max-h-72 space-y-1.5 overflow-auto border-t pt-2" : "space-y-2"}>
      {previews.map((preview, index) => (
        <div
          key={`${preview.kind}-${index}`}
          className={compact ? "rounded border p-1.5 text-[11px]" : "rounded-md border p-2 text-xs"}
          data-preview-kind={preview.kind}
        >
          <div className="mb-1 flex items-center gap-2">
            <span className="font-medium">{preview.label}</span>
            {preview.kind === "color" && preview.details?.swatch && (
              <span
                className="inline-block h-3.5 w-3.5 rounded border"
                style={{ background: preview.details.swatch }}
              />
            )}
          </div>
          {preview.kind === "dataImage" ? (
            preview.rendered ? (
              <img
                src={preview.rendered}
                alt="Embedded preview"
                className={compact ? "max-h-28 max-w-full rounded object-contain" : "max-h-36 max-w-full rounded object-contain"}
              />
            ) : null
          ) : (
            <pre
              className={
                compact
                  ? "max-h-28 overflow-auto whitespace-pre-wrap break-all font-mono"
                  : "max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono"
              }
            >
              {preview.rendered}
            </pre>
          )}
          {preview.warning && (
            <p className="mt-1 text-amber-700 dark:text-amber-300" role="note">
              {preview.warning}
            </p>
          )}
          {preview.details &&
            Object.entries(preview.details)
              .filter(([key]) => key !== "swatch")
              .map(([key, detail]) => (
                <div key={key} className="mt-1 flex gap-2">
                  <span className="text-muted-foreground">{key}</span>
                  <span className="min-w-0 break-all font-mono">{detail}</span>
                </div>
              ))}
        </div>
      ))}
    </div>
  );
}
