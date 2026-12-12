import { chartText, type ChartPart } from "../core/chat-chart.ts";
// 채팅 세션 실행기. 에이전트 실행은 요청과 분리된 백그라운드 작업이라
// 연결이 끊겨도 답은 서버에서 계속 만들고, 다시 접속하면 진행 중인 답을 이어 받는다.
//  - 답하는 중에 들어온 메시지는 대기열에 두었다가 차례대로 보낸다.
//  - 구독 사용량 한도에 걸리면 다른 엔진으로 넘겨 이어 가고, 그 이유를 대화에 적는다.
//  - 실행마다 기록을 남겨, 서버가 꺼졌다 켜지면 끊긴 답을 대화에 남기고 이어 갈 수 있게 한다.
//  - 에이전트가 띄운 질문 카드(ask_user)는 답의 한 조각으로 남고, 카드로 보낸 답은 여느 메시지와 같은 길로 간다.
import { all, get, run, now, newId } from "../core/db.ts";
import { ENGINES, otherEngine, type EngineName } from "../agent/engines.ts";
import {
  cooldownUntil, createRun, finishRun, handoffPreamble, reconcileRuns, RESUME_PROMPT, saveProgress, startRun,
  type RunTrigger, type RunUsage, type TranscriptLine,
} from "../agent/runs.ts";
import { realEstate, toolStep, webResearch, type UiEvent } from "../agent/tools.ts";
import { asksIn, closeOpenAsks, markAnswered, prepareAnswer, type AskAnswer, type AskPart, type AskStatus } from "../core/ask.ts";
import type { CardsPart } from "../core/cards.ts";
import { settings } from "./settings.ts";
import { inlineText, resolveUploads, uploadPath, type Upload } from "./uploads.ts";

export type Part =
  | ChartPart
  | { type: "text"; text: string }
  /** 사용자가 붙인 파일. 화면은 이름표(사진은 작은 그림)로 보여 준다. */
  | { type: "file"; id: string; name: string; kind: Upload["kind"] }
  /**
   * label: 진행 표시에 쓸 말을 서버가 정해 준 도구("네이버에서 찾아보는 중" 등). 없으면 화면이 도구 이름으로 고른다.
   * detail: 그 옆에 보여 줄 짧은 내용 (검색어, 읽는 사이트).
   */
  | { type: "tool"; id: string; name: string; status: "start" | "done" | "error"; input?: unknown; label?: string; detail?: string }
  | { type: "approval"; approvalId: string }
  | { type: "dashboard"; dashboardId: string; title: string }
  /** 에이전트가 띄운 질문 카드. 상태와 (답했으면) 답이 함께 남는다. */
  | AskPart
  /** 에이전트가 웹에서 찾은 것을 보여 주는 카드 묶음 (show_cards). */
  | CardsPart
  /** open-toss가 덧붙이는 안내 (엔진 전환 이유 등). 에이전트에게는 보내지 않는다. */
  | { type: "note"; text: string }
  /** 서버가 꺼져 답이 여기서 끊겼다는 표시. 화면은 '이어서 하기'를 보여 준다. */
  | { type: "cut" }
  | { type: "error"; text: string };

export type QueueItem = { id: string; text: string; files: number };
export type StreamEvent =
  | { type: "snapshot"; running: boolean; parts: Part[]; queue: QueueItem[]; startedAt: number | null }
  | { type: "parts"; parts: Part[]; startedAt: number }
  | { type: "queue"; queue: QueueItem[] }
  /** 질문 카드의 상태가 바뀌었다 (답함, 글로 직접 답함, 새 질문으로 바뀜). 진행 중인 답 속의 카드든 지난 답 속의 카드든 이 이벤트로 알린다. */
  | { type: "ask"; askId: string; status: AskStatus; answers?: AskAnswer[] }
  | { type: "data_changed" }
  | { type: "done" };

type Live = { runId: string; parts: Part[]; abort: AbortController; savedAt: number; timedOut: boolean; startedAt: number };
const live = new Map<string, Live>();
const listeners = new Map<string, Set<(e: StreamEvent) => void>>();

/** 한 번의 답이 이보다 길어지면 멈춘다. 막힌 실행이 대화를 영영 붙잡지 않게 한다. */
const TURN_LIMIT_MS = 20 * 60_000;
/** 서버가 꺼져 있던 시간이 이보다 길면, 기다리던 메시지는 보내지 않고 대화에 남겨 둔다. */
const QUEUE_GRACE_MS = 10 * 60_000;
const MAX_QUEUE = 10;

