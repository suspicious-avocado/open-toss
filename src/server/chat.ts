// 채팅 세션 실행기. 에이전트 실행은 요청과 분리된 백그라운드 작업이라
// 연결이 끊겨도 답은 서버에서 계속 만들고, 다시 접속하면 진행 중인 답을 이어 받는다.
import { all, get, run, now, newId } from "../core/db.ts";
import { ENGINES, type EngineName } from "../agent/engines.ts";
import type { UiEvent } from "../agent/tools.ts";
import { settings } from "./settings.ts";

export type Part =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; status: "start" | "done" | "error"; input?: unknown }
  | { type: "approval"; approvalId: string }
  | { type: "dashboard"; dashboardId: string; title: string }
  | { type: "error"; text: string };

export type StreamEvent =
  | { type: "snapshot"; running: boolean; parts: Part[] }
  | { type: "parts"; parts: Part[] }
  | { type: "data_changed" }
  | { type: "done" };

type Live = { parts: Part[]; abort: AbortController; listeners: Set<(e: StreamEvent) => void> };
const live = new Map<string, Live>();
const listeners = new Map<string, Set<(e: StreamEvent) => void>>();

export function subscribe(sessionId: string, fn: (e: StreamEvent) => void) {
  const set = listeners.get(sessionId) ?? new Set();
  set.add(fn);
  listeners.set(sessionId, set);
  const l = live.get(sessionId);
  fn({ type: "snapshot", running: !!l, parts: l?.parts ?? [] });
  return () => set.delete(fn);
}

const broadcast = (sessionId: string, e: StreamEvent) => listeners.get(sessionId)?.forEach((fn) => fn(e));

/** 도구가 실행 중에 UI로 보내는 이벤트(승인 카드, 새 대시보드, 데이터 변경). */
export function emitUi(sessionId: string | null, e: UiEvent) {
  if (!sessionId) return;
  if (e.type === "data_changed") return broadcast(sessionId, e);
  const l = live.get(sessionId);
  if (!l) return;
  l.parts.push(e);
  broadcast(sessionId, { type: "parts", parts: l.parts });
}

export const isRunning = (sessionId: string) => live.has(sessionId);
export const stop = (sessionId: string) => live.get(sessionId)?.abort.abort();

export function createSession(engine?: EngineName) {
  const id = newId("chat");
  run("INSERT INTO chat_session (id, title, engine, created_at, updated_at) VALUES (?, '새 대화', ?, ?, ?)", id, engine ?? settings().engine, now(), now());
  return id;
}

export const listSessions = () =>
  all("SELECT id, title, engine, updated_at FROM chat_session ORDER BY updated_at DESC LIMIT 50");

export function sessionMessages(sessionId: string) {
  return all<{ id: string; role: string; parts: string; created_at: string }>(
    "SELECT id, role, parts, created_at FROM chat_message WHERE session_id = ? ORDER BY created_at, rowid", sessionId,
  ).map((m) => ({ ...m, parts: JSON.parse(m.parts) as Part[] }));
}

const saveMessage = (sessionId: string, role: "user" | "assistant", parts: Part[]) =>
  run("INSERT INTO chat_message (id, session_id, role, parts, created_at) VALUES (?, ?, ?, ?, ?)", newId("msg"), sessionId, role, JSON.stringify(parts), now());

export type SendInput = {
  sessionId: string;
  /** 사용자에게 보이는 글. */
  display: string;
  /** 엔진에 실제로 보내는 글 (프리셋은 display보다 길다). */
  prompt: string;
  engine?: EngineName;
  mcpUrl: string;
};

export function send(input: SendInput) {
  const session = get<{ id: string; title: string; engine: EngineName; engine_session_id: string | null }>(
    "SELECT * FROM chat_session WHERE id = ?", input.sessionId,
  );
  if (!session) throw new Error("대화를 찾을 수 없습니다.");
  if (live.has(session.id)) throw new Error("이 대화는 아직 답하는 중입니다.");

  // 엔진을 바꾸면 엔진 쪽 대화 기록은 이어지지 않는다 (엔진마다 따로 보관하기 때문).
  const engine = input.engine ?? session.engine;
  const engineSessionId = engine === session.engine ? session.engine_session_id : null;
  const title = session.title === "새 대화" ? input.display.slice(0, 40) : session.title;
  run("UPDATE chat_session SET engine = ?, engine_session_id = ?, title = ?, updated_at = ? WHERE id = ?", engine, engineSessionId, title, now(), session.id);
  saveMessage(session.id, "user", [{ type: "text", text: input.display }]);

  const state: Live = { parts: [], abort: new AbortController(), listeners: new Set() };
  live.set(session.id, state);
  const push = () => broadcast(session.id, { type: "parts", parts: state.parts });

  void (async () => {
    try {
      for await (const ev of ENGINES[engine]({ prompt: input.prompt, mcpUrl: input.mcpUrl, engineSessionId, signal: state.abort.signal })) {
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
          else if (ev.status === "start") state.parts.push({ type: "tool", id: ev.id, name: ev.name, status: "start", input: ev.input });
          push();
        } else if (ev.type === "error") {
          state.parts.push({ type: "error", text: ev.message });
          push();
        }
      }
    } catch (e) {
      if (!state.abort.signal.aborted) {
        state.parts.push({ type: "error", text: friendlyError(engine, e as Error) });
      }
    } finally {
      // 끝난 시점에 아직 '실행 중'으로 남은 도구는 결과를 받지 못한 것이다.
      for (const p of state.parts) if (p.type === "tool" && p.status === "start") p.status = state.abort.signal.aborted ? "error" : "done";
      if (state.abort.signal.aborted) state.parts.push({ type: "error", text: "사용자가 중단했습니다." });
      if (!state.parts.length) state.parts.push({ type: "error", text: "응답이 비어 있습니다. 다시 시도해 주세요." });
      saveMessage(session.id, "assistant", state.parts);
      run("UPDATE chat_session SET updated_at = ? WHERE id = ?", now(), session.id);
      live.delete(session.id);
      broadcast(session.id, { type: "done" });
    }
  })();
}

function friendlyError(engine: EngineName, e: Error): string {
  const m = e.message ?? String(e);
  if (/ENOENT|not found|spawn/i.test(m)) {
    return engine === "claude"
      ? "Claude 실행 파일을 찾지 못했습니다. `npm install`이 끝났는지 확인해 주세요."
      : "Codex CLI를 찾지 못했습니다. `npm i -g @openai/codex` 후 `codex login`을 해 주세요.";
  }
  if (/login|auth|401|unauthorized/i.test(m)) {
    return engine === "claude" ? "Claude 로그인이 필요합니다. 터미널에서 `claude`를 실행해 로그인해 주세요." : "Codex 로그인이 필요합니다. 터미널에서 `codex login`을 실행해 주세요.";
  }
  return `${engine === "claude" ? "Claude" : "Codex"} 실행 중 오류: ${m.slice(0, 300)}`;
}
