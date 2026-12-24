import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { extractBuffer } from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function encodeUtf16Le(str) {
  const out = new Uint8Array(str.length * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < str.length; i++) v.setUint16(i * 2, str.charCodeAt(i), true);
  return out;
}

function concat(parts) {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

function buildOle2(streams, fatCycle = false) {
  const sectorSize = 512;
  const entries = [{ name: "Root Entry", type: 5, start: 0xfffffffe, size: 0 }];
  const dataSectors = [];
  const fatNext = new Map();
  let nextSector = 2;

  for (const [name, data] of Object.entries(streams)) {
    const count = Math.max(1, Math.ceil(data.length / sectorSize));
    const start = nextSector;
    for (let i = 0; i < count; i++) {
      const sec = new Uint8Array(sectorSize);
      sec.set(data.subarray(i * sectorSize, Math.min(data.length, (i + 1) * sectorSize)));
      dataSectors.push(sec);
      fatNext.set(start + i, i + 1 < count ? start + i + 1 : 0xfffffffe);
      nextSector++;
    }
    entries.push({ name, type: 2, start, size: data.length });
  }

  const out = new Uint8Array((3 + dataSectors.length) * sectorSize);
  const v = new DataView(out.buffer);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  v.setUint16(24, 0x003e, true);
  v.setUint16(26, 0x0003, true);
  v.setUint16(28, 0xfffe, true);
  v.setUint16(30, 9, true);
  v.setUint16(32, 6, true);
  v.setUint32(44, 1, true);
  v.setUint32(48, 1, true);
  v.setUint32(56, 4096, true);
  v.setUint32(60, 0xfffffffe, true);
  v.setUint32(68, 0xfffffffe, true);
  v.setUint32(76, 0, true);
  for (let i = 1; i < 109; i++) v.setUint32(76 + i * 4, 0xffffffff, true);

  for (let i = 0; i < 128; i++) v.setUint32(sectorSize + i * 4, 0xffffffff, true);
  v.setUint32(sectorSize, 0xfffffffd, true);
  v.setUint32(sectorSize + 4, fatCycle ? 1 : 0xfffffffe, true);
  for (const [sid, nxt] of fatNext.entries()) v.setUint32(sectorSize + sid * 4, nxt, true);

  for (let i = 0; i < Math.min(entries.length, 4); i++) {
    const e = entries[i];
    const base = 2 * sectorSize + i * 128;
    const nb = encodeUtf16Le(e.name);
    out.set(nb.subarray(0, 62), base);
    v.setUint16(base + 64, Math.min(nb.length + 2, 64), true);
    out[base + 66] = e.type;
    v.setUint32(base + 116, e.start, true);
    v.setUint32(base + 120, e.size, true);
  }
  for (let i = 0; i < dataSectors.length; i++) out.set(dataSectors[i], (3 + i) * sectorSize);
  return out;
}

function buildDoc(text, { encrypted = false, damaged = false } = {}) {
  const textOff = 0x200;
  const tb = Uint8Array.from([...text].map((c) => c.charCodeAt(0) & 0xff));
  const wd = new Uint8Array(textOff + tb.length + 32);
  const wv = new DataView(wd.buffer);
  wv.setUint16(0, 0xa5ec, true);
  wv.setUint16(10, encrypted ? 0x0100 : 0, true);
  wv.setUint16(32, 14, true);
  wv.setUint16(62, 22, true);
  wv.setUint32(76, text.length, true);
  wv.setUint16(152, 93, true);
  wd.set(tb, textOff);

  const clx = new Uint8Array(21);
  if (damaged) {
    clx.fill(0xff);
  } else {
    const cv = new DataView(clx.buffer);
    clx[0] = 0x02;
    cv.setUint32(1, 16, true);
    cv.setUint32(5, 0, true);
    cv.setUint32(9, text.length, true);
    cv.setUint32(15, ((textOff << 1) | 0x40000000) >>> 0, true);
  }
  wv.setUint32(418, 0, true);
  wv.setUint32(422, clx.length, true);
  return buildOle2({ WordDocument: wd, "0Table": clx });
}

function biffRec(op, payload) {
  const out = new Uint8Array(4 + payload.length);
  const v = new DataView(out.buffer);
  v.setUint16(0, op, true);
  v.setUint16(2, payload.length, true);
  out.set(payload, 4);
  return out;
}

function buildXls(n, encrypted = false) {
  const bof = biffRec(0x0809, new Uint8Array(16));
  const eof = biffRec(0x000a, new Uint8Array(0));
  const bs = new Uint8Array(14);
  bs[6] = 6; bs.set(new TextEncoder().encode("Sheet1"), 8);
  const extras = encrypted ? [biffRec(0x002f, new Uint8Array(8))] : [];
  const prefix = concat([bof, ...extras, biffRec(0x0085, bs), eof]);
  new DataView(bs.buffer).setUint32(0, prefix.length, true);
  const globals = concat([bof, ...extras, biffRec(0x0085, bs), eof]);
  const numP = new Uint8Array(14);
  const nv = new DataView(numP.buffer);
  nv.setUint16(0, 0, true); nv.setUint16(2, 0, true); nv.setFloat64(6, 1000 + n, true);
  const sheet = concat([bof, biffRec(0x0203, numP), eof]);
  return buildOle2({ Workbook: concat([globals, sheet]) });
}

function buildPpt(slideText) {
  const tb = encodeUtf16Le(slideText);
  const atom = new Uint8Array(8 + tb.length);
  const av = new DataView(atom.buffer);
  av.setUint16(0, 0, true); av.setUint16(2, 0x0fa0, true); av.setUint32(4, tb.length, true);
  atom.set(tb, 8);
  const cont = new Uint8Array(8 + atom.length);
  const cv = new DataView(cont.buffer);
  cv.setUint16(0, 0x0f, true); cv.setUint16(2, 0x03ee, true); cv.setUint32(4, atom.length, true);
  cont.set(atom, 8);
  return buildOle2({ "PowerPoint Document": cont });
}

function buildZip(entries) {
  const locals = [];
  const cds = [];
  let off = 0;
  const enc = new TextEncoder();
  for (const e of entries) {
    const nb = enc.encode(e.name);
    const payload = e.compress ? deflateRawSync(e.data) : e.data;
    const method = e.compress ? 8 : 0;
    const lfh = new Uint8Array(30 + nb.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, method, true);
    lv.setUint32(18, payload.length, true); lv.setUint32(22, e.data.length, true); lv.setUint16(26, nb.length, true);
    lfh.set(nb, 30);
    const cd = new Uint8Array(46 + nb.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(10, method, true);
    cv.setUint32(20, payload.length, true); cv.setUint32(24, e.data.length, true); cv.setUint16(28, nb.length, true); cv.setUint32(42, off, true);
    cd.set(nb, 46);
    locals.push(lfh, payload);
    cds.push(cd);
    off += lfh.length + payload.length;
  }
  const cdAll = concat(cds);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdAll.length, true); ev.setUint32(16, off, true);
  return concat([...locals, cdAll, eocd]);
}

function buildOdf(mime, xml) {
  const enc = new TextEncoder();
  return buildZip([
    { name: "mimetype", data: enc.encode(mime) },
    { name: "content.xml", data: enc.encode(xml), compress: true },
    { name: "META-INF/manifest.xml", data: enc.encode("<manifest:manifest/>"), compress: true },
  ]);
}

const rng = mulberry32(20261224);
const enc = new TextEncoder();
const corpus = [];

// 1,800 deterministic files: 1,050 genuine across 7 formats + 750 hostile/mismatch across 8 classes
for (let i = 0; i < 150; i++) corpus.push({ kind: "valid-doc", buf: buildDoc(`Audit memorandum #${i} Q4 reconciliation`) });
for (let i = 0; i < 150; i++) corpus.push({ kind: "valid-xls", buf: buildXls(i) });
for (let i = 0; i < 150; i++) corpus.push({ kind: "valid-ppt", buf: buildPpt(`Board Review Slide ${i} - Operating Margin`) });
for (let i = 0; i < 150; i++) corpus.push({ kind: "valid-rtf", buf: enc.encode(`{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Invoice #${i} \\'80${100 + i}\\par Paid}`) });
for (let i = 0; i < 150; i++) corpus.push({ kind: "valid-odt", buf: buildOdf("application/vnd.oasis.opendocument.text", `<office:document-content><text:p>ODT Policy #${i}</text:p></office:document-content>`) });
for (let i = 0; i < 150; i++) corpus.push({ kind: "valid-ods", buf: buildOdf("application/vnd.oasis.opendocument.spreadsheet", `<office:document-content><table:table table:name="GL"><table:table-row><table:table-cell><text:p>Row ${i}</text:p></table:table-cell></table:table-row></table:table></office:document-content>`) });
for (let i = 0; i < 150; i++) corpus.push({ kind: "valid-odp", buf: buildOdf("application/vnd.oasis.opendocument.presentation", `<office:document-content><draw:page><text:p>Deck ${i}</text:p></draw:page></office:document-content>`) });

for (let i = 0; i < 100; i++) corpus.push({ kind: "damaged-doc-partial", buf: buildDoc(`Damaged piece table record ${i}`, { damaged: true }) });
for (let i = 0; i < 100; i++) corpus.push({ kind: "encrypted-office", buf: i % 2 === 0 ? buildDoc("Secret", { encrypted: true }) : buildXls(i, true) });
for (let i = 0; i < 100; i++) corpus.push({ kind: "ole2-fat-cycle", buf: buildOle2({ WordDocument: new Uint8Array(512) }, true) });
for (let i = 0; i < 100; i++) corpus.push({ kind: "rtf-brace-bomb", buf: enc.encode("{\\rtf1" + "{".repeat(220) + "x" + "}".repeat(220) + "}") });
for (let i = 0; i < 100; i++) corpus.push({ kind: "ods-billion-cell-bomb", buf: buildOdf("application/vnd.oasis.opendocument.spreadsheet", '<office:document-content><table:table table:name="B"><table:table-row><table:table-cell table:number-columns-repeated="1000000000"><text:p>X</text:p></table:table-cell></table:table-row></table:table></office:document-content>') });
for (let i = 0; i < 100; i++) corpus.push({ kind: "odf-xxe-entity-bomb", buf: buildOdf("application/vnd.oasis.opendocument.text", '<!DOCTYPE x [<!ENTITY lol "boom">]><office:document-content><text:p>&lol;</text:p></office:document-content>') });
for (let i = 0; i < 75; i++) corpus.push({ kind: "odf-zip-bomb", buf: buildZip([{ name: "mimetype", data: enc.encode("application/vnd.oasis.opendocument.text") }, { name: "content.xml", data: new Uint8Array(250_000).fill(0x41), compress: true }]) });
for (let i = 0; i < 75; i++) corpus.push({ kind: "disguised-ooxml-pdf", buf: i % 2 === 0 ? buildZip([{ name: "[Content_Types].xml", data: enc.encode("<Types/>") }, { name: "word/document.xml", data: enc.encode("<w:document/>") }]) : enc.encode("%PDF-1.7\n%EOF") });

// Deterministic shuffle
for (let i = corpus.length - 1; i > 0; i--) {
  const j = Math.floor(rng() * (i + 1));
  const tmp = corpus[i];
  corpus[i] = corpus[j];
  corpus[j] = tmp;
}

const latencies = [];
const counts = { extracted: 0, partial: 0, encrypted: 0, rejected: 0, unsupported: 0, crashes: 0 };
const byKind = new Map();
let peakRss = process.memoryUsage().rss;

const t0 = performance.now();
for (const item of corpus) {
  const s = performance.now();
  try {
    const res = extractBuffer(item.buf);
    const dt = performance.now() - s;
    latencies.push(dt);
    counts[res.status] = (counts[res.status] ?? 0) + 1;
    const prev = byKind.get(item.kind) ?? { total: 0, status: res.status };
    prev.total++;
    prev.status = res.status;
    byKind.set(item.kind, prev);
  } catch {
    counts.crashes++;
  }
  const rss = process.memoryUsage().rss;
  if (rss > peakRss) peakRss = rss;
}
const totalMs = performance.now() - t0;

latencies.sort((a, b) => a - b);
const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] ?? 0;
const throughput = Math.round((corpus.length / totalMs) * 1000);
const peakRssMb = (peakRss / (1024 * 1024)).toFixed(1);

