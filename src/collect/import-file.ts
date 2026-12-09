// 은행·카드사에서 내려받은 거래 파일(엑셀·CSV)을 원장에 넣는다. 수집기가 없는 기관의 거래를 직접 가져오는 길이다.
//  - 제목 줄을 찾아 열을 한글 이름으로 알아보고, 날짜와 금액을 원장 형식(출금 음수·입금 양수)으로 바꾼다.
//  - 계좌·카드 번호는 끝 4자리만 받고, 적요의 긴 숫자는 가린다. 파일 자체는 보관하지 않는다.
import * as boards from "../core/boards.ts";
import { get, tx } from "../core/db.ts";
import { accountKey, snapshotNetworth, today, upsertAccounts, upsertTransactions } from "../core/ledger.ts";
import { notifyCollected } from "./hooks.ts";
import { excelSerialToText, MAX_COLS, parseTabular, type TableFormat } from "./tabular.ts";

export const COLUMN_ROLES = ["date", "time", "out", "in", "amount", "cancelAmount", "type", "description", "summary", "counterparty", "memo", "balance"] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];
/** 역할 → 열 번호(0부터). */
export type ColumnMapping = Partial<Record<ColumnRole, number>>;
/** 사용자가 고친 열. null은 "이 역할의 열은 없다"는 뜻이다. */
export type MappingPatch = Partial<Record<ColumnRole, number | null>>;
export const IMPORT_KINDS = ["bank", "savings", "card", "securities", "other"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export type ImportFile = { name: string; data: Buffer };
export type ImportRow = { occurredAt: string; amount: number; description: string; counterparty?: string; balanceAfter?: number };
export type SkippedRow = { row: number; reason: string; text: string };
export type ImportPreview = {
  format: TableFormat;
  /** 금액 부호를 정할 때 쓴 종류. 고르지 않았으면 kindGuess와 같다. */
  kind: ImportKind;
  kindGuess: "bank" | "card";
  /** 제목 줄의 위치(0부터)와 그 줄의 칸들. */
  headerRow: number;
  headers: string[];
  mapping: ColumnMapping;
  totalRows: number;
  parsedRows: number;
  skippedRows: number;
  skipped: SkippedRow[];
  dateRange: { from: string; to: string } | null;
  sumIn: number;
  sumOut: number;
  sample: ImportRow[];
  /** 잔액 열이 있을 때 가장 늦은 거래의 잔액. */
  latestBalance: number | null;
  suggested: { institution?: string; numberTail?: string };
  warnings: string[];
};
export type ImportOptions = {
  institution: string;
  accountName: string;
  kind: ImportKind;
  numberTail?: string;
  balance?: number;
  mapping?: MappingPatch;
};
export type ImportResult = {
  accountId: string; institution: string; accountName: string; kind: ImportKind; numberTail: string | null;
  received: number; inserted: number; duplicates: number; skippedRows: number; balance: number;
};

const SAMPLE_ROWS = 8;
const SKIPPED_SHOWN = 20;
const HEADER_SCAN_ROWS = 50;
const NO_HEADER = "거래 내역의 제목 줄을 찾지 못했습니다. ‘거래일’, ‘금액’ 같은 제목이 있는 거래내역 파일인지 확인해 주세요.";
const BAD_MAPPING = "열을 고른 값이 올바르지 않습니다.";

// ── 긴 숫자 가리기 (수집기와 같은 규칙: 7자리 이상 숫자열은 끝 4자리만 남긴다) ──
const LONG_NUMBER = /(?<!\d)(?:\d[\d\s-]{5,}\d)(?!\d)/g;
export function maskLongNumbers(value: string): string {
  return value.replace(/\s+/g, " ").trim().replace(LONG_NUMBER, (candidate) => {
    const digits = candidate.replace(/\D/g, "");
    return digits.length < 7 ? candidate : `****${digits.slice(-4)}`;
  });
}

// ── 제목 줄과 열 알아보기 ─────────────────────────────────────────────────
const normalizeHeader = (text: string) => text.replace(/\s+/g, "").replace(/[([（][^)\]）]*[)\]）]/g, "").toLowerCase();

