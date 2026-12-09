// 질문 카드: 에이전트가 사용자에게 묻는 질문 묶음과 그 답.
// 여기에는 순수한 규칙만 둔다: 질문 검사, 답 다듬기, 에이전트에게 돌려줄 글, 카드 상태 바꾸기.
// 서버(도구·채팅 실행기)와 화면, 정적 데모의 가짜 서버가 같은 규칙을 쓴다. DB나 Node 전용 기능은 쓰지 않는다.

/** 직접 입력 칸. amount는 금액(기본 단위 만원), number는 숫자, text는 자유로운 글. */
export type AskInput = { kind: "text" | "number" | "amount"; unit?: string; placeholder?: string };
export type AskOption = { label: string; description?: string };
export type AskQuestion = {
  /** 칩으로 보이는 아주 짧은 이름. 답을 에이전트에게 돌려줄 때 줄 머리로도 쓴다. */
  header: string;
  question: string;
  options: AskOption[];
  multiSelect: boolean;
  /** false면 직접 입력 없이 선택지만 고른다. */
  input: AskInput | false;
};
/** 질문 하나의 답. text는 다듬은 값이다 (금액·숫자는 쉼표 없는 숫자). */
export type AskAnswer = { index: number; selected: string[]; text?: string; skipped?: boolean };
/**
 * open: 답을 기다리는 중 / answered: 카드로 답함 / dismissed: 카드를 두고 글로 직접 답함 / replaced: 에이전트가 다시 물어 새 카드로 바뀜.
 */
export type AskStatus = "open" | "answered" | "dismissed" | "replaced";
export type AskPart = { type: "ask"; askId: string; questions: AskQuestion[]; note?: string; status: AskStatus; answers?: AskAnswer[] };

/** 질문마다 자동으로 붙는 건너뛰기 선택지. */
export const SKIP_LABEL = "잘 모르겠어요";
export const AMOUNT_UNIT = "만원";
export const ASK_LIMITS = { questions: 4, options: 5, header: 12, question: 200, label: 24, description: 60, unit: 8, placeholder: 40, note: 200, text: 300 };

/** 질문이나 답을 받을 수 없을 때. status는 HTTP로 돌려줄 상태다. */
export class AskError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const bad = (message: string): never => { throw new AskError(400, message); };

const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
/** 글자 수. 한글·이모지를 한 글자로 센다. */
const size = (s: string) => [...s].length;
const KINDS = ["text", "number", "amount"];

/**
 * 에이전트가 보낸 질문 묶음을 검사하고 다듬는다. 받을 수 없으면 무엇을 고쳐야 하는지 적어 거절한다.
 * 질문에는 선택지나 직접 입력 중 하나는 있어야 한다. '잘 모르겠어요'는 화면이 붙이므로 선택지에 있으면 뺀다.
 */
