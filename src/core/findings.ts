// AI 발견: 에이전트가 원장을 읽고 "물어볼 생각을 못 했을 사실"을 문장으로 쓴 것.
// 문장은 AI가 쓰지만 숫자는 AI가 적지 못한다. 문장에는 {이름} 자리만 두고, 그 값은 읽기 전용 SQL로 계산해 서버가 채운다.
// 그래서 화면의 숫자는 늘 원장에서 다시 계산한 값이고, 내역이 바뀌면 문장 속 숫자도 따라 바뀐다.
// 여기에는 순수한 규칙만 둔다: 정의 검사와, 조회 함수를 받아 화면용 발견(Insight)으로 바꾸기. DB나 Node 전용 기능은 쓰지 않는다.
import { krw, type Insight, type InsightChart } from "./insights.ts";

export type FindingFormat = "won" | "number" | "percent" | "times";
export type FindingValue = { key: string; sql: string; format: FindingFormat };
export type Finding = {
  /** 한 문장. 숫자는 {이름} 자리로만 넣는다. */
  title: string;
  detail?: string;
  /** 어떻게 계산했는지. */
  how: string;
  values: FindingValue[];
  /** 근거 거래를 고르는 SQL (v_txn에서 occurred_at, description, amount, category). */
  evidence?: string;
  /** 작은 막대 그림: 1열 이름, 2열 값. */
  chart?: { sql: string; format: "won" | "number" | "percent" };
  /** 이 사실을 들고 채팅에서 이어 물을 말. */
  ask?: string;
};

export const FINDING_LIMITS = { findings: 7, title: 60, detail: 80, how: 300, ask: 200, values: 6, key: 24, evidence: 12, chart: 12 };
export class FindingError extends Error {}
const bad = (message: string): never => { throw new FindingError(message); };
const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const size = (s: string) => [...s].length;
const KEY = /^[a-z][a-z0-9_]*$/;
const SLOT = /\{([^{}]*)\}/g;
const FORMATS = ["won", "number", "percent", "times"];
/** 기간과 때를 가리키는 말에 붙은 숫자("최근 30일", "1년", "18시")는 계산한 값이 아니므로 문장에 그대로 써도 된다. */
const TIME_WORD = /^\d+\s?(일|주|달|개월|년|시|분기|요일|번째)/;

/** 문장에 직접 적은 숫자가 있는지 본다. 금액·횟수·비율은 {이름} 자리로만 넣을 수 있다. */
function checkText(text: string, where: string, keys: Set<string>) {
  for (const m of text.matchAll(SLOT)) if (!keys.has(m[1])) bad(`${where}의 {${m[1]}}에 해당하는 값이 values에 없습니다. 있는 이름: ${[...keys].join(", ") || "(없음)"}`);
  const plain = text.replace(SLOT, " ");
  for (const m of plain.matchAll(/\d[\d,.]*/g)) {
    if (TIME_WORD.test(plain.slice(m.index))) continue;
    bad(`${where}에 숫자 "${m[0]}"를 직접 적었습니다. 금액·횟수·비율은 values의 SQL로 계산해 {이름} 자리로 넣어 주세요 ("최근 30일", "1년"처럼 기간을 가리키는 말은 그대로 써도 됩니다).`);
  }
}

/** 에이전트가 보낸 발견 묶음을 검사하고 다듬는다. 받을 수 없으면 무엇을 고쳐야 하는지 적어 거절한다. SQL은 여기서 돌려 보지 않는다. */
export function parseFindings(raw: unknown): Finding[] {
  const L = FINDING_LIMITS;
  const input = (raw ?? {}) as { findings?: unknown };
  if (!Array.isArray(input.findings) || !input.findings.length) return bad("findings에 발견을 1개 이상 넣어 주세요.");
  if (input.findings.length > L.findings) bad(`발견은 ${L.findings}개까지입니다 (${input.findings.length}개를 받았습니다). 가장 의외인 것만 남겨 주세요.`);
  const titles = new Set<string>();
  return input.findings.map((item: unknown, i): Finding => {
    const f = (item ?? {}) as Record<string, unknown>;
    const at = `${i + 1}번째 발견`;
    const title = clean(f.title), detail = clean(f.detail), how = clean(f.how), ask = clean(f.ask);
    if (!title) bad(`${at}에 title이 없습니다.`);
    if (size(title) > L.title) bad(`${at}의 title이 너무 깁니다 (${L.title}자까지). 한 문장으로 줄여 주세요.`);
    if (titles.has(title)) bad(`${at}의 title이 앞의 발견과 같습니다.`);
    titles.add(title);
    if (size(detail) > L.detail) bad(`${at}의 detail이 너무 깁니다 (${L.detail}자까지).`);
    if (!how) bad(`${at}에 how(어떻게 계산했는지)가 없습니다.`);
    if (size(how) > L.how) bad(`${at}의 how가 너무 깁니다 (${L.how}자까지).`);
    if (size(ask) > L.ask) bad(`${at}의 ask가 너무 깁니다 (${L.ask}자까지).`);
    const rawValues = f.values === undefined || f.values === null ? [] : Array.isArray(f.values) ? f.values : bad(`${at}의 values는 목록이어야 합니다.`);
    if (rawValues.length > L.values) bad(`${at}의 values는 ${L.values}개까지입니다.`);
    const keys = new Set<string>();
    const values = rawValues.map((item2: unknown): FindingValue => {
      const v = (item2 ?? {}) as Record<string, unknown>;
      const key = clean(v.key), sql = typeof v.sql === "string" ? v.sql.trim() : "";
      if (!KEY.test(key) || key.length > L.key) bad(`${at}의 values key는 영어 소문자로 시작하고 소문자·숫자·밑줄만 써야 합니다 (받은 값: "${key}").`);
      if (keys.has(key)) bad(`${at}의 values에 "${key}"가 두 번 나옵니다.`);
      keys.add(key);
      if (!sql) bad(`${at}의 "${key}"에 sql이 없습니다.`);
      const format = v.format === undefined ? "number" : FORMATS.includes(v.format as string) ? (v.format as FindingFormat) : bad(`${at}의 "${key}" format은 ${FORMATS.join(", ")} 중 하나여야 합니다.`);
      return { key, sql, format };
    });
    checkText(title, `${at}의 title`, keys);
    if (detail) checkText(detail, `${at}의 detail`, keys);
    if (ask) checkText(ask, `${at}의 ask`, keys);
    const evidence = typeof f.evidence === "string" && f.evidence.trim() ? f.evidence.trim() : undefined;
    const c = f.chart as Record<string, unknown> | undefined | null;
    const chartSql = c && typeof c.sql === "string" ? c.sql.trim() : "";
    if (c && !chartSql) bad(`${at}의 chart에 sql이 없습니다.`);
    const chartFormat = c?.format === "percent" || c?.format === "number" ? c.format : "won";
    return { title, ...(detail ? { detail } : {}), how, values, ...(evidence ? { evidence } : {}), ...(chartSql ? { chart: { sql: chartSql, format: chartFormat } } : {}), ...(ask ? { ask } : {}) };
  });
}

