// 질문 카드: 에이전트가 물은 것(ask_user 도구)을 눌러 고르거나 직접 적어 답한다.
// 답을 보내면 카드는 고른 답의 요약으로 접히고, 답은 여느 메시지처럼 내 말풍선으로 남는다.
import { useEffect, useId, useRef, useState } from "react";
import { answerValue, grouped, SKIP_LABEL } from "../../src/core/ask.ts";
import { wonShort, type AskAnswer, type AskPart, type AskQuestion, type Part, type StreamEvent } from "./api.ts";
import { EMPTY_DRAFT, pick, remaining, toAnswers, toggleSkip, write, type Draft } from "./ask-draft.ts";
import { useLeaving } from "./ui.tsx";

type AskEvent = Omit<Extract<StreamEvent, { type: "ask" }>, "type">;
/** 카드의 상태가 바뀌었다는 알림을 대화 조각에 반영한다. 그 카드가 없으면 받은 목록을 그대로 돌려준다. */
export function patchAsk(parts: Part[], e: AskEvent): Part[] {
  if (!parts.some((p) => p.type === "ask" && p.askId === e.askId)) return parts;
  return parts.map((p) => (p.type === "ask" && p.askId === e.askId ? { ...p, status: e.status, ...(e.answers ? { answers: e.answers } : {}) } : p));
}

const CLOSED: Record<Exclude<AskPart["status"], "open">, string> = { answered: "답을 보냈어요", dismissed: "직접 답하셨어요", replaced: "질문이 바뀌었어요" };

type Props = {
  part: AskPart;
  /** 답을 보낸다. 받지 못했으면 이유를 담아 거절한다. */
  onAnswer: (askId: string, answers: AskAnswer[]) => Promise<void>;
};

