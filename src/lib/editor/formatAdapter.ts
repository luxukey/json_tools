export type NativeFormatOperation = "format" | "minify" | "sortAsc" | "sortDesc";

export interface NativeFormatDiagnostic {
  offset: number;
  length: number;
  message: string;
  excerpt?: string;
}

export interface NativeCanonicalResult {
  canonical?: string;
  diagnostics: NativeFormatDiagnostic[];
}

/**
 * Adapter that lets the desktop editor use its existing JSON pipeline (tree, graph,
 * table, columns, diagnostics) as the engine for another structured format.
 *
 * The editor model always holds the native source text. The worker/tree/graph hold
 * the canonical JSON representation of the same document.
 */
export interface NativeFormatAdapter {
  id: string;
  languageId: string;
  label: string;
  /** Convert native source text into canonical JSON, reporting syntax diagnostics in source offsets. */
  toCanonical(source: string): NativeCanonicalResult;
  /** Serialize canonical JSON back to native source, preserving style from originalSource where possible. */
  fromCanonical(canonical: string, originalSource: string): string | null;
  /** Apply format/minify/sort directly to native source. Returns null when the source cannot be parsed. */
  transform(source: string, operation: NativeFormatOperation, options: { tabWidth: number; eol: string }): string | null;
  /** Map canonical JSON offsets to native source offsets for source/views sync. */
  mapCanonicalOffset?(
    source: string,
    canonical: string,
    offset: number,
    length: number,
  ): { offset: number; length: number } | null;
  /** Map native source offsets to canonical JSON offsets for cursor sync. */
  mapSourceOffset?(
    source: string,
    canonical: string,
    offset: number,
  ): { offset: number; length: number } | null;
}

export interface DocumentFormatDetection {
  format: string;
  textOnly: boolean;
}