export function parseAsk(raw: unknown): { questions: AskQuestion[]; note?: string } {
  const L = ASK_LIMITS;
  const input = (raw ?? {}) as { questions?: unknown; note?: unknown };
  if (!Array.isArray(input.questions) || !input.questions.length) return bad("questions에 질문을 1개 이상 넣어 주세요.");
  if (input.questions.length > L.questions) {
    return bad(`질문은 한 번에 ${L.questions}개까지입니다 (${input.questions.length}개를 받았습니다). 답을 바꾸는 중요한 것만 남기고, 나머지는 가정을 밝히고 답하세요.`);
  }
  const seen = new Set<string>();
  const questions = input.questions.map((item: unknown, i): AskQuestion => {
    const q = (item ?? {}) as { header?: unknown; question?: unknown; options?: unknown; multiSelect?: unknown; input?: unknown };
    const at = `${i + 1}번째 질문`;
    const header = clean(q.header), question = clean(q.question);
    if (!header) bad(`${at}: header(칩에 보일 짧은 이름)가 비어 있습니다.`);
    if (size(header) > L.header) bad(`${at}: header는 ${L.header}자까지입니다 ("${header}"는 ${size(header)}자). "연소득"처럼 짧게 줄여 주세요.`);
    if (seen.has(header)) bad(`${at}: header "${header}"가 다른 질문과 겹칩니다. 질문마다 다른 이름을 붙여 주세요.`);
    seen.add(header);
    if (!question) bad(`${at}: question(질문 글)이 비어 있습니다.`);
    if (size(question) > L.question) bad(`${at}: question은 ${L.question}자까지입니다.`);

    if (q.options !== undefined && q.options !== null && !Array.isArray(q.options)) bad(`${at}: options는 목록이어야 합니다.`);
    const options: AskOption[] = [];
    for (const o of (q.options as unknown[] | undefined) ?? []) {
      const label = clean(typeof o === "string" ? o : (o as { label?: unknown } | null)?.label);
      const description = clean((o as { description?: unknown } | null)?.description);
      if (!label) bad(`${at}: 선택지의 label이 비어 있습니다.`);
      if (label === SKIP_LABEL) continue;
      if (size(label) > L.label) bad(`${at}: 선택지 label은 ${L.label}자까지입니다 ("${label}"). 긴 설명은 description에 적어 주세요.`);
      if (size(description) > L.description) bad(`${at}: 선택지 description은 ${L.description}자까지입니다.`);
      if (options.some((x) => x.label === label)) bad(`${at}: 선택지 "${label}"가 두 번 들어 있습니다.`);
      options.push(description ? { label, description } : { label });
    }
    if (options.length > L.options) bad(`${at}: 선택지는 ${L.options}개까지입니다 (${options.length}개를 받았습니다). '${SKIP_LABEL}'는 자동으로 붙습니다.`);

    let answerBox: AskInput | false = { kind: "text" };
    if (q.input === false) answerBox = false;
    else if (q.input !== undefined && q.input !== null) {
      const box = q.input as { kind?: unknown; unit?: unknown; placeholder?: unknown };
      if (typeof box !== "object" || !KINDS.includes(String(box.kind))) bad(`${at}: input은 false이거나 { kind: "text" | "number" | "amount" } 여야 합니다.`);
      const kind = box.kind as AskInput["kind"];
      const unit = kind === "text" ? "" : clean(box.unit) || (kind === "amount" ? AMOUNT_UNIT : "");
      const placeholder = clean(box.placeholder);
      if (size(unit) > L.unit) bad(`${at}: input.unit은 ${L.unit}자까지입니다.`);
      if (size(placeholder) > L.placeholder) bad(`${at}: input.placeholder는 ${L.placeholder}자까지입니다.`);
      answerBox = { kind, ...(unit ? { unit } : {}), ...(placeholder ? { placeholder } : {}) };
    }
    if (!options.length && answerBox === false) bad(`${at}: 선택지(options)나 직접 입력(input) 중 하나는 있어야 합니다.`);
    return { header, question, options, multiSelect: q.multiSelect === true && options.length > 1, input: answerBox };
  });
  const note = clean(input.note);
  if (size(note) > L.note) bad(`note는 ${L.note}자까지입니다.`);
  return note ? { questions, note } : { questions };
}

const DIGITS = /^\d{1,13}$/, NUMBER = /^-?\d{1,15}(\.\d{1,6})?$/;
/** 직접 적은 답을 입력 칸의 종류에 맞게 다듬는다. 금액·숫자는 쉼표를 떼고 숫자만 남긴다. */
function normalizeText(q: AskQuestion, raw: string): string {
  if (q.input === false) return bad(`"${q.header}" 질문은 선택지에서만 고를 수 있습니다.`);
  if (q.input.kind === "text") {
    const text = clean(raw);
    if (size(text) > ASK_LIMITS.text) bad(`"${q.header}" 답은 ${ASK_LIMITS.text}자까지 적을 수 있습니다.`);
    return text;
  }
  const digits = raw.replace(/[\s,]/g, "");
  if (q.input.kind === "amount") {
    if (!DIGITS.test(digits)) bad(`"${q.header}" 금액은 0 이상의 정수로 적어 주세요.`);
    return String(Number(digits));
  }
  if (!NUMBER.test(digits)) bad(`"${q.header}" 답은 숫자로 적어 주세요.`);
  return String(Number(digits));
}

/**
 * 화면이 보낸 답을 질문에 비춰 검사하고 다듬는다. 질문마다 답이 하나씩 있어야 한다 (모르면 skipped).
 * 고른 것은 선택지에 있어야 하고, 하나만 고르는 질문은 고르기와 직접 적기 중 하나만 받는다.
 */