// 역할마다 제목 후보. 한 역할 안에서는 앞에 있는 표현을 먼저 찾는다.
// 카드 금액은 이용·승인 금액(전체 금액)을 먼저 잡아, 할부 거래가 달마다 나뉘지 않고 한 번만 들어가게 한다.
const HEADER_PATTERNS: [Exclude<ColumnRole, "summary">, RegExp[]][] = [
  ["cancelAmount", [/^(승인|매출|이용)?취소(금액|액)$/]],
  ["balance", [/^(거래후|통장|계좌)?(잔액|잔고)$/]],
  ["time", [/^(거래|승인|이용|사용)?(시간|시각)$/]],
  ["date", [/^(거래|이용|승인|사용|매출)(일시|일자|일|날짜)$/, /^(일시|일자|날짜)$/]],
  ["out", [/^(출금|지급|인출|찾으신|내신)(금액|액)?$/]],
  ["in", [/^(입금|맡기신|예입)(금액|액)?$/]],
  ["amount", [/^(이용|승인)금액$/, /^(거래|사용|매출)금액$/, /^금액$/, /^(국내이용|원화사용|원화이용|결제)금액$/]],
  ["type", [/^취소여부$/, /^(거래|입출금|입출|입지|승인|매출|취소)구분$/, /^(승인|거래)?상태$/, /^구분$/, /^거래(종류|유형)$/]],
  ["description", [
    /^(이용)?가맹점명?$|^이용하신(곳|가맹점)$|^(이용|사용)(처|가맹점명?)$/,
    /^(기재|거래)?내용$|^거래기록사항$|^통장(표시|인자)내용$/,
    /^적요$/,
    /^(상호명?|거래처명?|(거래|이용|사용)?내역)$/,
  ]],
  ["counterparty", [/^(보낸분|받는분|의뢰인|수취인)([/·,](보낸분|받는분|의뢰인|수취인))?$/, /^(상대방|상대(계좌)?예금주명?|예금주명?|입금자명?|송금인|거래상대)$/]],
  ["memo", [/^(송금|내통장|받는분|보낸분|거래)?메모$/, /^비고$/]],
];

function mapHeader(cells: string[]): ColumnMapping {
  const names = cells.map(normalizeHeader);
  const mapping: ColumnMapping = {};
  const taken = new Set<number>();
  for (const [role, patterns] of HEADER_PATTERNS) {
    for (const pattern of patterns) {
      const column = names.findIndex((name, i) => !taken.has(i) && pattern.test(name));
      if (column < 0) continue;
      mapping[role] = column;
      taken.add(column);
      break;
    }
  }
  // 내용 열이 따로 있으면 적요는 내용이 빈 줄에서만 대신 쓴다.
  const summary = names.findIndex((name, i) => !taken.has(i) && name === "적요");
  if (summary >= 0) mapping.summary = summary;
  return mapping;
}

/** 은행 파일은 제목 줄 위에 안내 줄이 여럿 있다. 알아본 열이 가장 많은 줄을 제목 줄로 본다. */
function findHeader(rows: string[][]): { index: number; mapping: ColumnMapping } | null {
  let best: { index: number; mapping: ColumnMapping; score: number } | null = null;
  for (let index = 0; index < Math.min(rows.length, HEADER_SCAN_ROWS); index++) {
    const mapping = mapHeader(rows[index]);
    const score = Object.keys(mapping).length;
    const useful = mapping.date != null || mapping.out != null || mapping.in != null || mapping.amount != null;
    if (useful && score >= 2 && score > (best?.score ?? 0)) best = { index, mapping, score };
  }
  return best;
}

const CARD_HINT = /가맹점|승인번호|할부|카드번호|이용카드|카드명|카드종류|일시불|승인금액|이용금액|매출/;
function guessKind(headers: string[], mapping: ColumnMapping): "bank" | "card" {
  if (mapping.balance != null || (mapping.out != null && mapping.in != null)) return "bank";
  return headers.some((header) => CARD_HINT.test(normalizeHeader(header))) ? "card" : "bank";
}