const shown = (v: number, format: FindingFormat) =>
  format === "won" ? krw(v) : format === "percent" ? `${Math.round(v)}%` : format === "times" ? `${(Math.round(v * 10) / 10).toFixed(1)}배` : (Math.round(v * 10) / 10).toLocaleString("ko-KR");
const numberOf = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
type Query = (sql: string, limit: number) => Record<string, unknown>[];

/**
 * 발견 하나를 화면에 보일 꼴로 바꾼다: 값을 SQL로 계산해 문장의 {이름} 자리에 채우고, 근거 거래와 그림을 조회한다.
 * 값을 계산하지 못하면(SQL이 실패하거나 숫자가 아니면) 이유와 함께 거절한다. 근거와 그림은 못 읽어도 발견은 남긴다(strict면 거절한다).
 */
export function renderFinding(f: Finding, index: number, query: Query, strict = false): Insight {
  const at = `${index + 1}번째 발견`;
  const filled = new Map<string, string>();
  for (const v of f.values) {
    let n: number | null;
    try { const row = query(v.sql, 1)[0]; n = numberOf(row ? Object.values(row)[0] : null); }
    catch (e) { throw new FindingError(`${at}의 "${v.key}" SQL이 실패했습니다: ${(e as Error).message}`); }
    if (n === null) throw new FindingError(`${at}의 "${v.key}" SQL이 숫자를 돌려주지 않았습니다. 숫자 하나(첫 행 첫 열)를 돌려주는 SELECT여야 합니다.`);
    filled.set(v.key, shown(n, v.format));
  }
  const fill = (text: string) => text.replace(SLOT, (_, key: string) => filled.get(key) ?? "");
  const soft = <T>(what: string, read: () => T): T | undefined => {
    try { return read(); } catch (e) { if (strict) throw new FindingError(`${at}의 ${what}: ${(e as Error).message}`); return undefined; }
  };

  const rows = f.evidence ? soft("evidence SQL이 실패했습니다", () => {
    const found = query(f.evidence!, 200);
    if (found.length && !("description" in found[0] && ("amount" in found[0] || "spend" in found[0]))) throw new Error("근거는 v_txn에서 occurred_at, description, amount, category를 고르는 SELECT여야 합니다.");
    return found;
  }) ?? [] : [];
  const chart = f.chart ? soft("chart SQL이 실패했습니다", (): InsightChart | undefined => {
    const points = query(f.chart!.sql, FINDING_LIMITS.chart).map((r) => { const cells = Object.values(r); return { label: String(cells[0] ?? ""), value: numberOf(cells[1]) }; });
    if (points.some((p) => p.value === null)) throw new Error("그림은 1열에 이름, 2열에 숫자를 돌려주는 SELECT여야 합니다.");
    if (points.length < 2) return undefined;
    const values = points.map((p) => p.value!);
    return { labels: points.map((p) => p.label.slice(0, 6)), values, hot: [values.indexOf(Math.max(...values))], format: f.chart!.format };
  }) : undefined;

  const title = fill(f.title);
  return {
    id: `ai-${index + 1}`, subject: f.title, score: 100 - index, title, detail: f.detail ? fill(f.detail) : "", how: f.how,
    ...(chart ? { chart } : {}),
    evidence: rows.slice(0, FINDING_LIMITS.evidence).map((r, i) => ({
      id: String(r.id ?? `e${i}`), occurred_at: String(r.occurred_at ?? r.date ?? ""), description: String(r.description ?? ""),
      amount: numberOf(r.amount) ?? -(numberOf(r.spend) ?? 0), category: String(r.category ?? ""),
    })),
    evidenceCount: rows.length,
    ask: f.ask ? fill(f.ask) : `"${title}"에 대해 더 자세히 분석해 줘.`,
  };
}