export function normalizeAnswers(questions: AskQuestion[], raw: unknown): AskAnswer[] {
  if (!Array.isArray(raw)) return bad("answers에 질문마다의 답을 넣어 주세요.");
  const given = new Map<number, { selected?: unknown; text?: unknown; skipped?: unknown }>();
  for (const a of raw as ({ index?: unknown } | null)[]) {
    const index = a?.index;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= questions.length) return bad("없는 질문에 대한 답이 들어 있습니다.");
    if (given.has(index)) bad(`"${questions[index].header}" 질문의 답이 두 번 들어 있습니다.`);
    given.set(index, a as object);
  }
  return questions.map((q, index): AskAnswer => {
    const a = given.get(index);
    if (!a) return bad(`"${q.header}" 질문의 답이 없습니다. 모르면 '${SKIP_LABEL}'를 골라 주세요.`);
    if (a.selected !== undefined && !Array.isArray(a.selected)) bad(`"${q.header}" 질문의 selected는 목록이어야 합니다.`);
    const picked = (a.selected as unknown[] | undefined) ?? [];
    for (const label of picked) if (!q.options.some((o) => o.label === label)) bad(`"${q.header}" 질문에 없는 선택지입니다: ${String(label)}`);
    // 선택지에 적힌 순서로 맞춘다 (누른 순서와 상관없이 같은 답은 같은 글이 된다).
    const selected = q.options.map((o) => o.label).filter((label) => picked.includes(label));
    const typed = typeof a.text === "string" ? a.text.trim() : "";
    if (a.skipped === true) {
      if (selected.length || typed) bad(`"${q.header}" 질문은 '${SKIP_LABEL}'와 다른 답을 함께 보낼 수 없습니다.`);
      return { index, selected: [], skipped: true };
    }
    if (!q.multiSelect && selected.length > 1) bad(`"${q.header}" 질문은 하나만 고를 수 있습니다.`);
    if (!q.multiSelect && selected.length && typed) bad(`"${q.header}" 질문은 하나를 고르거나 직접 적거나, 둘 중 하나만 할 수 있습니다.`);
    if (!selected.length && !typed) bad(`"${q.header}" 질문의 답이 비어 있습니다. 모르면 '${SKIP_LABEL}'를 골라 주세요.`);
    return typed ? { index, selected, text: normalizeText(q, typed) } : { index, selected };
  });
}

/** 숫자에 세 자리마다 쉼표를 넣는다. */
export const grouped = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
/** 직접 적은 답을 읽기 좋게: 금액은 세 자리마다 쉼표와 단위(6,200만원), 숫자는 단위만 붙인다(870점). */
export function typedValue(q: AskQuestion, text: string): string {
  if (q.input === false || q.input.kind === "text") return text;
  return `${q.input.kind === "amount" ? grouped(text) : text}${q.input.unit ?? ""}`;
}
/** 질문 하나의 답을 한 줄 값으로. 여러 개를 골랐으면 쉼표로 잇고, 직접 적은 것은 맨 뒤에 둔다. */
export function answerValue(q: AskQuestion, a: AskAnswer): string {
  if (a.skipped) return SKIP_LABEL;
  return [...a.selected, ...(a.text !== undefined ? [typedValue(q, a.text)] : [])].join(", ");
}
/** 에이전트에게 사용자 메시지로 돌려줄 글. 질문마다 한 줄씩 "이름: 답". */
export const answerText = (questions: AskQuestion[], answers: AskAnswer[]) =>
  answers.map((a) => `${questions[a.index].header}: ${answerValue(questions[a.index], a)}`).join("\n");

// ── 카드 상태 ─────────────────────────────────────────────────────────────
const CLOSED: Record<Exclude<AskStatus, "open">, string> = {
  answered: "이미 답한 질문입니다.",
  dismissed: "글로 직접 답하신 뒤라 이 질문은 닫혔습니다.",
  replaced: "질문이 바뀌었습니다. 새 질문에 답해 주세요.",
};

/** 대화 조각들에서 질문 카드만 고른다. */
export const asksIn = (parts: readonly { type: string }[]): AskPart[] => parts.filter((p): p is AskPart => p.type === "ask");

/**
 * 열려 있는 카드를 닫는다. replaced: 에이전트가 다시 물었다 / dismissed: 사용자가 카드 대신 글로 답했다.
 * 상태가 바뀐 카드를 돌려준다. 이미 닫힌 카드는 그대로 둔다.
 */
export function closeOpenAsks(asks: AskPart[], to: "replaced" | "dismissed"): AskPart[] {
  const changed = asks.filter((a) => a.status === "open");
  for (const a of changed) a.status = to;
  return changed;
}

/**
 * 카드에 답해도 되는지 보고, 다듬은 답과 에이전트에게 보낼 글을 돌려준다. 상태는 바꾸지 않는다 (보낸 뒤 markAnswered로 바꾼다).
 * 없는 카드, 이미 답했거나 닫힌 카드, 맞지 않는 답은 거절한다.
 */
export function prepareAnswer(asks: AskPart[], askId: string, raw: unknown): { ask: AskPart; answers: AskAnswer[]; text: string } {
  const ask = asks.find((a) => a.askId === askId);
  if (!ask) throw new AskError(404, "질문을 찾을 수 없습니다.");
  if (ask.status !== "open") throw new AskError(409, CLOSED[ask.status]);
  const answers = normalizeAnswers(ask.questions, raw);
  return { ask, answers, text: answerText(ask.questions, answers) };
}

export function markAnswered(ask: AskPart, answers: AskAnswer[]) {
  ask.status = "answered";
  ask.answers = answers;
}
