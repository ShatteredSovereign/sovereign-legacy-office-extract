/**
 * Shared CLI flag parsing helpers. Unknown flags and missing values fail closed.
 *
 * @packageDocumentation
 */

/** True when a token is an option rather than a positional path. */
export function isOptionToken(token: string): boolean {
  return token.startsWith("-") && token !== "-";
}

/** True when a value token is missing or looks like another flag. */
export function isMissingFlagValue(value: string | undefined): boolean {
  if (value === undefined || value === "-") return true;
  return value.startsWith("-") && !/^-\d/.test(value);
}

/** Read `--flag value` or `--flag=value`. */
export function readFlagValue(args: readonly string[], index: number, flag: string): { value?: string; nextIndex: number; error?: string } {
  const arg = args[index] ?? "";
  if (arg.startsWith(`${flag}=`)) {
    const value = arg.slice(flag.length + 1);
    if (value === "") return { nextIndex: index, error: `${flag} requires a value.` };
    return { value, nextIndex: index };
  }
  const value = args[index + 1];
  if (isMissingFlagValue(value) || value === undefined) return { nextIndex: index, error: `${flag} requires a value.` };
  return { value, nextIndex: index + 1 };
}

function isKnownFlag(arg: string, boolFlags: ReadonlySet<string>, valueFlags: ReadonlySet<string>): boolean {
  if (boolFlags.has(arg) || valueFlags.has(arg)) return true;
  const eq = arg.indexOf("=");
  return eq > 0 && valueFlags.has(arg.slice(0, eq));
}

/** Return the first unknown option token, skipping values of known value flags. */
export function findUnknownFlag(
  args: readonly string[],
  boolFlags: ReadonlySet<string>,
  valueFlags: ReadonlySet<string>,
): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (!isOptionToken(arg)) continue;
    if (!isKnownFlag(arg, boolFlags, valueFlags)) return arg;
    if (valueFlags.has(arg)) i++;
  }
  return undefined;
}
