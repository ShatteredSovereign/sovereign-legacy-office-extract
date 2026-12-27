/**
 * Public library API for sovereign-legacy-office-extract.
 *
 * @packageDocumentation
 */
export { checkUpdate, isNewerVersion, type CheckUpdateOptions } from "./checkUpdate.js";
export {
  computeChangelogDelta,
  formatChangelogDelta,
  changelogDeltaHasNotes,
  type ChangelogDelta,
  type ChangelogDeltaFormat,
} from "./changelogDelta.js";
export {
  parseChangelogMarkdown,
  parseReleaseManifest,
  normalizeVersion,
  compareSemver,
  type ChangelogRelease,
} from "./changelogParse.js";
export { assertSafeLocalPath, classifyUnsafePath, type SafePathResult } from "./safePath.js";
export {
  markVersionSeen,
  readLastSeenVersion,
  resolveWhatsNewStatePath,
  shouldShowWhatsNew,
} from "./whatsNewState.js";
export { getDiagnosticCrossHint } from "./crossHints.js";
export { cp1252ByteToChar, decodeCp1252, decodeUtf16Le, normalizeAndCapText } from "./encoding.js";
export { extractBuffer, extractFile } from "./extract.js";
export { buildFeedbackUrl, NEW_ISSUE_URL, PACKAGE_VERSION, redactText, REPO_SLUG, REPO_URL } from "./feedback.js";
export { formatResultText } from "./format.js";
export { detectOdfFormat, detectHostileXmlProlog } from "./odf.js";
export { isOle2Buffer, parseOle2, type Ole2Container, type Ole2DirectoryEntry, type Ole2ParseOutcome } from "./ole2.js";
export { isRtfBuffer } from "./rtf.js";
export {
  DEFAULT_LIMITS,
  resolveLimits,
  type CheckUpdateResult,
  type ExtractionResult,
  type ExtractionStats,
  type ExtractionStatus,
  type ExtractLimits,
  type ExtractOptions,
  type FeedbackOptions,
  type LegacyFormat,
  type ResolvedLimits,
  type SheetData,
  type SlideData,
} from "./types.js";
export { isUnsafeZipPath, isZipBuffer, openZip, type ZipArchive, type ZipEntryMeta, type ZipOpenOutcome } from "./zip.js";