let mcpUrlFor: (sessionId: string) => string = () => { throw new Error("채팅 실행기가 아직 준비되지 않았습니다."); };
/** 대화마다 쓰는 MCP 주소를 만드는 방법을 서버가 알려 준다. */
export const configure = (options: { mcpUrl: (sessionId: string) => string }) => { mcpUrlFor = options.mcpUrl; };

const idsOf = (json: string | null): string[] => { try { return json ? (JSON.parse(json) as string[]) : []; } catch { return []; } };
const queueOf = (sessionId: string): QueueItem[] =>
  all<{ id: string; display: string; attachments: string | null }>("SELECT id, display, attachments FROM chat_queue WHERE session_id = ? ORDER BY created_at, rowid", sessionId)
    .map((q) => ({ id: q.id, text: q.display, files: idsOf(q.attachments).length }));

export function subscribe(sessionId: string, fn: (e: StreamEvent) => void) {
  const set = listeners.get(sessionId) ?? new Set();
  set.add(fn);
  listeners.set(sessionId, set);
  run("UPDATE chat_session SET unread = 0 WHERE id = ? AND unread = 1", sessionId);
  const l = live.get(sessionId);
  fn({ type: "snapshot", running: !!l, parts: l?.parts ?? [], queue: queueOf(sessionId), startedAt: l?.startedAt ?? null });
  return () => set.delete(fn);
}

const broadcast = (sessionId: string, e: StreamEvent) => listeners.get(sessionId)?.forEach((fn) => fn(e));

/**
 * 도구가 실행 중에 UI로 보내는 이벤트(승인 카드, 새 대시보드, 질문 카드, 데이터 변경).
 * 화면에 실렸으면 true. 답하는 중이 아니면 끼울 답이 없으므로 false다.
 */
export function emitUi(sessionId: string | null, e: UiEvent): boolean {
  if (!sessionId) return false;
  if (e.type === "data_changed") { broadcast(sessionId, e); return true; }
  const l = live.get(sessionId);
  if (!l) return false;
  if (e.type === "ask") {
    // 한 대화에 열린 질문 카드는 하나다. 다시 물으면 앞의 카드는 '바뀜'으로 닫는다.
    closeAsks(sessionId, "replaced");
    l.parts.push({ ...e, status: "open" });
    // 서버가 꺼져도 카드가 남도록 바로 적어 둔다.
    saveProgress(l.runId, l.parts);
  } else l.parts.push(e);
  broadcast(sessionId, { type: "parts", parts: l.parts, startedAt: l.startedAt });
  return true;
}

// ── 질문 카드 ─────────────────────────────────────────────────────────────
// 카드는 답의 한 조각이다. 답하는 중이면 진행 중인 답에, 끝났으면 저장된 메시지에 들어 있다.
type AskRef = { part: AskPart; /** 바꾼 상태를 저장한다. */ commit: () => void };
function askRefs(sessionId: string): AskRef[] {
  const refs: AskRef[] = [];
  const l = live.get(sessionId);
  if (l) for (const part of asksIn(l.parts)) refs.push({ part, commit: () => saveProgress(l.runId, l.parts) });
  const rows = all<{ id: string; parts: string }>(`SELECT id, parts FROM chat_message WHERE session_id = ? AND role = 'assistant' AND parts LIKE '%"type":"ask"%'`, sessionId);
  for (const row of rows) {
    let parts: Part[];
    try { parts = JSON.parse(row.parts) as Part[]; } catch { continue; }
    for (const part of asksIn(parts)) refs.push({ part, commit: () => run("UPDATE chat_message SET parts = ? WHERE id = ?", JSON.stringify(parts), row.id) });
  }
  return refs;
}

/** 열려 있는 질문 카드를 닫고(새 질문으로 바뀜 / 글로 직접 답함), 보고 있는 화면들에 알린다. */
function closeAsks(sessionId: string, to: "replaced" | "dismissed") {
  for (const ref of askRefs(sessionId)) {
    if (!closeOpenAsks([ref.part], to).length) continue;
    ref.commit();
    broadcast(sessionId, { type: "ask", askId: ref.part.askId, status: to });
  }
}

