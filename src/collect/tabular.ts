// 은행·카드사에서 내려받은 표 파일(CSV, .xlsx, 엑셀 이름의 HTML 표)을 글자 칸의 줄들로 바꾼다.
// 새 의존성 없이 읽는다. 사용자가 올린 파일은 믿을 수 없는 입력이므로 크기, 줄 수, 압축을 푼 크기를 제한한다.
import { inflateRawSync } from "node:zlib";

export type TableFormat = "csv" | "xlsx" | "html";
export type Table = { format: TableFormat; rows: string[][]; truncated: boolean };

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_ROWS = 20_000;
export const MAX_COLS = 60;
const MAX_CELL_CHARS = 400;
// .xlsx 안의 파일 하나와 읽는 파일 전체를 풀었을 때의 한도 (압축 폭탄 방지).
const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_UNZIPPED_BYTES = 64 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2_000;

const LEGACY_XLS = "옛 엑셀 형식(.xls)이나 암호가 걸린 엑셀 파일은 읽지 못합니다. 엑셀에서 열어 ‘다른 이름으로 저장’으로 .xlsx나 CSV로 바꿔서 올려 주세요.";
const UNSUPPORTED = "읽을 수 없는 형식입니다. 엑셀(.xlsx)이나 CSV로 저장한 거래내역 파일을 올려 주세요.";
const BROKEN_XLSX = "엑셀 파일이 깨져 있어 읽지 못했습니다. 다시 내려받거나 CSV로 저장해서 올려 주세요.";
const TOO_BIG_INSIDE = "압축을 풀면 너무 커지는 파일이라 읽지 않았습니다. 기간을 나눠서 내려받아 주세요.";

const startsWith = (data: Buffer, bytes: number[]) => bytes.every((b, i) => data[i] === b);

/** 파일 이름이 아니라 내용으로 형식을 가려 표로 읽는다. */
export function parseTabular(data: Buffer): Table {
  if (!data.length) throw new Error("빈 파일입니다.");
  if (data.length > MAX_FILE_BYTES) throw new Error("파일이 너무 큽니다. 10MB까지 가져올 수 있어요. 기간을 나눠서 내려받아 주세요.");
  if (startsWith(data, [0xd0, 0xcf, 0x11, 0xe0])) throw new Error(LEGACY_XLS);
  if (startsWith(data, [0x50, 0x4b, 0x03, 0x04])) return finish("xlsx", readXlsx(data));
  if (startsWith(data, [0x25, 0x50, 0x44, 0x46])) throw new Error("PDF는 읽지 못합니다. 거래내역을 엑셀이나 CSV로 내려받아 주세요.");
  const text = decodeText(data);
  if (text.includes("\u0000")) throw new Error(UNSUPPORTED);
  if (/<table[\s>]/i.test(text)) return finish("html", readHtmlTable(text));
  return finish("csv", readCsv(text));
}

const cleanCell = (cell: string) => cell.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ").trim().slice(0, MAX_CELL_CHARS);

function finish(format: TableFormat, raw: string[][]): Table {
  let truncated = false;
  const rows: string[][] = [];
  for (const source of raw) {
    if (rows.length >= MAX_ROWS) { truncated = true; break; }
    const row = source.slice(0, MAX_COLS).map(cleanCell);
    while (row.length && !row[row.length - 1]) row.pop();
    rows.push(row);
  }
  while (rows.length && !rows[rows.length - 1].length) rows.pop();
  if (!rows.length) throw new Error("파일에서 표를 찾지 못했습니다. 거래내역이 들어 있는 파일인지 확인해 주세요.");
  return { format, rows, truncated };
}

