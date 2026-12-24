/**
 * Windows-1252, UTF-16LE, and bounded text decoding utilities.
 *
 * @packageDocumentation
 */
const CP1252_80_9F: readonly number[] = [
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
  0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
  0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
];

/**
 * Decodes a single Windows-1252 byte to its Unicode code point.
 */
export function cp1252ByteToChar(byte: number): string {
  if (byte >= 0x80 && byte <= 0x9f) {
    const code = CP1252_80_9F[byte - 0x80] ?? byte;
    return String.fromCharCode(code);
  }
  return String.fromCharCode(byte);
}

/**
 * Decodes a Windows-1252 byte slice into a JS string.
 */
export function decodeCp1252(bytes: Uint8Array, start = 0, end = bytes.length): string {
  const safeStart = Math.max(0, start);
  const safeEnd = Math.min(bytes.length, end);
  if (safeStart >= safeEnd) return "";
  const chunks: string[] = [];
  let buf = "";
  for (let i = safeStart; i < safeEnd; i++) {
    const b = bytes[i] ?? 0;
    buf += cp1252ByteToChar(b);
    const DECODE_CHUNK_CHARS = 4096;
    if (buf.length >= DECODE_CHUNK_CHARS) {
      chunks.push(buf);
      buf = "";
    }
  }
  if (buf.length > 0) chunks.push(buf);
  return chunks.join("");
}

/**
 * Decodes a UTF-16LE byte slice into a JS string.
 */
export function decodeUtf16Le(bytes: Uint8Array, start = 0, end = bytes.length): string {
  const safeStart = Math.max(0, start);
  const safeEnd = Math.min(bytes.length, end);
  const evenEnd = safeStart + ((safeEnd - safeStart) & ~1);
  if (safeStart >= evenEnd) return "";
  const decoder = new TextDecoder("utf-16le", { fatal: false });
  return decoder.decode(bytes.subarray(safeStart, evenEnd));
}

/**
 * Normalizes line endings, strips NULs, and enforces a strict character cap.
 */
export function normalizeAndCapText(
  raw: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  const cleaned = raw
    .replaceAll("\0", "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
  if (cleaned.length <= maxChars) {
    return { text: cleaned, truncated: false };
  }
  return { text: cleaned.slice(0, maxChars), truncated: true };
}