const summary = {
  totalFiles: corpus.length,
  totalMs: Number(totalMs.toFixed(1)),
  throughputFilesPerSec: throughput,
  p50Ms: Number(pct(50).toFixed(3)),
  p95Ms: Number(pct(95).toFixed(3)),
  p99Ms: Number(pct(99).toFixed(3)),
  peakRssMb: Number(peakRssMb),
  counts,
};

console.log(JSON.stringify(summary, null, 2));

const rows = [...byKind.entries()]
  .sort((a, b) => a[0].localeCompare(b[0]))
  .map(([kind, info]) => `| \`${kind}\` | ${info.total} | \`${info.status}\` |`)
  .join("\n");

const report = [
  "# Benchmark & Hostile Stress-Test Report",
  "",
  "Reproducible seeded benchmark (`seed = 20261224`) exercising **" + corpus.length.toLocaleString() + "** synthetic genuine and hostile legacy Office (`.doc`, `.xls`, `.ppt`), `.rtf`, and OpenDocument (`.odt`, `.ods`, `.odp`) buffers.",
  "",
  "## Reproduce",
  "",
  "```sh",
  "npm run build",
  "npm run benchmark",
  "```",
  "",
  "## Headline Results",
  "",
  "- **Environment**: Node " + process.version + " on " + process.platform + " (" + process.arch + ")",
  "- **Corpus**: " + corpus.length.toLocaleString() + " files (1,050 genuine across 7 formats + 750 hostile/mismatch across 8 classes)",
  "- **Total wall time**: " + summary.totalMs + " ms (**" + summary.throughputFilesPerSec.toLocaleString() + " files/sec**)",
  "- **Per-file latency**: p50 " + summary.p50Ms + " ms | p95 " + summary.p95Ms + " ms | p99 " + summary.p99Ms + " ms",
  "- **Peak RSS**: " + summary.peakRssMb + " MiB",
  "- **Unhandled crashes**: **" + counts.crashes + "**",
  "",
  "## Outcome Breakdown",
  "",
  "| Status | Count |",
  "| --- | ---: |",
  "| `extracted` | " + counts.extracted + " |",
  "| `partial` (damaged CLX fallback, `reviewRequired: true`) | " + counts.partial + " |",
  "| `encrypted` (FIB `fEncrypted`, BIFF `FILEPASS`) | " + counts.encrypted + " |",
  "| `rejected` (FAT cycle, RTF brace bomb, ODS billion-cell bomb, XXE/entity bomb, ZIP bomb) | " + counts.rejected + " |",
  "| `unsupported` (disguised OOXML/PDF -> stderr cross-hints) | " + counts.unsupported + " |",
  "| Unhandled exceptions | " + counts.crashes + " |",
  "",
  "## Corpus Categories",
  "",
  "| Category | Files | Observed Status |",
  "| --- | ---: | --- |",
  rows,
  "",
  "## Known Limits",
  "",
  "- Word 95 (`.doc`), Excel BIFF5 (`.xls`), and password-encrypted Office/ODF containers are intentionally not decrypted or reconstructed beyond documented safe handling (`encrypted` or bounded `partial` fallback with `reviewRequired: true`).",
  "- Embedded macros, OLE objects, images, and charts are intentionally not executed or OCR'd.",
  "",
].join("\n");

fs.writeFileSync(path.join(ROOT, "docs", "BENCHMARK.md"), report, "utf8");
console.log("Wrote docs/BENCHMARK.md");
