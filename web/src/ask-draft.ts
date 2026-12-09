// 질문 카드에서 고르고 적는 동안의 상태와 규칙. 화면(Ask.tsx)이 쓰고, DOM 없이 그대로 테스트한다(tests/ask.test.ts).
import type { AskAnswer, AskQuestion } from "../../src/core/ask.ts";

/** 질문 하나에 지금까지 고르고 적은 것. text는 입력 칸의 글(금액은 쉼표 없는 숫자)이다. */
export type Draft = { selected: string[]; text: string; skipped: boolean };
export const EMPTY_DRAFT: Draft = { selected: [], text: "", skipped: false };

/** 입력 칸에 적은 글을 종류에 맞게 다듬는다: 금액은 숫자만, 숫자는 숫자·소수점·음수 부호만 남긴다. */
export function tidy(q: AskQuestion, raw: string): string {
  if (!q.input || q.input.kind === "text") return raw.slice(0, 300);
  if (q.input.kind === "amount") return raw.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 13);
  return raw.replace(/[^\d.-]/g, "").slice(0, 16);
}

/** 선택지를 눌렀다. 여러 개 고르기는 켜고 끄고, 하나만 고르기는 그것만 남기고 적은 글을 지운다(다시 누르면 푼다). */
export function pick(q: AskQuestion, d: Draft, label: string): Draft {
  if (q.multiSelect) return { ...d, skipped: false, selected: d.selected.includes(label) ? d.selected.filter((x) => x !== label) : [...d.selected, label] };
  return { selected: d.selected[0] === label ? [] : [label], text: "", skipped: false };
}

/** 입력 칸에 적었다. 적기 시작하면 '잘 모르겠어요'를 풀고, 하나만 고르는 질문이면 고른 것도 푼다. 여러 개 고르기에서는 적은 글이 하나 더 보태진다. */
export function write(q: AskQuestion, d: Draft, raw: string): Draft {
  const text = tidy(q, raw);
  return text ? { selected: q.multiSelect ? d.selected : [], text, skipped: false } : { ...d, text };
}

/** '잘 모르겠어요'를 눌렀다. 고르고 적은 것을 비우고, 다시 누르면 처음으로 돌아간다. */
export const toggleSkip = (d: Draft): Draft => (d.skipped ? EMPTY_DRAFT : { ...EMPTY_DRAFT, skipped: true });

/** 보낼 수 있는 글. 숫자 칸에 숫자가 아닌 것(쓰다 만 "-", "1.")이 있으면 아직 적지 않은 것으로 본다. */
export function typed(q: AskQuestion, d: Draft): string {
  const text = d.text.trim();
  return q.input && q.input.kind === "number" && !/^-?\d+(\.\d+)?$/.test(text) ? "" : text;
}

/** 이 질문에 답했는지: 모른다고 했거나, 하나라도 골랐거나, 보낼 수 있는 답을 적었다. */
export const filled = (q: AskQuestion, d: Draft) => d.skipped || d.selected.length > 0 || typed(q, d) !== "";
/** 아직 답하지 않은 질문 수. 0이어야 보낼 수 있다. */
export const remaining = (questions: AskQuestion[], drafts: Draft[]) => questions.filter((q, i) => !filled(q, drafts[i] ?? EMPTY_DRAFT)).length;

/** 서버로 보낼 답. */
export const toAnswers = (questions: AskQuestion[], drafts: Draft[]): AskAnswer[] => questions.map((q, index) => {
  const d = drafts[index] ?? EMPTY_DRAFT;
  if (d.skipped) return { index, selected: [], skipped: true };
  const text = typed(q, d);
  return text ? { index, selected: d.selected, text } : { index, selected: d.selected };
});