function applyPatch(detected: ColumnMapping, patch: unknown): ColumnMapping {
  if (patch == null) return detected;
  if (typeof patch !== "object" || Array.isArray(patch)) throw new Error(BAD_MAPPING);
  const mapping: ColumnMapping = { ...detected };
  const entries = Object.entries(patch as Record<string, unknown>);
  for (const [name, column] of entries) {
    const role = name as ColumnRole;
    if (!COLUMN_ROLES.includes(role)) throw new Error(BAD_MAPPING);
    if (column === null) { delete mapping[role]; continue; }
    if (typeof column !== "number" || !Number.isInteger(column) || column < 0 || column >= MAX_COLS) throw new Error(BAD_MAPPING);
    // 한 열은 한 역할만 맡는다. 사용자가 고른 쪽을 남긴다.
    for (const other of COLUMN_ROLES) if (other !== role && mapping[other] === column && !(other in (patch as object))) delete mapping[other];
    mapping[role] = column;
  }
  return mapping;
}

// ── 날짜·시각·금액 읽기 ───────────────────────────────────────────────────
type Moment = { year: number | null; month: number; day: number; minutes: number | null };
const two = (n: number) => String(n).padStart(2, "0");
const isoDate = (year: number, month: number, day: number) => `${year}-${two(month)}-${two(day)}`;

function moment(year: number | null, month: number, day: number, minutes: number | null): Moment | null {
  if (year !== null && (year < 1990 || year > 2100)) return null;
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year ?? 2024, month, 0)).getUTCDate()) return null;
  return { year, month, day, minutes };
}

/** "13:05:22", "오후 1:05", "130522", 엑셀의 하루 중 비율(0.5463)을 그날의 분으로 바꾼다. */
function parseClock(text: string): number | null {
  const s = text.trim();
  let hour: number, minute: number;
  const clock = s.match(/(오전|오후|am|pm)?\s*(\d{1,2})\s*[:시]\s*(\d{1,2})/i);
  const compact = s.match(/^(\d{2})(\d{2})(\d{2})?$/);
  if (clock) {
    hour = Number(clock[2]);
    minute = Number(clock[3]);
    const half = (clock[1] ?? s.match(/(am|pm)\s*$/i)?.[1] ?? "").toLowerCase();
    if ((half === "오후" || half === "pm") && hour < 12) hour += 12;
    if ((half === "오전" || half === "am") && hour === 12) hour = 0;
  } else if (compact) {
    hour = Number(compact[1]);
    minute = Number(compact[2]);
  } else if (/^0?\.\d+$/.test(s)) {
    const total = Math.round(Number(s) * 1440);
    hour = Math.floor(total / 60);
    minute = total % 60;
  } else return null;
  return hour < 24 && minute < 60 ? hour * 60 + minute : null;
}

