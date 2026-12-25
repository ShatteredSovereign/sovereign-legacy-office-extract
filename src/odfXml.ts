/**
 * Bounded, zero-dependency XML tokenizer and entity decoder for OpenDocument files.
 *
 * @packageDocumentation
 */
/** One lexical token emitted by {@link tokenizeXml}. */
export interface XmlToken {
  readonly kind: "open" | "close" | "self" | "text";
  readonly name: string;
  readonly attrs: Map<string, string>;
  readonly text: string;
}

const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map<string, string>([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

function isValidCodePoint(cp: number): boolean {
  if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return false;
  return cp < 0xd800 || cp > 0xdfff;
}

function decodeNumericEntity(entity: string): string | null {
  const isHex = entity.startsWith("#x") || entity.startsWith("#X");
  const cp = Number.parseInt(isHex ? entity.slice(2) : entity.slice(1), isHex ? 16 : 10);
  return isValidCodePoint(cp) ? String.fromCodePoint(cp) : null;
}

/**
 * Rejects DOCTYPE / ENTITY declarations (XXE / billion-laughs protection).
 */
export function detectHostileXmlProlog(xml: string): string | null {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    return "ODF XML contains a DOCTYPE or ENTITY declaration (rejected for XXE/entity-expansion safety).";
  }
  return null;
}

/** Decode standard XML named and numeric character entities in a text run. */
export function decodeXmlEntities(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, ent: string) => {
    const named = NAMED_ENTITIES.get(ent);
    if (named !== undefined) return named;
    if (ent.startsWith("#")) return decodeNumericEntity(ent) ?? full;
    return full;
  });
}

function parseAttributes(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null = re.exec(raw);
  while (m !== null) {
    const key = m[1];
    if (key) attrs.set(key, decodeXmlEntities(m[2] ?? m[3] ?? ""));
    m = re.exec(raw);
  }
  return attrs;
}

function skipDelimited(xml: string, start: number, close: string): number {
  const end = xml.indexOf(close, start);
  return end < 0 ? xml.length : end + close.length;
}

function skipSpecialXml(xml: string, lt: number, tokens: XmlToken[]): number | null {
  if (xml.startsWith("<!--", lt)) return skipDelimited(xml, lt + 4, "-->");
  if (xml.startsWith("<?", lt)) return skipDelimited(xml, lt + 2, "?>");
  if (!xml.startsWith("<![CDATA[", lt)) return null;
  const end = xml.indexOf("]]>", lt + 9);
  const body = end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
  tokens.push({ kind: "text", name: "", attrs: new Map(), text: body });
  return end < 0 ? xml.length : end + 3;
}

function parseTagToken(tagBody: string): XmlToken {
  if (tagBody.startsWith("/")) {
    return { kind: "close", name: tagBody.slice(1).trim(), attrs: new Map(), text: "" };
  }
  const isSelf = tagBody.endsWith("/");
  const cleanBody = isSelf ? tagBody.slice(0, -1).trim() : tagBody;
  const spaceIdx = cleanBody.search(/\s/);
  const name = spaceIdx < 0 ? cleanBody : cleanBody.slice(0, spaceIdx);
  const attrRaw = spaceIdx < 0 ? "" : cleanBody.slice(spaceIdx + 1);
  return { kind: isSelf ? "self" : "open", name, attrs: parseAttributes(attrRaw), text: "" };
}

/** Tokenize XML text into bounded start/end tags and character data without external parsers. */
export function tokenizeXml(
  xml: string,
  maxDepth: number,
): { readonly tokens: XmlToken[]; readonly error?: string } {
  const tokens: XmlToken[] = [];
  let pos = 0;
  let depth = 0;

  while (pos < xml.length) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      tokens.push({ kind: "text", name: "", attrs: new Map(), text: decodeXmlEntities(xml.slice(pos)) });
      break;
    }
    if (lt > pos) {
      tokens.push({ kind: "text", name: "", attrs: new Map(), text: decodeXmlEntities(xml.slice(pos, lt)) });
    }
    const skipped = skipSpecialXml(xml, lt, tokens);
    if (skipped !== null) {
      pos = skipped;
      continue;
    }
    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) break;
    const tagBody = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (tagBody.length === 0 || tagBody.startsWith("!")) continue;
    const tok = parseTagToken(tagBody);
    if (tok.kind === "close") depth = Math.max(0, depth - 1);
    else if (tok.kind === "open" && ++depth > maxDepth) {
      return { tokens: [], error: `XML nesting depth exceeded limit (${maxDepth}).` };
    }
    tokens.push(tok);
  }
  return { tokens };
}