// ── 글자 인코딩 ───────────────────────────────────────────────────────────
/** BOM이 있으면 그대로, 없으면 UTF-8로 엄격히 읽어 보고 안 되면 한글 완성형(EUC-KR·CP949)으로 읽는다. */
export function decodeText(data: Buffer): string {
  if (startsWith(data, [0xef, 0xbb, 0xbf])) return new TextDecoder("utf-8").decode(data.subarray(3));
  if (startsWith(data, [0xff, 0xfe])) return new TextDecoder("utf-16le").decode(data.subarray(2));
  if (startsWith(data, [0xfe, 0xff])) return new TextDecoder("utf-16be").decode(data.subarray(2));
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { /* UTF-8이 아니다 */ }
  // HTML 표는 meta에 적힌 인코딩을 따른다. 적혀 있지 않거나 한글 인코딩이면 CP949로 읽는다.
  const declared = data.subarray(0, 4096).toString("latin1").match(/charset\s*=\s*["']?\s*([\w-]+)/i)?.[1]?.toLowerCase();
  if (declared && !/^(euc-?kr|ks_?c_?5601(-1987)?|cp949|ms949|(x-)?windows-949|uhc|korean|utf-?8)$/.test(declared)) {
    try { return new TextDecoder(declared).decode(data); } catch { /* 모르는 이름이면 한글로 읽는다 */ }
  }
  return decodeKorean(data);
}

const eucKr = new TextDecoder("euc-kr");
let uhcTable: Map<number, string> | null = null;
// CP949가 EUC-KR에 더한 글자 칸의 둘째 바이트 범위.
const uhcTrail = (lead: number, trail: number) =>
  (trail >= 0x41 && trail <= 0x5a) || (trail >= 0x61 && trail <= 0x7a) || (trail >= 0x81 && trail <= (lead <= 0xa0 ? 0xfe : 0xa0));

/**
 * CP949 확장 글자표. 내장 해독기는 완성형 2,350자만 알기 때문에 "똠" 같은 나머지 8,822자를 직접 채운다.
 * 확장 영역에는 완성형에 없는 한글이 유니코드 순서대로 놓여 있으므로 표를 계산해서 만든다.
 */
function uhc(): Map<number, string> {
  if (uhcTable) return uhcTable;
  const standard = new Set<string>();
  for (let lead = 0xb0; lead <= 0xc8; lead++) {
    for (let trail = 0xa1; trail <= 0xfe; trail++) standard.add(eucKr.decode(Buffer.from([lead, trail])));
  }
  const rest: string[] = [];
  for (let code = 0xac00; code <= 0xd7a3; code++) {
    const ch = String.fromCharCode(code);
    if (!standard.has(ch)) rest.push(ch);
  }
  const table = new Map<number, string>();
  let next = 0;
  for (let lead = 0x81; lead <= 0xc6 && next < rest.length; lead++) {
    for (let trail = 0x41; trail <= 0xfe && next < rest.length; trail++) {
      if (uhcTrail(lead, trail)) table.set((lead << 8) | trail, rest[next++]);
    }
  }
  return (uhcTable = table);
}

function decodeKorean(data: Buffer): string {
  let out = "";
  let from = 0;
  const flush = (to: number) => { if (to > from) out += eucKr.decode(data.subarray(from, to)); };
  for (let i = 0; i < data.length; i++) {
    const lead = data[i];
    if (lead < 0x80) continue;
    const trail = data[i + 1] ?? 0;
    if (lead >= 0xa1 && lead <= 0xfe && trail >= 0xa1 && trail <= 0xfe) { i++; continue; }
    flush(i);
    const extended = lead >= 0x81 && lead <= 0xc6 && uhcTrail(lead, trail) ? uhc().get((lead << 8) | trail) : undefined;
    out += extended ?? "�";
    if (extended) i++;
    from = i + 1;
  }
  flush(data.length);
  return out;
}

// ── CSV · TSV ─────────────────────────────────────────────────────────────
function pickDelimiter(text: string): string {
  const lines = text.slice(0, 20_000).split(/\r\n|\n|\r/).filter((line) => line.trim()).slice(0, 30);
  let best = ",", bestCount = 0;
  for (const candidate of [",", "\t", ";", "|"]) {
    let count = 0;
    for (const line of lines) {
      let quoted = false;
      for (const ch of line) {
        if (ch === '"') quoted = !quoted;
        else if (ch === candidate && !quoted) count++;
      }
    }
    if (count > bestCount) { best = candidate; bestCount = count; }
  }
  return best;
}

function readCsv(text: string): string[][] {
  const delimiter = pickDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
      continue;
    }
    // 칸의 맨 앞에서 여는 따옴표만 따옴표로 본다. 엑셀이 숫자를 글자로 지키려고 쓰는 ="…" 도 같다.
    if (ch === '"' && (cell.trim() === "" || cell === "=")) { quoted = true; cell = ""; }
    else if (ch === delimiter) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      if (rows.length > MAX_ROWS) return rows;
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// ── HTML 표 (은행이 .xls 이름으로 내려 주는 웹 표) ────────────────────────
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", ndash: "–", mdash: "—" };
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (body[0] !== "#") return NAMED[body.toLowerCase()] ?? whole;
    const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : Number(body.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/**
 * 태그를 앞에서부터 차례로 찾아 넘긴다. 정규식으로 여닫는 짝을 찾지 않으므로, 닫히지 않은 태그가 잔뜩 든 파일에도 길이에 비례하는 시간만 쓴다.
 * name은 소문자이고(닫는 태그는 "/td"), 이름 앞의 접두사(x:)는 뗀다. text는 앞 태그와 이 태그 사이의 글이다. true를 돌려주면 멈춘다.
 */
function scanTags(source: string, visit: (name: string, attrs: string, text: string) => boolean | void): void {
  let from = 0;
  let text = "";
  for (;;) {
    const open = source.indexOf("<", from);
    if (open < 0) return;
    text += source.slice(from, open);
    if (source.startsWith("<!--", open)) {
      const close = source.indexOf("-->", open + 4);
      if (close < 0) return;
      from = close + 3;
      continue;
    }
    const close = source.indexOf(">", open + 1);
    if (close < 0) return;
    const closing = source.charCodeAt(open + 1) === 47;
    let end = open + (closing ? 2 : 1);
    const start = end;
    while (end < close) {
      const code = source.charCodeAt(end);
      if (code <= 32 || code === 47) break;
      end++;
    }
    const name = source.slice(start, end);
    const local = name.slice(name.indexOf(":") + 1).toLowerCase();
    if (visit(closing ? `/${local}` : local, source.slice(end, close), text)) return;
    text = "";
    from = close + 1;
  }
}

function readHtmlTable(html: string): string[][] {
  const rows: string[][] = [];
  const state: { row: string[] | null; cell: { text: string; span: number } | null; skip: string } = { row: null, cell: null, skip: "" };
  const endCell = () => {
    const { row, cell } = state;
    state.cell = null;
    if (!row || !cell) return;
    row.push(decodeEntities(cell.text));
    // 합친 칸은 뒤를 빈 칸으로 채워 아래 줄과 열 자리를 맞춘다.
    for (let i = 1; i < cell.span && row.length < MAX_COLS; i++) row.push("");
  };
  const endRow = () => {
    endCell();
    if (state.row?.length) rows.push(state.row);
    state.row = null;
  };
  scanTags(html, (name, attrs, text) => {
    // 스크립트와 스타일 안의 글은 표가 아니다.
    if (state.skip) { if (name === state.skip) state.skip = ""; return; }
    if (state.cell) state.cell.text += text;
    if (name === "script" || name === "style") state.skip = `/${name}`;
    else if (name === "tr") { endRow(); state.row = []; }
    else if (name === "/tr" || name === "/table") endRow();
    else if (name === "td" || name === "th") {
      endCell();
      state.row ??= [];
      state.cell = { text: "", span: Math.min(MAX_COLS, Number(attrs.match(/\bcolspan\s*=\s*["']?(\d{1,3})/i)?.[1] ?? 1)) };
      if (attrs.endsWith("/")) endCell();
    } else if (name === "/td" || name === "/th") endCell();
    else if (name === "br" && state.cell) state.cell.text += " ";
    return rows.length > MAX_ROWS;
  });
  endRow(); // 닫는 태그 없이 끝난 줄
  return rows;
}

// ── .xlsx (zip 안의 XML) ──────────────────────────────────────────────────
type ZipEntry = { method: number; compressedSize: number; size: number; offset: number };

/** zip의 중앙 목록을 읽는다. 내용은 아직 풀지 않는다. */
function zipEntries(data: Buffer): Map<string, ZipEntry> {
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i--) {
    if (data.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error(BROKEN_XLSX);
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  if (count > MAX_ZIP_ENTRIES || at === 0xffffffff) throw new Error(TOO_BIG_INSIDE);
  const entries = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) throw new Error(BROKEN_XLSX);
    if (data.readUInt16LE(at + 8) & 1) throw new Error(LEGACY_XLS);
    const nameLength = data.readUInt16LE(at + 28);
    entries.set(data.toString("utf8", at + 46, at + 46 + nameLength), {
      method: data.readUInt16LE(at + 10), compressedSize: data.readUInt32LE(at + 20), size: data.readUInt32LE(at + 24), offset: data.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
  }
  return entries;
}

/** 파일 하나를 푼다. 적힌 크기가 한도를 넘거나, 실제로 풀리는 양이 적힌 크기보다 크면 멈춘다. */
function unzip(data: Buffer, entry: ZipEntry, budget: { left: number }): Buffer {
  if (entry.size > MAX_ENTRY_BYTES || entry.size > budget.left) throw new Error(TOO_BIG_INSIDE);
  const at = entry.offset;
  if (at + 30 > data.length || data.readUInt32LE(at) !== 0x04034b50) throw new Error(BROKEN_XLSX);
  const start = at + 30 + data.readUInt16LE(at + 26) + data.readUInt16LE(at + 28);
  const packed = data.subarray(start, start + entry.compressedSize);
  if (packed.length !== entry.compressedSize) throw new Error(BROKEN_XLSX);
  let out: Buffer;
  if (entry.method === 0) out = packed;
  else if (entry.method === 8) {
    try {
      out = inflateRawSync(packed, { maxOutputLength: Math.max(1, entry.size) });
    } catch (error) {
      throw new Error((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" ? TOO_BIG_INSIDE : BROKEN_XLSX);
    }
  } else throw new Error(BROKEN_XLSX);
  if (out.length > entry.size) throw new Error(TOO_BIG_INSIDE);
  budget.left -= out.length;
  return out;
}

const decodeXml = (text: string) => decodeEntities(text).replace(/_x000[dD]_/g, "");
const attributePatterns = new Map<string, RegExp>();
function attribute(attrs: string, name: string): string | undefined {
  let pattern = attributePatterns.get(name);
  if (!pattern) attributePatterns.set(name, (pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)));
  const found = attrs.match(pattern);
  return found ? (found[1] ?? found[2]) : undefined;
}

type DateKind = "date" | "time" | "datetime";

function dateKind(id: number, code: string | undefined): DateKind | null {
  if (code === undefined) {
    // 엑셀에 내장된 서식 번호. 27~36, 50~58은 한국어 같은 지역 날짜 서식이다.
    if ((id >= 14 && id <= 17) || (id >= 27 && id <= 31) || (id >= 34 && id <= 36) || (id >= 50 && id <= 58)) return "date";
    if ((id >= 18 && id <= 21) || id === 32 || id === 33 || (id >= 45 && id <= 47)) return "time";
    return id === 22 ? "datetime" : null;
  }
  const short = code.slice(0, 200);
  if (/\[(h+|m+|s+)\]/i.test(short)) return "time";
  const bare = short.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "").replace(/[_*]./g, "");
  const time = /[hs]/i.test(bare);
  const date = /[yd]/i.test(bare) || (!time && /m/i.test(bare));
  return date && time ? "datetime" : date ? "date" : time ? "time" : null;
}

/** 칸 서식 번호 → 날짜 종류. 날짜 서식이 아닌 칸은 들어 있지 않다. */
function dateStyles(styles: string): Map<number, DateKind> {
  const custom = new Map<number, string>();
  const formats: number[] = [];
  let inCellXfs = false;
  scanTags(styles, (name, attrs) => {
    if (name === "numfmt") custom.set(Number(attribute(attrs, "numFmtId")), decodeXml(attribute(attrs, "formatCode") ?? ""));
    else if (name === "cellxfs") inCellXfs = !attrs.endsWith("/");
    else if (name === "/cellxfs") inCellXfs = false;
    else if (name === "xf" && inCellXfs) formats.push(Number(attribute(attrs, "numFmtId") ?? 0));
  });
  // 같은 서식 번호는 한 번만 판단한다.
  const kinds = new Map<number, DateKind | null>();
  const out = new Map<number, DateKind>();
  formats.forEach((id, index) => {
    if (!kinds.has(id)) kinds.set(id, dateKind(id, custom.get(id)));
    const kind = kinds.get(id);
    if (kind) out.set(index, kind);
  });
  return out;
}

/** 공유 문자열 표. 글자 조각(<t>)을 이어 붙이고, 한자·일본어 읽는 법(<rPh>)은 뺀다. */
function sharedStrings(xml: string): string[] {
  const out: string[] = [];
  const state: { text: string | null; phonetic: boolean } = { text: null, phonetic: false };
  scanTags(xml, (name, attrs, text) => {
    if (name === "si") { if (attrs.endsWith("/")) out.push(""); else state.text = ""; }
    else if (name === "rph") state.phonetic = !attrs.endsWith("/");
    else if (name === "/rph") state.phonetic = false;
    else if (name === "/t" && state.text !== null && !state.phonetic) state.text += text;
    else if (name === "/si" && state.text !== null) { out.push(decodeXml(state.text)); state.text = null; }
  });
  return out;
}

const two = (n: number) => String(n).padStart(2, "0");

/**
 * 엑셀 날짜 번호를 "YYYY-MM-DD", "YYYY-MM-DD HH:MM:SS", "HH:MM:SS" 가운데 하나로 바꾼다.
 * 1900 날짜 체계는 없는 날(1900-02-29)을 60번으로 세므로 그 뒤는 하루를 당긴다.
 */
export function excelSerialToText(serial: number, kind: DateKind = "date", date1904 = false): string {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return String(serial);
  const seconds = Math.round(serial * 86_400);
  const days = Math.floor(seconds / 86_400);
  const rest = seconds - days * 86_400;
  const time = `${two(Math.floor(rest / 3600))}:${two(Math.floor(rest / 60) % 60)}:${two(rest % 60)}`;
  if (kind === "time" && days === 0) return time;
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, days < 60 ? 31 : 30);
  const date = new Date(base + days * 86_400_000).toISOString().slice(0, 10);
  return rest || kind !== "date" ? `${date} ${time}` : date;
}

/** "B12" 같은 칸 주소의 열 번호(0부터). */
function columnOf(reference: string): number {
  let column = 0;
  for (let i = 0; i < reference.length; i++) {
    const code = reference.charCodeAt(i) & ~0x20;
    if (code < 65 || code > 90) break;
    column = column * 26 + (code - 64);
  }
  return column - 1;
}

function readXlsx(data: Buffer): string[][] {
  const entries = zipEntries(data);
  const budget = { left: MAX_UNZIPPED_BYTES };
  const read = (path: string) => {
    const entry = entries.get(path);
    return entry ? unzip(data, entry, budget).toString("utf8") : null;
  };
  const workbook = read("xl/workbook.xml");
  if (workbook === null) throw new Error(UNSUPPORTED);

  // 첫 시트의 파일 위치는 통합 문서의 관계 파일에 있다. 없으면 흔한 이름으로 찾는다.
  const book: { date1904: boolean; relationId?: string; sheetSeen: boolean } = { date1904: false, sheetSeen: false };
  scanTags(workbook, (name, attrs) => {
    if (name === "workbookpr") book.date1904 = /^(1|true)$/.test(attribute(attrs, "date1904") ?? "");
    else if (name === "sheet" && !book.sheetSeen) { book.sheetSeen = true; book.relationId = attribute(attrs, "r:id"); }
  });
  let sheetPath = "xl/worksheets/sheet1.xml";
  scanTags(read("xl/_rels/workbook.xml.rels") ?? "", (name, attrs) => {
    const target = attribute(attrs, "Target");
    if (name === "relationship" && target && book.relationId && attribute(attrs, "Id") === book.relationId) sheetPath = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
  });
  if (!entries.has(sheetPath)) sheetPath = [...entries.keys()].filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name)).sort()[0] ?? "";
  const sheet = read(sheetPath);
  if (sheet === null) throw new Error(BROKEN_XLSX);
  const shared = sharedStrings(read("xl/sharedStrings.xml") ?? "");
  const styles = dateStyles(read("xl/styles.xml") ?? "");

  const rows: string[][] = [];
  type Cell = { column: number; type: string; style: number; value: string; inline: string };
  const state: { line: number; column: number; cell: Cell | null; phonetic: boolean } = { line: 0, column: -1, cell: null, phonetic: false };
  scanTags(sheet, (name, attrs, text) => {
    const cell = state.cell;
    if (name === "row") {
      // 줄 번호(r)와 칸 주소로 자리를 잡는다. 비어서 빠진 줄과 칸은 빈 채로 둔다.
      state.line = Number(attribute(attrs, "r")) || state.line + 1;
      state.column = -1;
      state.cell = null;
      if (state.line > MAX_ROWS + 1) {
        // 한도를 넘는 줄은 읽지 않는다. 한 줄을 더 채워 두어 잘렸다는 표시가 남게 한다.
        while (rows.length <= MAX_ROWS) rows.push([]);
        return true;
      }
      while (rows.length < state.line) rows.push([]);
    } else if (name === "c") {
      const reference = attribute(attrs, "r");
      state.column = reference ? columnOf(reference) : state.column + 1;
      state.cell = attrs.endsWith("/") ? null : { column: state.column, type: attribute(attrs, "t") ?? "n", style: Number(attribute(attrs, "s") ?? 0), value: "", inline: "" };
    } else if (name === "rph") state.phonetic = !attrs.endsWith("/");
    else if (name === "/rph") state.phonetic = false;
    else if (name === "/v" && cell) cell.value = text;
    else if (name === "/t" && cell && !state.phonetic) cell.inline += text;
    else if (name === "/c" && cell) {
      state.cell = null;
      const row = rows[state.line - 1];
      if (!row || cell.column < 0 || cell.column >= MAX_COLS) return;
      const value = cell.value;
      let out = "";
      if (cell.type === "inlineStr") out = decodeXml(cell.inline);
      else if (cell.type === "s") out = shared[Number(value)] ?? "";
      else if (cell.type === "str") out = decodeXml(value);
      else if (cell.type === "b") out = value === "1" ? "TRUE" : "FALSE";
      else if (cell.type === "d") out = value.replace("T", " ");
      else if (cell.type === "n" && value !== "") {
        const number = Number(value);
        const kind = styles.get(cell.style);
        if (!Number.isFinite(number)) out = value;
        else if (kind) out = excelSerialToText(number, kind, book.date1904);
        else out = String(Number.isInteger(number) ? number : Math.round(number * 1e6) / 1e6);
      }
      while (row.length < cell.column) row.push("");
      row[cell.column] = out;
    }
  });
  return rows;
}
