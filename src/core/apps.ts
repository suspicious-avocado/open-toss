// 미니앱: 보드에 두는 작은 앱. 대시보드(SQL 위젯)에 "사용자가 바꾸는 값"과 "계산식"을 더한 것이다.
//  - inputs  사용자가 화면에서 바꾸는 값 (예산, 금리, 기간). 바꾼 값은 앱마다 저장된다.
//  - values  원장에서 읽어 오는 숫자 (읽기 전용 SQL 한 문장의 첫 행 첫 열).
//  - blocks  화면에 차례로 놓이는 조각. SQL 위젯(stat·bar·line·table·progress)과 계산 조각(result·meter).
// 계산 조각의 식은 inputs와 values의 이름만 쓸 수 있다(core/expr.ts). 입력은 식에만 들어가고 SQL에는 들어가지 않는다.
// 여기에는 순수한 규칙만 둔다: 정의 검사, 입력값 다듬기, 계산. SQL 실행은 서버(core/boards.ts)가 한다.
// 서버, 화면, 정적 데모의 가짜 서버가 같은 규칙을 쓴다. DB나 Node 전용 기능은 쓰지 않는다.
import { compile, ExprError, type ExprEnv } from "./expr.ts";

export type AppFormat = "won" | "number" | "percent" | "months";
/** amount는 금액(원으로 저장), number는 숫자, percent는 퍼센트(4.5는 4.5%). */
export type AppInput = {
  key: string; label: string; kind: "amount" | "number" | "percent";
  /** 기본값. 숫자이거나, values의 이름으로 쓴 계산식(예: "avg_spend"). 사용자가 값을 정하기 전까지 쓴다. */
  value: number | string;
  min?: number; max?: number; step?: number;
  /** 입력 칸 뒤에 붙는 단위. amount는 "만원"(기본) 또는 "원". */
  unit?: string;
  /** true면 밀어서 고르는 막대로 보여 준다. min과 max가 있어야 한다. */
  slider?: boolean;
  help?: string;
};
export type AppValue = { key: string; sql: string };
export type SqlBlock = { type: "stat" | "bar" | "line" | "table" | "progress"; title: string; sql: string; format?: "won" | "number" | "percent"; note?: string };
/** result: 계산한 숫자 하나. meter: 목표 대비 얼마나 찼는지(예산 대비 쓴 돈). */
export type CalcBlock =
  | { type: "result"; title: string; expr: string; format?: AppFormat; note?: string }
  | { type: "meter"; title: string; value: string; goal: string; format?: AppFormat; note?: string };
export type AppBlock = SqlBlock | CalcBlock;
export type AppSpec = {
  title: string;
  /** 목록에 보일 한 줄 설명. */
  about?: string;
  icon?: AppIcon; tone?: AppTone;
  inputs: AppInput[]; values: AppValue[]; blocks: AppBlock[];
};

export const APP_ICONS = ["chart", "coin", "wallet", "bank", "card", "home", "bell", "list"] as const;
export type AppIcon = (typeof APP_ICONS)[number];
export const APP_TONES = ["blue", "teal", "green", "orange", "purple", "red"] as const;
export type AppTone = (typeof APP_TONES)[number];
export const APP_LIMITS = { inputs: 8, values: 12, blocks: 12, title: 40, about: 80, label: 20, key: 24, help: 80, note: 200 };

export class AppError extends Error {}
const bad = (message: string): never => { throw new AppError(message); };
const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const size = (s: string) => [...s].length;
const KEY = /^[a-z][a-z0-9_]*$/;
const SQL_TYPES = ["stat", "bar", "line", "table", "progress"];
const FORMATS = ["won", "number", "percent", "months"];
const isSql = (b: AppBlock): b is SqlBlock => SQL_TYPES.includes(b.type);
export const isCalcBlock = (b: { type: string }): b is CalcBlock => b.type === "result" || b.type === "meter";

/** 식을 읽어 보고, 쓸 수 없는 이름이 있으면 어디가 틀렸는지 적어 거절한다. */
function checkExpr(source: unknown, where: string, known: Set<string>) {
  const text = typeof source === "string" ? source.trim() : typeof source === "number" ? String(source) : "";
  if (!text) return bad(`${where}에 계산식이 없습니다.`);
  let names: string[];
  try { names = compile(text).names; } catch (e) { return bad(`${where}: ${(e as ExprError).message}`); }
  const unknown = names.filter((n) => !known.has(n));
  if (unknown.length) return bad(`${where}의 계산식에 모르는 이름이 있습니다: ${unknown.join(", ")}. 쓸 수 있는 이름: ${[...known].join(", ") || "(없음)"}`);
  return text;
}

