/**
 * Cross-platform vault, secret, symlink, and file-as-parent path checks.
 * Synthetic Windows paths keep `\` separators and never go through host `path`.
 *
 * @packageDocumentation
 */
import * as fs from "node:fs";
import * as path from "node:path";

const VAULT_SEGMENTS: ReadonlySet<string> = new Set([
  "vault",
  "vaults",
  ".vault",
  "sovereign-vault",
  ".sovereign-vault",
  "secret",
  "secrets",
  ".secret",
  ".secrets",
]);
const ENCODED_TRAVERSAL = /%(?:2e){2}|%2e%2e|%2f|%5c/i;
const MAX_ANCESTOR_DEPTH = 64;

/** Why a caller-supplied path was refused. */
export type UnsafePathKind = "vault" | "traversal" | "symlink" | "not-directory";

/** Result of validating a local changelog or What's New state path. */
export type SafePathResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly kind: UnsafePathKind; readonly error: string };

/** Split a path on POSIX and Windows separators without rewriting the original. */
export function splitAnyPath(input: string): string[] {
  return input.split(/[\\/]+/).filter((part) => part.length > 0);
}

/** True when any path segment is a vault or secret directory name. */
export function hasVaultOrSecretSegment(input: string): boolean {
  return splitAnyPath(input).some((segment) => VAULT_SEGMENTS.has(segment.toLowerCase()));
}

/** True when a path contains NUL, encoded traversal, or a `..` segment. */
export function hasUnsafeTraversal(input: string): boolean {
  if (input.length === 0 || input.includes("\0")) return true;
  if (ENCODED_TRAVERSAL.test(input) || /%2e/i.test(input)) return true;
  return splitAnyPath(input).includes("..") || decodedHasTraversal(input);
}

function decodedHasTraversal(raw: string): boolean {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded !== raw && splitAnyPath(decoded).includes("..");
  } catch {
    // intentional-fallback: malformed percent-encoding is treated as hostile input.
    return /%/.test(raw);
  }
}

/** Classify a caller-supplied path as vault, traversal, or safe. */
export function classifyUnsafePath(input: string): "vault" | "traversal" | null {
  if (hasVaultOrSecretSegment(input)) return "vault";
  if (hasUnsafeTraversal(input)) return "traversal";
  return null;
}

/** Human-readable refusal for a vault, traversal, symlink, or file-as-parent path. */
export function unsafePathMessage(kind: UnsafePathKind, label: string): string {
  if (kind === "vault") return `Refusing ${label} under a vault or secret directory.`;
  if (kind === "symlink") return `Refusing ${label} that is a symbolic link.`;
  if (kind === "not-directory") return `Refusing ${label} whose parent is not a directory.`;
  return `Refusing ${label} with path traversal.`;
}

function fail(kind: UnsafePathKind, label: string): SafePathResult {
  return { ok: false, kind, error: unsafePathMessage(kind, label) };
}

function isWindowsStyle(input: string): boolean {
  return input.includes("\\") || /^[a-zA-Z]:/.test(input);
}

function preserveNativeSeparators(original: string, resolved: string): string {
  if (isWindowsStyle(original)) return resolved.replace(/\//g, "\\");
  return resolved;
}

function isForeignWindowsPath(filePath: string): boolean {
  return process.platform !== "win32" && isWindowsStyle(filePath);
}

function errnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException).code;
}

function isMissingPath(err: unknown): boolean {
  const code = errnoCode(err);
  return code === "ENOENT" || code === "ENOTDIR";
}

function lexicalGuard(raw: string, label: string): SafePathResult | null {
  if (raw.trim() === "") return fail("traversal", label);
  const classified = classifyUnsafePath(raw);
  if (classified !== null) return fail(classified, label);
  return null;
}

function rejectSymlinkTarget(resolved: string, label: string): SafePathResult | null {
  try {
    if (fs.lstatSync(resolved).isSymbolicLink()) return fail("symlink", label);
    return null;
  } catch (err: unknown) {
    if (isMissingPath(err)) return null;
    return fail("traversal", label);
  }
}

function inspectAncestor(current: string, label: string): SafePathResult | null {
  try {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) return classifyResolvedAncestor(current, label);
    if (!stat.isDirectory()) return fail("not-directory", label);
    return null;
  } catch (err: unknown) {
    if (isMissingPath(err)) return missingAncestorGuard(current, label);
    return fail("traversal", label);
  }
}

function classifyResolvedAncestor(current: string, label: string): SafePathResult | null {
  try {
    const real = fs.realpathSync(current);
    const classified = classifyUnsafePath(real);
    if (classified !== null) return fail(classified, label);
    return null;
  } catch {
    // intentional-fallback: a dangling or unreadable ancestor symlink is refused.
    return fail("symlink", label);
  }
}

function missingAncestorGuard(current: string, label: string): SafePathResult | null {
  const parent = path.dirname(current);
  if (parent === current) return null;
  try {
    const parentStat = fs.lstatSync(parent);
    if (parentStat.isFile()) return fail("not-directory", label);
  } catch (err: unknown) {
    if (!isMissingPath(err)) return fail("traversal", label);
  }
  return null;
}

function walkAncestors(resolved: string, label: string): SafePathResult | null {
  let current = path.dirname(resolved);
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    const refused = inspectAncestor(current, label);
    if (refused !== null) return refused;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return fail("traversal", label);
}

/**
 * Validate a local changelog or state path. Refuses vault/secret directories,
 * traversal, symlink targets, and file-as-parent paths on POSIX and Windows.
 */
export function assertSafeLocalPath(filePath: unknown, label: string): SafePathResult {
  if (typeof filePath !== "string") return fail("traversal", label);
  const lexical = lexicalGuard(filePath, label);
  if (lexical !== null) return lexical;
  if (isForeignWindowsPath(filePath)) return { ok: true, path: preserveNativeSeparators(filePath, filePath) };
  const resolved = path.resolve(filePath);
  const resolvedClass = classifyUnsafePath(resolved);
  if (resolvedClass !== null) return fail(resolvedClass, label);
  const symlink = rejectSymlinkTarget(resolved, label);
  if (symlink !== null) return symlink;
  const ancestors = walkAncestors(resolved, label);
  if (ancestors !== null) return ancestors;
  return { ok: true, path: preserveNativeSeparators(filePath, resolved) };
}
