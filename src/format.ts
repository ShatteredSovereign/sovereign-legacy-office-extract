/**
 * Human-readable text and JSON formatters for extraction results.
 *
 * @packageDocumentation
 */
import type { ExtractionResult } from "./types.js";

/**
 * Formats an ExtractionResult as human-readable text.
 */
export function formatResultText(result: ExtractionResult): string {
  const lines: string[] = [
    `Format: ${result.format}`,
    `Status: ${result.status}`,
    `Review required: ${result.reviewRequired ? "yes" : "no"}`,
    `Bytes read: ${result.stats.bytesRead}`,
    `Chars extracted: ${result.stats.charsExtracted}`,
  ];
  if (result.stats.sheetCount !== undefined) lines.push(`Sheets: ${result.stats.sheetCount}`);
  if (result.stats.slideCount !== undefined) lines.push(`Slides: ${result.stats.slideCount}`);
  if (result.warnings.length > 0) {
    lines.push("Warnings:");
    for (const w of result.warnings) lines.push(`  - ${w}`);
  }
  if (result.text.length > 0) {
    lines.push("---");
    lines.push(result.text);
  }
  return lines.join("\n");
}