/**
 * 에이전트나 사용자가 보낸 미니앱 정의를 검사하고 다듬는다. 받을 수 없으면 무엇을 고쳐야 하는지 적어 거절한다.
 * SQL 문법은 여기서 보지 않는다(서버가 저장 전에 실제로 돌려 본다).
 */
export function parseApp(raw: unknown): AppSpec {
  const L = APP_LIMITS;
  const input = (raw ?? {}) as Record<string, unknown>;
  const title = clean(input.title);
  if (!title) bad("title이 없습니다.");
  if (size(title) > L.title) bad(`title은 ${L.title}자까지입니다.`);
  const about = clean(input.about);
  if (size(about) > L.about) bad(`about은 ${L.about}자까지입니다.`);
  const icon = APP_ICONS.find((i) => i === input.icon), tone = APP_TONES.find((t) => t === input.tone);
  if (input.icon !== undefined && !icon) bad(`icon은 ${APP_ICONS.join(", ")} 중 하나여야 합니다.`);
  if (input.tone !== undefined && !tone) bad(`tone은 ${APP_TONES.join(", ")} 중 하나여야 합니다.`);

  const list = (v: unknown, name: string, max: number) => {
    if (v === undefined || v === null) return [] as Record<string, unknown>[];
    if (!Array.isArray(v)) return bad(`${name}는 목록이어야 합니다.`);
    if (v.length > max) bad(`${name}는 ${max}개까지입니다 (${v.length}개를 받았습니다).`);
    return v.map((item) => (item ?? {}) as Record<string, unknown>);
  };
  const keys = new Set<string>();
  const takeKey = (v: unknown, where: string) => {
    const key = clean(v);
    if (!KEY.test(key) || key.length > L.key) bad(`${where}의 key는 영어 소문자로 시작하고 소문자·숫자·밑줄만 쓴 ${L.key}자 이내여야 합니다 (받은 값: "${key}").`);
    if (keys.has(key)) bad(`key "${key}"가 두 번 나옵니다. inputs와 values의 key는 서로 달라야 합니다.`);
    keys.add(key);
    return key;
  };

  const values = list(input.values, "values", L.values).map((v, i): AppValue => {
    const key = takeKey(v.key, `values의 ${i + 1}번째`);
    const sql = typeof v.sql === "string" ? v.sql.trim() : "";
    if (!sql) bad(`values의 "${key}"에 sql이 없습니다.`);
    return { key, sql };
  });
  const valueKeys = new Set(values.map((v) => v.key));
  const inputs = list(input.inputs, "inputs", L.inputs).map((v, i): AppInput => {
    const key = takeKey(v.key, `inputs의 ${i + 1}번째`);
    const at = `inputs의 "${key}"`;
    const label = clean(v.label);
    if (!label || size(label) > L.label) bad(`${at}의 label은 1~${L.label}자여야 합니다.`);
    const kind = v.kind === "number" || v.kind === "percent" ? v.kind : v.kind === "amount" || v.kind === undefined ? "amount" : bad(`${at}의 kind는 amount, number, percent 중 하나여야 합니다.`);
    const num = (name: string) => {
      const n = v[name];
      if (n === undefined || n === null) return undefined;
      return typeof n === "number" && Number.isFinite(n) ? n : bad(`${at}의 ${name}은 숫자여야 합니다.`);
    };
    const min = num("min"), max = num("max"), step = num("step");
    if (min !== undefined && max !== undefined && min >= max) bad(`${at}의 min은 max보다 작아야 합니다.`);
    if (step !== undefined && step <= 0) bad(`${at}의 step은 0보다 커야 합니다.`);
    if (v.slider === true && (min === undefined || max === undefined)) bad(`${at}를 밀어서 고르게 하려면(slider) min과 max가 있어야 합니다.`);
    // 기본값은 숫자이거나, 원장에서 읽은 값(values)으로 쓴 식이다. 다른 입력을 가리킬 수는 없다.
    const value = typeof v.value === "number" && Number.isFinite(v.value) ? v.value : typeof v.value === "string" ? checkExpr(v.value, `${at}의 value(기본값)`, valueKeys) : bad(`${at}에 value(기본값)가 없습니다. 숫자나 values의 이름으로 쓴 식을 넣어 주세요.`);
    const unit = clean(v.unit), help = clean(v.help);
    if (size(unit) > 8) bad(`${at}의 unit은 8자까지입니다.`);
    if (kind === "amount" && unit && unit !== "만원" && unit !== "원") bad(`${at}는 금액이라 unit이 "만원" 또는 "원"이어야 합니다.`);
    if (size(help) > L.help) bad(`${at}의 help는 ${L.help}자까지입니다.`);
    return { key, label, kind, value, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), ...(step !== undefined ? { step } : {}), ...(unit ? { unit } : {}), ...(v.slider === true ? { slider: true } : {}), ...(help ? { help } : {}) };
  });

  // 대시보드 때의 이름(widgets)으로 보내도 받는다.
  const rawBlocks = list(input.blocks ?? input.widgets, "blocks", L.blocks);
  if (!rawBlocks.length) bad("blocks에 조각을 1개 이상 넣어 주세요.");
  const blocks = rawBlocks.map((b, i): AppBlock => {
    const at = `blocks의 ${i + 1}번째`;
    const blockTitle = clean(b.title);
    if (!blockTitle || size(blockTitle) > L.title) bad(`${at}의 title은 1~${L.title}자여야 합니다.`);
    const note = clean(b.note);
    if (size(note) > L.note) bad(`${at}의 note는 ${L.note}자까지입니다.`);
    const format = b.format === undefined ? undefined : FORMATS.includes(b.format as string) ? (b.format as AppFormat) : bad(`${at}의 format은 ${FORMATS.join(", ")} 중 하나여야 합니다.`);
    const rest = { ...(format ? { format } : {}), ...(note ? { note } : {}) };
    if (b.type === "result") return { type: "result", title: blockTitle, expr: checkExpr(b.expr, `${at}(result)의 expr`, keys), ...rest };
    if (b.type === "meter") return { type: "meter", title: blockTitle, value: checkExpr(b.value, `${at}(meter)의 value`, keys), goal: checkExpr(b.goal, `${at}(meter)의 goal`, keys), ...rest };
    if (!SQL_TYPES.includes(b.type as string)) bad(`${at}의 type은 ${[...SQL_TYPES, "result", "meter"].join(", ")} 중 하나여야 합니다.`);
    const sql = typeof b.sql === "string" ? b.sql.trim() : "";
    if (!sql) bad(`${at}(${String(b.type)})에 sql이 없습니다. 계산식으로 보여 주려면 type을 result나 meter로 하세요.`);
    if (format === "months") bad(`${at}: months는 result와 meter에서만 쓸 수 있습니다.`);
    return { type: b.type as SqlBlock["type"], title: blockTitle, sql, ...(rest as Pick<SqlBlock, "format" | "note">) };
  });
  return { title, ...(about ? { about } : {}), ...(icon ? { icon } : {}), ...(tone ? { tone } : {}), inputs, values, blocks };
}