export function AskCard({ part, onAnswer }: Props) {
  // 화면에 보이는 모습. 상태가 바뀌면(답함·직접 답함·질문이 바뀜) 앞의 모습을 옅게 지운 뒤 접힌 모습으로 바꾼다.
  const [shown, setShown] = useState(part.status);
  const latest = useRef(part.status);
  latest.current = part.status;
  const { leaving, close } = useLeaving(() => setShown(latest.current));
  useEffect(() => { if (part.status !== shown) close(); }, [part.status, shown]); // eslint-disable-line react-hooks/exhaustive-deps

  const [drafts, setDrafts] = useState<Draft[]>(() => part.questions.map(() => EMPTY_DRAFT));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (shown !== "open") {
    return (
      <div key="closed" className="askc closed">
        <p className="askc-state">{shown === "answered" && <span className="check" aria-hidden="true">✓</span>}{CLOSED[shown]}</p>
        {shown === "answered" && part.answers ? (
          <dl className="askc-sum">
            {part.answers.map((a) => <div key={a.index}><dt>{part.questions[a.index].header}</dt><dd>{answerValue(part.questions[a.index], a)}</dd></div>)}
          </dl>
        ) : (
          <ul className="askc-asked">{part.questions.map((q) => <li key={q.header}>{q.question}</li>)}</ul>
        )}
      </div>
    );
  }

  const left = remaining(part.questions, drafts);
  const submit = async () => {
    if (left > 0 || busy) return;
    setBusy(true);
    setError("");
    try {
      await onAnswer(part.askId, toAnswers(part.questions, drafts));
      // 성공하면 카드의 상태가 바뀌어 요약으로 접힌다. 그때까지 입력은 잠가 둔다.
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div key="open" className={`askc${leaving ? " leaving" : ""}`} role="group" aria-label="질문" aria-busy={busy}>
      {part.note && <p className="askc-note">{part.note}</p>}
      <fieldset disabled={busy || leaving}>
        {part.questions.map((q, i) => (
          <Question key={q.header} q={q} draft={drafts[i]} onChange={(d) => { setError(""); setDrafts((all) => all.map((x, k) => (k === i ? d : x))); }} />
        ))}
      </fieldset>
      {error && <div className="err" role="alert">{error}</div>}
      <p className="askc-hint" aria-live="polite">{left === 0 ? "" : part.questions.length === 1 ? "답을 고르거나 적어 주세요" : `${left}개가 남았어요`}</p>
      <button className="btn primary block" disabled={left > 0 || busy} onClick={() => void submit()}>
        {busy ? <><span className="spin" aria-hidden="true" />보내는 중…</> : error ? "다시 보내기" : "답 보내기"}
      </button>
    </div>
  );
}

function Question({ q, draft, onChange }: { q: AskQuestion; draft: Draft; onChange: (d: Draft) => void }) {
  const id = useId();
  const box = q.input;
  // 설명이 붙은 선택지는 한 줄에 하나씩, 짧은 선택지는 나란히 놓고 자리가 모자라면 다음 줄로 넘긴다.
  const rows = q.options.some((o) => o.description);
  const amount = box && box.kind === "amount";
  // 금액은 억·만 단위로 한 번 더 읽어 준다 (자릿수를 잘못 넣지 않게). 원으로 바꿀 수 있는 단위일 때만.
  const toWon = amount ? (box.unit === "만원" ? 10_000 : box.unit === "원" ? 1 : 0) : 0;
  return (
    <section className={`askq${draft.skipped ? " skipped" : ""}`} role="group" aria-labelledby={id}>
      <div className="askq-head"><span className="tag blue">{q.header}</span>{q.multiSelect && <span className="tag">여러 개 선택</span>}</div>
      <p className="askq-text" id={id}>{q.question}</p>
      {q.options.length > 0 && (
        <div className={`askq-opts${rows ? " rows" : ""}`}>
          {q.options.map((o) => {
            const on = draft.selected.includes(o.label);
            return (
              <button type="button" key={o.label} className="askq-opt" aria-pressed={on} onClick={() => onChange(pick(q, draft, o.label))}>
                {q.multiSelect && <span className="askq-box" aria-hidden="true">{on && <i>✓</i>}</span>}
                <span className="askq-label">{o.label}{o.description && <small>{o.description}</small>}</span>
              </button>
            );
          })}
        </div>
      )}
      {box && (
        <label className="askq-input">
          <input
            type="text" inputMode={box.kind === "amount" ? "numeric" : box.kind === "number" ? "decimal" : "text"} enterKeyHint="done" autoComplete="off"
            value={amount ? grouped(draft.text) : draft.text}
            placeholder={box.placeholder ?? (box.kind === "text" ? (q.options.length ? "직접 입력" : "답을 적어 주세요") : "숫자만 입력")}
            aria-label={`${q.header} ${q.options.length ? "직접 입력" : "입력"}${box.unit ? ` (${box.unit})` : ""}`}
            onChange={(e) => onChange(write(q, draft, e.target.value))}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }}
            onFocus={(e) => reveal(e.currentTarget)}
          />
          {box.unit && <span className="askq-unit" aria-hidden="true">{box.unit}</span>}
        </label>
      )}
      {toWon > 0 && <p className="amount-read" aria-live="polite">{draft.text ? wonShort(Number(draft.text) * toWon) : ""}</p>}
      <button type="button" className="askq-skip" aria-pressed={draft.skipped} onClick={() => onChange(toggleSkip(draft))}>
        <span className="askq-box round" aria-hidden="true">{draft.skipped && <i>✓</i>}</span>{SKIP_LABEL}
      </button>
    </section>
  );
}

/** 입력 칸을 누르면 화면 자판이 올라와도 그 칸이 가려지지 않게 보이는 자리로 옮긴다. 자판이 다 올라온 뒤에 한 번 더 한다. */
function reveal(el: HTMLElement) {
  el.scrollIntoView({ block: "nearest" });
  window.setTimeout(() => { if (document.activeElement === el) el.scrollIntoView({ block: "nearest" }); }, 320);
}