/** 2026.12.01, 2026-12-01 13:05:22, 20261201, 26.12.01, 12/01(연도 없음), 엑셀 날짜 번호를 읽는다. */
function parseDate(text: string): Moment | null {
  const s = text.trim();
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?(.*)$/))) return moment(+m[1], +m[2], +m[3], parseClock(m[4]));
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})(?:\D*(\d{2}):?(\d{2})(?::?\d{2})?)?$/))) return moment(+m[1], +m[2], +m[3], m[4] ? parseClock(`${m[4]}:${m[5]}`) : null);
  if (/^\d{5}(\.\d+)?$/.test(s) && +s >= 20_000 && +s < 80_000) return parseDate(excelSerialToText(+s, s.includes(".") ? "datetime" : "date"));
  if ((m = s.match(/^(\d{1,2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{4})(?!\d)(.*)$/))) return moment(+m[3], +m[1], +m[2], parseClock(m[4]));
  if ((m = s.match(/^(\d{2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})(?!\d)(.*)$/))) return moment(2000 + +m[1], +m[2], +m[3], parseClock(m[4]));
  if ((m = s.match(/^(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?(?![-./\d])(.*)$/))) return moment(null, +m[1], +m[2], parseClock(m[3]));
  return null;
}

/** 글 속에서 가장 늦은 날짜(YYYY-MM-DD). 연도가 없는 날짜의 기준으로 쓴다. */
function latestDateIn(text: string): string | null {
  let latest: string | null = null;
  for (const m of text.matchAll(/(?<!\d)(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})(?!\d)|(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/g)) {
    const found = moment(+(m[1] ?? m[4]), +(m[2] ?? m[5]), +(m[3] ?? m[6]), null);
    const date = found && isoDate(found.year!, found.month, found.day);
    if (date && (!latest || date > latest)) latest = date;
  }
  return latest;
}

/** "4,500원", "(4,500)", "-4500", "4500-", "△4,500"을 원 단위 정수로. 빈 칸은 undefined, 숫자가 아니면 null. */
function parseAmount(text: string): number | null | undefined {
  let s = text.replace(/[\s,₩￦\\]|원|krw/gi, "");
  if (!s || s === "-") return undefined;
  let negative = false;
  if (/^\(.+\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (/^[-−–△▲]/.test(s)) { negative = true; s = s.slice(1); }
  else if (s.startsWith("+")) s = s.slice(1);
  if (s.endsWith("-")) { negative = true; s = s.slice(0, -1); }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const value = Math.round(Number(s));
  if (value > 1e13) return null;
  return negative ? -value : value;
}

// ── 파일 한 개를 원장에 넣을 줄들로 ───────────────────────────────────────
const INSTITUTIONS = [
  "KB국민은행", "KB국민카드", "NH농협은행", "NH농협카드", "IBK기업은행", "SC제일은행", "한국투자증권", "미래에셋증권", "NH투자증권",
  "국민은행", "신한은행", "우리은행", "하나은행", "농협은행", "기업은행", "씨티은행", "수협은행", "부산은행", "경남은행", "대구은행", "광주은행", "전북은행", "제주은행", "산업은행",
  "카카오뱅크", "토스뱅크", "케이뱅크", "새마을금고", "우체국", "신협",
  "국민카드", "신한카드", "삼성카드", "현대카드", "롯데카드", "우리카드", "하나카드", "농협카드", "BC카드", "비씨카드",
  "삼성증권", "키움증권", "토스증권",
];

/** 제목 줄 위의 안내 글과 파일 이름에서 기관 이름과 끝 4자리를 짐작한다. 번호 전체는 밖으로 내보내지 않는다. */
function suggest(titleText: string, fileName: string): ImportPreview["suggested"] {
  const text = `${titleText} ${fileName}`;
  let institution: string | undefined;
  let at = Infinity;
  for (const name of INSTITUTIONS) {
    const found = text.indexOf(name);
    if (found >= 0 && found < at) { institution = name; at = found; }
  }
  const number = titleText.match(/(?:계좌|카드)\s*번호[^\d*]{0,8}([\d*xX][\d*xX\s-]{5,30}[\d*xX])/)?.[1];
  const numberTail = number?.replace(/[\s-]/g, "").match(/\d{4}$/)?.[0];
  return { ...(institution && { institution }), ...(numberTail && { numberTail }) };
}

const SUMMARY_ROW = /합계|총계|소계|누계|총\s*\d+\s*건|이하\s*여백/;

/** 종류 열의 글이 나간 돈인지 들어온 돈인지. 둘 다거나 알 수 없으면 null. */
function direction(type: string): "in" | "out" | null {
  const out = /출금|지급|인출|^출$/.test(type), incoming = /입금|^입$/.test(type);
  return out === incoming ? null : out ? "out" : "in";
}

type Analysis = Omit<ImportPreview, "parsedRows" | "dateRange" | "sumIn" | "sumOut" | "sample"> & { rows: ImportRow[] };

function analyze(file: ImportFile, choice: { kind?: ImportKind; mapping?: unknown } = {}): Analysis {
  const table = parseTabular(file.data);
  const header = findHeader(table.rows);
  if (!header) throw new Error(NO_HEADER);
  const headers = table.rows[header.index];
  const mapping = applyPatch(header.mapping, choice.mapping);
  const kindGuess = guessKind(headers, header.mapping);
  const kind = choice.kind ?? kindGuess;
  const isCard = kind === "card";
  const titleText = table.rows.slice(0, header.index).map((row) => row.join(" ")).join(" ");
  const warnings: string[] = [];
  if (table.truncated) warnings.push("줄이 너무 많아 앞의 20,000줄만 읽었어요. 기간을 나눠서 가져와 주세요.");

  const body = table.rows.map((row, index) => ({ row, index })).slice(header.index + 1).filter(({ row }) => row.length);
  const skipped: SkippedRow[] = [];
  let skippedRows = 0;
  const base = {
    format: table.format, kind, kindGuess, headerRow: header.index, headers: headers.map((h) => maskLongNumbers(h).slice(0, 30)), mapping,
    totalRows: body.length, skipped, latestBalance: null, suggested: suggest(titleText, file.name), warnings,
  };
  const hasAmount = mapping.out != null || mapping.in != null || mapping.amount != null;
  if (mapping.date == null) warnings.push("날짜 열을 찾지 못했어요. 아래 ‘열 고치기’에서 골라 주세요.");
  if (!hasAmount) warnings.push("금액 열을 찾지 못했어요. 아래 ‘열 고치기’에서 골라 주세요.");
  if (mapping.date == null || !hasAmount) return { ...base, skippedRows: 0, rows: [] };

  const typeIsCancelFlag = mapping.type != null && normalizeHeader(headers[mapping.type] ?? "") === "취소여부";
  const dateHeader = normalizeHeader(headers[mapping.date] ?? "");
  type Draft = { when: Moment; amount: number; description: string; counterparty?: string; balanceAfter?: number };
  const drafts: Draft[] = [];
  let typedDirection = false;

  for (const { row, index } of body) {
    const cell = (role: ColumnRole) => { const column = mapping[role]; return column == null ? "" : (row[column] ?? ""); };
    const skip = (reason: string) => {
      skippedRows++;
      if (skipped.length < SKIPPED_SHOWN) skipped.push({ row: index + 1, reason, text: maskLongNumbers(row.filter(Boolean).join(" ")).slice(0, 40) });
    };
    const when = parseDate(cell("date"));
    if (!when) {
      const text = row.join(" ");
      skip(dateHeader && normalizeHeader(cell("date")) === dateHeader ? "되풀이된 제목 줄" : SUMMARY_ROW.test(text) ? "합계 줄" : cell("date") ? "날짜를 읽지 못함" : "날짜가 비어 있음");
      continue;
    }
    if (when.minutes === null) when.minutes = parseClock(cell("time"));

    const out = parseAmount(cell("out")), incoming = parseAmount(cell("in")), single = parseAmount(cell("amount")), cancel = parseAmount(cell("cancelAmount"));
    if (out === null || incoming === null || single === null || cancel === null) { skip("금액을 읽지 못함"); continue; }
    const type = cell("type");
    let amount: number;
    if (out !== undefined || incoming !== undefined) amount = Math.abs(incoming ?? 0) - Math.abs(out ?? 0);
    else if (single === undefined && cancel === undefined) { skip("금액이 비어 있음"); continue; }
    else if (isCard) {
      // 카드: 쓴 돈은 음수로. 취소 줄(취소 표시나 음수 금액)과 취소 금액은 되돌려 양수로 넣는다.
      const cancelled = typeIsCancelFlag ? /^(y|yes|o|예|true|취소)$/i.test(type) : /취소/.test(type) && !/미취소|취소\s*전/.test(type);
      amount = cancelled ? Math.abs(single || cancel || 0) : Math.abs(cancel ?? 0) - (single ?? 0);
      if (amount === 0 && cancel) { skip("전액 취소된 거래"); continue; }
    } else {
      const way = direction(type);
      if (way) typedDirection = true;
      amount = way === "out" ? -Math.abs(single ?? 0) : way === "in" ? Math.abs(single ?? 0) : (single ?? 0);
    }
    if (amount === 0) { skip("금액이 0원"); continue; }

    const balance = parseAmount(cell("balance"));
    const description = maskLongNumbers(cell("description") || cell("summary") || cell("counterparty") || cell("memo") || type).slice(0, 120) || "내용 없음";
    const counterparty = maskLongNumbers(cell("counterparty") || cell("memo")).slice(0, 80);
    drafts.push({
      when, amount, description,
      ...(counterparty && counterparty !== description && { counterparty }),
      ...(typeof balance === "number" && { balanceAfter: balance }),
    });
  }

  // 연도가 없는 날짜(12/01)는 파일 안의 다른 날짜(다른 줄, 조회 기간, 파일 이름)를 기준으로 정한다.
  // 기준일보다 한 주 넘게 뒤면 지난해로 본다. 기준이 없으면 오늘이 기준이다.
  let reference = latestDateIn(`${titleText} ${file.name}`);
  for (const { when } of drafts) {
    const date = when.year !== null ? isoDate(when.year, when.month, when.day) : null;
    if (date && (!reference || date > reference)) reference = date;
  }
  reference ??= today();
  const limit = new Date(Date.parse(`${reference}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);

  // 시각이 없는(또는 모두 0시로 적힌) 파일에서 날짜·금액·내용이 같은 줄은 서로 다른 거래다(하루에 같은 가게에서 두 번).
  // 원장은 같은 시각·금액·적요를 한 거래로 보므로, 그런 줄은 분을 하나씩 밀어 따로 들어가게 한다.
  // 같은 파일을 다시 가져와도 같은 순서로 밀리므로 중복으로 걸러진다.
  const sameDay = new Map<string, number>();
  const rows: ImportRow[] = [];
  for (const { when, ...rest } of drafts) {
    let year = when.year ?? Number(reference.slice(0, 4));
    if (when.year === null && isoDate(year, when.month, when.day) > limit) year -= 1;
    if (!moment(year, when.month, when.day, null)) { skippedRows++; continue; }
    const date = isoDate(year, when.month, when.day);
    let minutes = when.minutes ?? 0;
    if (minutes === 0) {
      const key = `${date}|${rest.amount}|${rest.description}|${rest.balanceAfter ?? ""}`;
      minutes = Math.min(sameDay.get(key) ?? 0, 1439);
      sameDay.set(key, minutes + 1);
    }
    rows.push({ occurredAt: `${date} ${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`, ...rest });
  }

  if (!isCard && mapping.out == null && mapping.in == null && !typedDirection && rows.length > 1 && rows.every((r) => r.amount > 0)) {
    warnings.push("금액에 부호나 입금·출금 구분이 없어 모두 들어온 돈으로 읽었어요. 카드 내역이면 종류를 ‘카드’로 바꿔 주세요.");
  }

  // 가장 늦은 거래의 잔액. 시각이 같으면 파일이 최신순인지 과거순인지에 따라 고른다.
  const newestFirst = rows.length > 1 && rows[0].occurredAt > rows[rows.length - 1].occurredAt;
  let latest: ImportRow | null = null;
  for (const row of rows) {
    if (row.balanceAfter == null) continue;
    if (!latest || row.occurredAt > latest.occurredAt || (row.occurredAt === latest.occurredAt && !newestFirst)) latest = row;
  }
  return { ...base, latestBalance: latest?.balanceAfter ?? null, skippedRows, rows };
}

/** 파일을 넣기 전에 무엇을 어떻게 읽었는지 보여 준다. 원장은 건드리지 않는다. */
export function previewImport(file: ImportFile, choice: { kind?: ImportKind; mapping?: MappingPatch } = {}): ImportPreview {
  if (choice.kind !== undefined && !IMPORT_KINDS.includes(choice.kind)) throw new Error("계좌 종류가 올바르지 않습니다.");
  const { rows, ...found } = analyze(file, choice);
  const dates = rows.map((row) => row.occurredAt.slice(0, 10)).sort();
  return {
    ...found,
    parsedRows: rows.length,
    dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    sumIn: rows.reduce((sum, row) => sum + Math.max(row.amount, 0), 0),
    sumOut: rows.reduce((sum, row) => sum + Math.max(-row.amount, 0), 0),
    sample: rows.slice(0, SAMPLE_ROWS),
  };
}

function requireName(value: unknown, what: string): string {
  const name = maskLongNumbers(typeof value === "string" ? value : "").slice(0, 40);
  if (!name) throw new Error(`${what} 적어 주세요.`);
  return name;
}

/**
 * 파일의 거래를 원장에 넣는다. 같은 기관·계좌 이름·끝자리로 다시 가져오면 같은 계좌에 쌓이고, 이미 있는 거래는 넣지 않는다.
 * 카드는 잔액을 0으로 둔다(쓴 돈이지 가진 돈이 아니다). 넣은 뒤에는 수집이 끝났을 때와 같은 뒤처리를 한다.
 */
export function commitImport(file: ImportFile, options: ImportOptions): ImportResult {
  const institution = requireName(options.institution, "기관 이름을");
  const accountName = requireName(options.accountName, "계좌 이름을");
  const kind = options.kind;
  if (!IMPORT_KINDS.includes(kind)) throw new Error("계좌 종류가 올바르지 않습니다.");
  const tail = options.numberTail == null || options.numberTail === "" ? undefined : String(options.numberTail).trim();
  if (tail !== undefined && !/^\d{4}$/.test(tail)) throw new Error("끝 네 자리는 숫자 4개로 적어 주세요. 계좌·카드 번호 전체는 받지 않습니다.");
  if (options.balance != null && (typeof options.balance !== "number" || !Number.isFinite(options.balance) || Math.abs(options.balance) > 1e13)) {
    throw new Error("잔액은 원 단위 숫자로 적어 주세요.");
  }

  const found = analyze(file, { kind, mapping: options.mapping });
  if (!found.rows.length) throw new Error("가져올 거래가 없습니다. 날짜와 금액 열이 맞게 읽혔는지 확인해 주세요.");

  const result = tx(() => {
    const id = accountKey(institution, accountName, tail);
    let balance = 0;
    if (kind !== "card") {
      const previous = get<{ balance: number }>("SELECT balance FROM account WHERE id = ?", id)?.balance ?? 0;
      const newest = get<{ at: string | null }>("SELECT MAX(occurred_at) AS at FROM txn WHERE account_id = ?", id)?.at;
      const fileNewest = found.rows.reduce((max, row) => (row.occurredAt > max ? row.occurredAt : max), "");
      // 직접 적은 잔액이 먼저다. 없으면 파일의 마지막 잔액을 쓰되, 원장에 더 새 거래가 있으면 지금 잔액을 지킨다.
      if (options.balance != null) balance = options.balance;
      else balance = found.latestBalance != null && (!newest || fileNewest >= newest) ? found.latestBalance : previous;
    }
    const [saved] = upsertAccounts([{ institution, kind, name: accountName, numberTail: tail, balance }]);
    const counts = upsertTransactions(saved.id, found.rows);
    return {
      accountId: saved.id, institution, accountName, kind, numberTail: tail ?? null,
      received: counts.received, inserted: counts.inserted, duplicates: counts.duplicates, skippedRows: found.skippedRows, balance: Math.round(balance),
    };
  });

  try {
    snapshotNetworth();
    boards.checkinGoals();
    boards.evaluateAlerts();
  } catch { /* 뒤처리가 실패해도 넣은 거래는 그대로 둔다 */ }
  notifyCollected({ inserted: result.inserted, finishedAt: new Date().toISOString() });
  return result;
}
