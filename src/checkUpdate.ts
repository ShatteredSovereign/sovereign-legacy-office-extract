import { PACKAGE_VERSION } from "./feedback.js";
import type { CheckUpdateResult } from "./types.js";

const PACKAGE_NAME = "sovereign-legacy-office-extract";
const DEFAULT_REGISTRY_URL = `https://registry.npmjs.org/${PACKAGE_NAME}/latest`;

function parseSemver(version: string): readonly [number, number, number] | null {
  const clean = version.trim().replace(/^v/, "").split("-")[0] ?? "";
  const parts = clean.split(".");
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

export function isNewerVersion(latest: string, current: string): boolean {
  const l = parseSemver(latest);
  const c = parseSemver(current);
  if (l === null || c === null) return latest !== current;
  if (l[0] !== c[0]) return l[0] > c[0];
  if (l[1] !== c[1]) return l[1] > c[1];
  return l[2] > c[2];
}

export interface CheckUpdateOptions {
  readonly currentVersion?: string;
  readonly registryUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Manual-only npm registry update check. Never called automatically.
 */
export async function checkUpdate(options: CheckUpdateOptions = {}): Promise<CheckUpdateResult> {
  const currentVersion = options.currentVersion ?? PACKAGE_VERSION;
  const registryUrl = options.registryUrl ?? DEFAULT_REGISTRY_URL;
  const timeoutMs = options.timeoutMs ?? 5000;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  try {
    const response = await fetchFn(registryUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status === 404) {
      return {
        packageName: PACKAGE_NAME,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        status: "not-published",
        message: `${PACKAGE_NAME} is not yet published on npm (local version ${currentVersion}).`,
      };
    }
    if (!response.ok) {
      return {
        packageName: PACKAGE_NAME,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        status: "error",
        message: `Registry check failed with HTTP ${response.status}.`,
      };
    }
    const body = (await response.json()) as { version?: unknown };
    const latestVersion = typeof body.version === "string" ? body.version : null;
    if (latestVersion === null) {
      return {
        packageName: PACKAGE_NAME,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        status: "error",
        message: "Registry response did not include a valid version field.",
      };
    }
    const updateAvailable = isNewerVersion(latestVersion, currentVersion);
    return {
      packageName: PACKAGE_NAME,
      currentVersion,
      latestVersion,
      updateAvailable,
      status: updateAvailable ? "update-available" : "up-to-date",
      message: updateAvailable
        ? `Update available: ${currentVersion} -> ${latestVersion}. Run: npm install -g ${PACKAGE_NAME}@latest`
        : `${PACKAGE_NAME} is up to date (${currentVersion}).`,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      packageName: PACKAGE_NAME,
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      status: "error",
      message: `Could not reach npm registry: ${detail}`,
    };
  }
}