/**
 * 질문 카드의 답을 받는다. 답을 검사해 카드를 '답함'으로 바꾸고, 질문마다 한 줄로 적은 글을 여느 메시지와 같은 길(send)로 보낸다.
 * 그래서 답하는 중이면 줄을 서고, 엔진 전환과 재시작 복구도 다른 메시지와 똑같이 적용된다.
 * 돌려주는 text는 에이전트에게 보낸 글, answers는 다듬은 답이다 (화면이 카드를 요약으로 접을 때 쓴다).
 */
export function answerAsk(input: { sessionId: string; askId: string; answers: unknown; engine?: EngineName }): { status: "started" | "queued" | "duplicate"; text: string; answers: AskAnswer[] } {
  const refs = askRefs(input.sessionId);
  const { ask, answers, text } = prepareAnswer(refs.map((r) => r.part), input.askId, input.answers);
  // 먼저 보낸다. 보내지 못하면(대기열이 가득 참 등) 카드는 열린 채로 두어 다시 보낼 수 있게 한다.
  const sent = send({ sessionId: input.sessionId, display: text, prompt: text, engine: input.engine, keepAsk: true });
  markAnswered(ask, answers);
  refs.find((r) => r.part === ask)!.commit();
  broadcast(input.sessionId, { type: "ask", askId: ask.askId, status: "answered", answers });
  return { ...sent, text, answers };
}

export const isRunning = (sessionId: string) => live.has(sessionId);
export const stop = (sessionId: string) => live.get(sessionId)?.abort.abort();

export function createSession(engine?: EngineName, title = "새 대화") {
  const id = newId("chat");
  run("INSERT INTO chat_session (id, title, engine, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", id, title, engine ?? settings().engine, now(), now());
  return id;
}

export const listSessions = () =>
  all("SELECT id, title, engine, updated_at, unread FROM chat_session ORDER BY updated_at DESC LIMIT 50");
export const unreadSessions = () => get<{ n: number }>("SELECT COUNT(*) AS n FROM chat_session WHERE unread = 1")!.n;

export function sessionMessages(sessionId: string) {
  return all<{ id: string; role: string; parts: string; created_at: string }>(
    "SELECT id, role, parts, created_at FROM chat_message WHERE session_id = ? ORDER BY created_at, rowid", sessionId,
  ).map((m) => ({ ...m, parts: JSON.parse(m.parts) as Part[] }));
}