/** 정의 안의 SQL들. 서버가 저장 전에 돌려 볼 때 쓴다. */
export const sqlOf = (spec: Pick<AppSpec, "values" | "blocks">) => [...spec.values.map((v) => v.sql), ...spec.blocks.filter(isSql).map((b) => b.sql)];

/** 입력 하나의 값을 범위 안으로 다듬는다. 숫자가 아니면 거절한다. */
export function cleanInput(input: AppInput, raw: unknown): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw.replace(/,/g, "")) : NaN;
  if (!Number.isFinite(n)) throw new AppError(`"${input.label}"에는 숫자를 넣어 주세요.`);
  const least = input.min ?? (input.kind === "percent" ? -100 : 0), most = input.max ?? (input.kind === "percent" ? 1_000 : 1e13);
  return Math.min(most, Math.max(least, n));
}

/** 입력의 기본값. 식이면 원장에서 읽은 값으로 계산하고, 계산할 수 없으면 null. */
export function defaultOf(input: AppInput, values: ExprEnv): number | null {
  if (typeof input.value === "number") return input.value;
  try {
    const v = compile(input.value).evaluate(values);
    return v === null ? null : Math.min(input.max ?? Infinity, Math.max(input.min ?? -Infinity, v));
  } catch { return null; }
}

/** 계산에 쓰는 이름표: 원장에서 읽은 값 + 입력값(사용자가 정한 값, 없으면 기본값). */
export function envOf(spec: Pick<AppSpec, "inputs">, values: ExprEnv, state: Record<string, number>): ExprEnv {
  const env: ExprEnv = { ...values };
  for (const i of spec.inputs) env[i.key] = state[i.key] ?? defaultOf(i, values);
  return env;
}

/** 계산 조각 하나를 계산한다. meter는 값과 목표를 함께 돌려준다. 모르는 값이 섞였으면 null. */
export function evaluateBlock(block: CalcBlock, env: ExprEnv): { value: number | null; goal?: number | null } {
  const calc = (expr: string) => { try { return compile(expr).evaluate(env); } catch { return null; } };
  return block.type === "result" ? { value: calc(block.expr) } : { value: calc(block.value), goal: calc(block.goal) };
}
