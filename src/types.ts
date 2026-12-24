/**
 * Public TypeScript types, limits, and extraction result contracts.
 *
 * @packageDocumentation
 */
export type LegacyFormat =
  | "doc"
  | "xls"
  | "ppt"
  | "rtf"
  | "odt"
  | "ods"
  | "odp"
  | "unknown";

export type ExtractionStatus =
  | "extracted"
  | "partial"
  | "encrypted"
  | "unsupported"
  | "rejected";

/** Optional resource caps bounding memory, sectors, entries, and output size. */
export interface ExtractLimits {
  readonly maxBytes?: number;
  readonly maxUncompressedBytes?: number;
  readonly maxEntries?: number;
  readonly maxChars?: number;
  readonly maxNestingDepth?: number;
  readonly maxRepeatedCells?: number;
  readonly maxCompressionRatio?: number;
  readonly maxRowsPerSheet?: number;
  readonly maxCellsPerSheet?: number;
  readonly maxOleSectors?: number;
  readonly maxOleStreamBytes?: number;
}

/** Fully populated resource caps with defaults applied. */
export interface ResolvedLimits {
  readonly maxBytes: number;
  readonly maxUncompressedBytes: number;
  readonly maxEntries: number;
  readonly maxChars: number;
  readonly maxNestingDepth: number;
  readonly maxRepeatedCells: number;
  readonly maxCompressionRatio: number;
  readonly maxRowsPerSheet: number;
  readonly maxCellsPerSheet: number;
  readonly maxOleSectors: number;
  readonly maxOleStreamBytes: number;
}

const BYTES_PER_MIB = 1024 * 1024;

export const DEFAULT_LIMITS: ResolvedLimits = {
  maxBytes: 50 * 1024 * 1024,
  maxUncompressedBytes: 50 * 1024 * 1024,
  maxEntries: 2048,
  maxChars: 2_000_000,
  maxNestingDepth: 128,
  maxRepeatedCells: 256,
  maxCompressionRatio: 100,
  maxRowsPerSheet: 100_000,
  maxCellsPerSheet: 500_000,
  maxOleSectors: 262_144,
  maxOleStreamBytes: 50 * BYTES_PER_MIB,
};

/** Merge caller-supplied limits with safe default resource caps. */
export function resolveLimits(limits?: ExtractLimits): ResolvedLimits {
  if (!limits) return DEFAULT_LIMITS;
  return {
    maxBytes: positiveInt(limits.maxBytes, DEFAULT_LIMITS.maxBytes),
    maxUncompressedBytes: positiveInt(limits.maxUncompressedBytes, DEFAULT_LIMITS.maxUncompressedBytes),
    maxEntries: positiveInt(limits.maxEntries, DEFAULT_LIMITS.maxEntries),
    maxChars: positiveInt(limits.maxChars, DEFAULT_LIMITS.maxChars),
    maxNestingDepth: positiveInt(limits.maxNestingDepth, DEFAULT_LIMITS.maxNestingDepth),
    maxRepeatedCells: positiveInt(limits.maxRepeatedCells, DEFAULT_LIMITS.maxRepeatedCells),
    maxCompressionRatio: positiveInt(limits.maxCompressionRatio, DEFAULT_LIMITS.maxCompressionRatio),
    maxRowsPerSheet: positiveInt(limits.maxRowsPerSheet, DEFAULT_LIMITS.maxRowsPerSheet),
    maxCellsPerSheet: positiveInt(limits.maxCellsPerSheet, DEFAULT_LIMITS.maxCellsPerSheet),
    maxOleSectors: positiveInt(limits.maxOleSectors, DEFAULT_LIMITS.maxOleSectors),
    maxOleStreamBytes: positiveInt(limits.maxOleStreamBytes, DEFAULT_LIMITS.maxOleStreamBytes),
  };
}

function positiveInt(val: number | undefined, fallback: number): number {
  if (val === undefined || !Number.isFinite(val) || val < 1) {
    return fallback;
  }
  return Math.floor(val);
}

/** Options controlling format hints and resource limits for extraction. */
export interface ExtractOptions {
  readonly fileName?: string;
  readonly limits?: ExtractLimits;
}

/** Extracted rows and name for a single spreadsheet worksheet. */
export interface SheetData {
  readonly name: string;
  readonly rows: readonly (readonly string[])[];
  readonly truncated: boolean;
}

/** Extracted text and index for a single presentation slide. */
export interface SlideData {
  readonly index: number;
  readonly text: string;
}

/** Counters and timing metadata recorded during document extraction. */
export interface ExtractionStats {
  readonly bytesRead: number;
  readonly charsExtracted: number;
  readonly truncated: boolean;
  readonly durationMs: number;
  readonly entriesInspected?: number;
  readonly sheetCount?: number;
  readonly slideCount?: number;
}

/** Complete extraction output including text, structured sheets/slides, and review flags. */
export interface ExtractionResult {
  readonly ok: boolean;
  readonly format: LegacyFormat;
  readonly status: ExtractionStatus;
  readonly reviewRequired: boolean;
  readonly warnings: readonly string[];
  readonly text: string;
  readonly sheets?: readonly SheetData[];
  readonly slides?: readonly SlideData[];
  readonly stats: ExtractionStats;
}

/** Structured outcome returned by {@link checkForUpdate}. */
export interface CheckUpdateResult {
  readonly packageName: string;
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly updateAvailable: boolean;
  readonly status: "up-to-date" | "update-available" | "not-published" | "error";
  readonly message: string;
}

/** Fields used to build a pre-filled GitHub feedback issue URL. */
export interface FeedbackOptions {
  readonly type: "bug" | "feature";
  readonly title?: string;
  readonly summary?: string;
  readonly logs?: string;
  readonly packageVersion?: string;
  readonly nodeVersion?: string;
  readonly platform?: string;
}