const saveMessage = (sessionId: string, role: "user" | "assistant", parts: Part[], clientId: string | null = null) =>
  run("INSERT INTO chat_message (id, session_id, role, parts, client_id, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId("msg"), sessionId, role, JSON.stringify(parts), clientId, now());

/** 백그라운드 작업의 결과를 새 대화로 남긴다. 사용자가 열어 보고 그 자리에서 이어 물을 수 있다. */
export function postResult(input: { title: string; text: string; engine: EngineName; engineSessionId: string | null }): string {
  const id = createSession(input.engine, input.title.slice(0, 40));
  run("UPDATE chat_session SET engine_session_id = ?, unread = 1 WHERE id = ?", input.engineSessionId, id);
  saveMessage(id, "assistant", [{ type: "text", text: input.text }]);
  return id;
}

const clock = (at: number) => new Date(at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
const transcript = (sessionId: string): TranscriptLine[] =>
  sessionMessages(sessionId).map((m) => ({
    role: m.role as "user" | "assistant",
    text: m.parts.map((p) => (p.type === "text" ? p.text : p.type === "file" ? `[첨부 파일: ${p.name}]` : p.type === "ask" ? `[질문 카드: ${p.questions.map((q) => `${q.header} — ${q.question}`).join(" / ")}]`
      : p.type === "chart" ? chartText(p) : p.type === "cards" ? `[카드: ${p.cards.map((c) => `${c.title}${c.subtitle ? ` — ${c.subtitle}` : ""} (${c.url})`).join(" / ")}]` : "")).join("\n"),
  }));

/**
 * 어느 엔진으로 답할지 정한다. 고른 엔진이 한도로 쉬는 중이고 다른 엔진이 쓸 수 있으면 그쪽으로 넘긴다.
 * 넘기지 않는 경우에도 그 이유를 돌려주어 사용자에게 보여 준다.
 */
export function chooseEngine(wanted: EngineName, at = Date.now(), failover = settings().engineFailover): { engine: EngineName; note?: string } {
  const until = cooldownUntil(wanted, at);
  if (!until) return { engine: wanted };
  const other = otherEngine(wanted);
  const label = ENGINES[wanted].label, otherLabel = ENGINES[other].label;
  if (!failover) return { engine: wanted, note: `${label}가 사용량 한도로 쉬는 중일 수 있어요 (${clock(until)}에 풀림). 다른 AI로 자동 전환은 설정에서 꺼져 있습니다.` };
  const otherUntil = cooldownUntil(other, at);
  if (otherUntil) return { engine: wanted, note: `${label}와 ${otherLabel} 모두 사용량 한도로 쉬는 중이에요. ${clock(Math.min(until, otherUntil))} 이후에 다시 시도해 주세요.` };
  return { engine: other, note: `${label}가 사용량 한도로 쉬는 중이라 ${otherLabel}로 답합니다. ${label}는 ${clock(until)}에 풀려요.` };
}

export type SendInput = {
  sessionId: string;
  /** 사용자에게 보이는 글. */
  display: string;
  /** 엔진에 실제로 보내는 글 (프리셋은 display보다 길다). */
  prompt: string;
  engine?: EngineName;
  /** 함께 보내는 첨부 파일의 번호 (먼저 /api/uploads로 올린 것). */
  attachments?: string[];
  /** 보낸 쪽이 붙인 메시지 번호. 같은 번호가 다시 오면(통신이 끊겨 다시 보낸 경우) 한 번만 받는다. */
  clientId?: string;
  /** 열려 있는 질문 카드를 그대로 둔다 (카드로 보낸 답, '이어서 하기'). 사용자가 직접 적은 메시지는 열린 카드를 닫는다. */
  keepAsk?: boolean;
};

/** 메시지를 받는다. 답하는 중이면 대기열에 두고, 아니면 바로 답하기 시작한다. */
export function send(input: SendInput): { status: "started" | "queued" | "duplicate" } {
  const session = get<{ id: string }>("SELECT id FROM chat_session WHERE id = ?", input.sessionId);
  if (!session) throw new Error("대화를 찾을 수 없습니다.");
  if (input.clientId) {
    const seen = get("SELECT 1 FROM chat_message WHERE session_id = ? AND client_id = ? UNION ALL SELECT 1 FROM chat_queue WHERE session_id = ? AND client_id = ?",
      session.id, input.clientId, session.id, input.clientId);
    if (seen) return { status: "duplicate" };
  }
  const files = resolveUploads(input.attachments); // 없는 파일이면 줄을 세우기 전에 알린다
  const busy = live.has(session.id);
  if (busy && queueOf(session.id).length >= MAX_QUEUE) throw new Error(`기다리는 메시지가 ${MAX_QUEUE}개입니다. 답이 끝난 뒤에 보내 주세요.`);
  // 질문 카드가 열려 있는데 글로 적어 보냈으면 그 글이 답이다. 카드는 '직접 답함'으로 닫고 메시지는 그대로 보낸다.
  if (!input.keepAsk) closeAsks(session.id, "dismissed");
  if (busy) {
    run("INSERT INTO chat_queue (id, session_id, client_id, display, prompt, engine, attachments, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      newId("q"), session.id, input.clientId ?? null, input.display, input.prompt, input.engine ?? null, files.length ? JSON.stringify(files.map((f) => f.id)) : null, now());
    broadcast(session.id, { type: "queue", queue: queueOf(session.id) });
    return { status: "queued" };
  }
  startTurn(input, "user");
  return { status: "started" };
}

/** 기다리는 메시지 하나를 지운다. */
export function removeQueued(sessionId: string, queueId: string) {
  run("DELETE FROM chat_queue WHERE id = ? AND session_id = ?", queueId, sessionId);
  broadcast(sessionId, { type: "queue", queue: queueOf(sessionId) });
}

/** 기다리는 메시지를 지금 보낸다: 맨 앞으로 옮기고, 하던 답은 멈춘다. */
export function sendNow(sessionId: string, queueId: string) {
  run("UPDATE chat_queue SET created_at = '0' WHERE id = ? AND session_id = ?", queueId, sessionId);
  broadcast(sessionId, { type: "queue", queue: queueOf(sessionId) });
  if (live.has(sessionId)) stop(sessionId); else drain(sessionId);
}

/** 서버가 꺼져 끊긴 답을 이어 가게 한다. */
export function resume(sessionId: string): { status: "started" | "queued" | "duplicate" } {
  return send({ sessionId, display: "이어서 해 줘", prompt: RESUME_PROMPT, keepAsk: true });
}

function drain(sessionId: string) {
  if (live.has(sessionId)) return;
  const next = get<{ id: string; client_id: string | null; display: string; prompt: string; engine: EngineName | null; attachments: string | null }>(
    "SELECT * FROM chat_queue WHERE session_id = ? ORDER BY created_at, rowid LIMIT 1", sessionId,
  );
  if (!next) return;
  run("DELETE FROM chat_queue WHERE id = ?", next.id);
  broadcast(sessionId, { type: "queue", queue: queueOf(sessionId) });
  startTurn({ sessionId, display: next.display, prompt: next.prompt, engine: next.engine ?? undefined, clientId: next.client_id ?? undefined, attachments: idsOf(next.attachments) }, "queue");
}

function startTurn(input: SendInput, trigger: RunTrigger) {
  const session = get<{ id: string; title: string; engine: EngineName; engine_session_id: string | null }>(
    "SELECT * FROM chat_session WHERE id = ?", input.sessionId,
  )!;
  // 줄을 서 있는 동안 파일이 지워졌으면 파일 없이 보낸다.
  let files: Upload[] = [];
  try { files = resolveUploads(input.attachments); } catch { /* 아래에서 글만 보낸다 */ }
  const hasPdf = files.some((f) => f.kind === "pdf");
  const picked = chooseEngine(input.engine ?? session.engine);
  let engine = picked.engine;
  // PDF를 읽지 못하는 엔진이면 읽을 수 있는 쪽으로 넘긴다. 넘길 수 없으면 아래에서 이유를 적고 멈춘다.
  let pdfBlocked = false;
  if (hasPdf && !ENGINES[engine].readsPdf) {
    const other = otherEngine(engine);
    if (ENGINES[other].readsPdf && !cooldownUntil(other)) {
      picked.note = `PDF는 ${ENGINES[other].label}만 읽을 수 있어 ${ENGINES[other].label}로 답합니다.`;
      engine = other;
    } else pdfBlocked = true;
  }
  // 엔진을 바꾸면 엔진 쪽 대화 기록은 이어지지 않는다 (엔진마다 따로 보관한다). 그래서 앞의 대화를 요약해 함께 건넨다.
  let engineSessionId = engine === session.engine ? session.engine_session_id : null;
  const before = transcript(session.id);
  const title = session.title === "새 대화" ? input.display.slice(0, 40) : session.title;
  run("UPDATE chat_session SET engine = ?, engine_session_id = ?, title = ?, updated_at = ? WHERE id = ?", engine, engineSessionId, title, now(), session.id);
  saveMessage(session.id, "user", [...files.map((f): Part => ({ type: "file", id: f.id, name: f.name, kind: f.kind })), { type: "text", text: input.display }], input.clientId ?? null);
  const media = files.filter((f) => f.kind !== "text").map((f) => ({ path: uploadPath(f.id), mime: f.mime, name: f.name, kind: f.kind as "image" | "pdf" }));
  const attachedText = inlineText(files);

  let runId = createRun({ kind: "chat", trigger, sessionId: session.id, engine, title: input.display });
  const state: Live = { runId, parts: picked.note ? [{ type: "note", text: picked.note }] : [], abort: new AbortController(), savedAt: 0, timedOut: false, startedAt: Date.now() };
  live.set(session.id, state);
  const push = () => {
    broadcast(session.id, { type: "parts", parts: state.parts, startedAt: state.startedAt });
    if (Date.now() - state.savedAt > 2000) { state.savedAt = Date.now(); saveProgress(state.runId, state.parts); }
  };
  const timer = setTimeout(() => { state.timedOut = true; state.abort.abort(); }, TURN_LIMIT_MS);
  // 웹 조사는 답하는 동안에만 쓸 수 있다. 횟수 제한은 답변마다 새로 세고, 답이 끝나면 브라우저를 닫는다.
  webResearch.beginRun(session.id);
  // 실거래가 조회도 답하는 동안에만 쓸 수 있고, 내려받기 횟수를 답변마다 새로 센다.
  realEstate.beginRun(session.id);

  void (async () => {
    let usage: RunUsage = {};
    let failure: { error: string; code: string; resetsAt?: number | null } | null = null;
    let switched = engine !== (input.engine ?? session.engine);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        startRun(runId, engine);
        failure = null;
        if (pdfBlocked) {
          const text = `${ENGINES[engine].label}는 PDF를 읽지 못합니다. 입력창의 모델 선택에서 Claude로 바꿔 다시 보내 주세요.`;
          failure = { error: text, code: "unsupported_file" };
          state.parts.push({ type: "error", text });
          push();
          break;
        }
        const prompt = (engineSessionId ? "" : handoffPreamble(before)) + attachedText + input.prompt;
        let limit: { resetsAt: number | null; message: string } | null = null;
        for await (const ev of ENGINES[engine].run({ prompt, attachments: media, mcpUrl: mcpUrlFor(session.id), engineSessionId, signal: state.abort.signal })) {
          if (ev.type === "session") {
            run("UPDATE chat_session SET engine_session_id = ? WHERE id = ?", ev.engineSessionId, session.id);
          } else if (ev.type === "text") {
            const last = state.parts.at(-1);
            if (last?.type === "text") last.text += ev.delta;
            else state.parts.push({ type: "text", text: ev.delta.replace(/^\n+/, "") });
            push();
          } else if (ev.type === "tool") {
            const existing = state.parts.find((p) => p.type === "tool" && p.id === ev.id);
            if (existing && existing.type === "tool") existing.status = ev.status;
            else if (ev.status === "start") {
              state.parts.push({ type: "tool", id: ev.id, name: ev.name, status: "start", input: ev.input, ...toolStep(ev.name, ev.input) });
            }
            push();
          } else if (ev.type === "usage") {
            usage = { turns: ev.turns, inputTokens: ev.inputTokens, outputTokens: ev.outputTokens };
          } else if (ev.type === "limit") {
            limit = ev;
          } else if (ev.type === "error") {
            failure = { error: ev.message, code: "engine_error" };
            state.parts.push({ type: "error", text: ev.message });
            push();
          }
        }
        if (!limit) break;

        // 사용량 한도에 걸렸다. 다른 엔진이 쓸 수 있으면 한 번만 넘겨서 이어 간다.
        const label = ENGINES[engine].label, other = otherEngine(engine), otherLabel = ENGINES[other].label;
        const resets = limit.resetsAt ? ` ${label}는 ${clock(limit.resetsAt)}에 풀려요.` : "";
        const otherUntil = cooldownUntil(other);
        const reason = hasPdf && !ENGINES[other].readsPdf ? `${otherLabel}는 첨부한 PDF를 읽지 못해` : switched ? `${otherLabel}도 이미 한도에 걸려 넘어온 것이라` : !settings().engineFailover ? "다른 AI로 자동 전환이 설정에서 꺼져 있어" : otherUntil ? `${otherLabel}도 사용량 한도로 쉬는 중이라 (${clock(otherUntil)}에 풀림)` : null;
        if (reason) {
          failure = { error: limit.message, code: "usage_limit", resetsAt: limit.resetsAt };
          state.parts.push({ type: "error", text: `${label} 사용량 한도에 도달했습니다. ${reason} 여기서 멈춥니다.${resets}` });
          push();
          break;
        }
        finishRun(runId, { status: "failed", error: limit.message, errorCode: "usage_limit", resetsAt: limit.resetsAt, toolCalls: toolCount(state.parts), usage });
        state.parts.push({ type: "note", text: `${label} 사용량 한도에 도달해 ${otherLabel}로 이어 갑니다.${resets}` });
        engine = other;
        engineSessionId = null;
        switched = true;
        usage = {};
        run("UPDATE chat_session SET engine = ?, engine_session_id = NULL WHERE id = ?", engine, session.id);
        runId = createRun({ kind: "chat", trigger: "failover", sessionId: session.id, engine, title: input.display });
        state.runId = runId;
        push();
      }
    } catch (e) {
      if (!state.abort.signal.aborted) {
        const text = friendlyError(engine, e as Error);
        failure = { error: text, code: "engine_error" };
        state.parts.push({ type: "error", text });
      }
    } finally {
      clearTimeout(timer);
      void webResearch.endRun(session.id).catch(() => {});
      realEstate.endRun(session.id);
      const aborted = state.abort.signal.aborted;
      // 끝난 시점에 아직 '실행 중'으로 남은 도구는 결과를 받지 못한 것이다.
      for (const p of state.parts) if (p.type === "tool" && p.status === "start") p.status = aborted ? "error" : "done";
      if (aborted) state.parts.push({ type: "error", text: state.timedOut ? "답이 너무 오래 걸려 멈췄습니다. 이어서 하라고 말하면 계속합니다." : "사용자가 중단했습니다." });
      if (!state.parts.length) {
        failure = { error: "응답이 비어 있습니다.", code: "empty" };
        state.parts.push({ type: "error", text: "응답이 비어 있습니다. 다시 시도해 주세요." });
      }
      saveMessage(session.id, "assistant", state.parts);
      finishRun(runId, {
        status: aborted ? "stopped" : failure ? "failed" : "completed",
        error: aborted ? (state.timedOut ? "시간 초과" : "사용자가 중단") : failure?.error, errorCode: aborted ? (state.timedOut ? "timeout" : "stopped") : failure?.code,
        resetsAt: failure?.resetsAt, toolCalls: toolCount(state.parts), usage,
        summary: state.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n").slice(0, 300),
      });
      // 아무도 보고 있지 않을 때 끝난 답은 '안 읽음'으로 표시한다.
      const watched = (listeners.get(session.id)?.size ?? 0) > 0;
      run("UPDATE chat_session SET updated_at = ?, unread = ? WHERE id = ?", now(), watched ? 0 : 1, session.id);
      live.delete(session.id);
      broadcast(session.id, { type: "done" });
      // 사용자가 멈춘 경우에도 기다리던 메시지는 이어서 보낸다 (답을 끊고 고쳐 말한 것이므로).
      drain(session.id);
    }
  })();
}

const toolCount = (parts: Part[]) => parts.filter((p) => p.type === "tool").length;

/**
 * 서버가 켜질 때 한 번 부른다.
 *  - 지난번에 끊긴 답은 그때까지 받은 내용과 '끊김' 표시를 대화에 남긴다.
 *  - 기다리던 메시지는 꺼져 있던 시간이 짧으면 이어서 보내고, 길면 보내지 않고 대화에 적어 둔다.
 */
export function recover(at = Date.now()) {
  for (const cut of reconcileRuns()) {
    if (cut.kind !== "chat" || !cut.session_id || !get("SELECT 1 FROM chat_session WHERE id = ?", cut.session_id)) continue;
    let parts: Part[] = [];
    try { parts = cut.parts ? (JSON.parse(cut.parts) as Part[]) : []; } catch { /* 적어 둔 답을 읽지 못하면 끊김 표시만 남긴다 */ }
    for (const p of parts) if (p.type === "tool" && p.status === "start") p.status = "error";
    saveMessage(cut.session_id, "assistant", [...parts, { type: "cut" }]);
    run("UPDATE chat_session SET unread = 1, updated_at = ? WHERE id = ?", now(), cut.session_id);
  }
  const waiting = all<{ session_id: string; oldest: string }>("SELECT session_id, MIN(created_at) AS oldest FROM chat_queue GROUP BY session_id");
  for (const w of waiting) {
    if (at - Date.parse(w.oldest) <= QUEUE_GRACE_MS) { drain(w.session_id); continue; }
    const texts = queueOf(w.session_id).map((q) => `“${q.text}”`).join(", ");
    run("DELETE FROM chat_queue WHERE session_id = ?", w.session_id);
    saveMessage(w.session_id, "assistant", [{ type: "note", text: `서버가 꺼져 있는 동안 기다리던 메시지는 보내지 않았습니다: ${texts}` }]);
    run("UPDATE chat_session SET unread = 1 WHERE id = ?", w.session_id);
  }
}

export function friendlyError(engine: EngineName, e: Error): string {
  const m = e.message ?? String(e);
  if (/ENOENT|not found|spawn/i.test(m)) {
    return engine === "claude"
      ? "Claude 실행 파일을 찾지 못했습니다. `npm install`이 끝났는지 확인해 주세요."
      : "Codex CLI를 찾지 못했습니다. `npm i -g @openai/codex` 후 `codex login`을 해 주세요.";
  }
  if (/login|auth|401|unauthorized/i.test(m)) {
    return engine === "claude" ? "Claude 로그인이 필요합니다. 터미널에서 `claude`를 실행해 로그인해 주세요." : "Codex 로그인이 필요합니다. 터미널에서 `codex login`을 실행해 주세요.";
  }
  return `${ENGINES[engine].label} 실행 중 오류: ${m.slice(0, 300)}`;
}
