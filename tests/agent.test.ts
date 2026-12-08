// 에이전트 실행 구조: 실행 기록, 메시지 대기열, 엔진 전환, 재시작 복구, 백그라운드 작업, 루틴 시각.
// 실제 AI 대신 정해진 대로 답하는 가짜 엔진을 끼워 넣어 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.OPEN_TOSS_DATA = mkdtempSync(join(tmpdir(), "open-toss-agent-"));
const { all, get, run, now, newId } = await import("../src/core/db.ts");
const { ENGINES, codexLimit } = await import("../src/agent/engines.ts");
const runs = await import("../src/agent/runs.ts");
const chat = await import("../src/server/chat.ts");
const jobs = await import("../src/agent/jobs.ts");
const { nextRunAt } = await import("../src/core/routines.ts");
type EngineEvent = import("../src/agent/engines.ts").EngineEvent;
type RunInput = import("../src/agent/engines.ts").RunInput;

chat.configure({ mcpUrl: (id) => `http://test/s/${id}` });
jobs.configure({ mcpUrl: (id) => `http://test/r/${id}` });

/** 가짜 엔진. 받은 요청을 적어 두고, 정해 준 대로 답한다. */
const calls: { engine: string; input: RunInput }[] = [];
function script(engine: "claude" | "codex", play: (input: RunInput, nth: number) => AsyncGenerator<EngineEvent>) {
  let nth = 0;
  ENGINES[engine].run = (input) => { calls.push({ engine, input }); return play(input, nth++); };
}
const say = (text: string) => async function* (): AsyncGenerator<EngineEvent> { yield { type: "text", delta: text }; yield { type: "usage", turns: 1 }; };
const settle = async (sessionId: string) => { for (let i = 0; i < 200 && (chat.isRunning(sessionId) || get("SELECT 1 FROM chat_queue WHERE session_id = ?", sessionId)); i++) await new Promise((r) => setTimeout(r, 5)); };
const texts = (sessionId: string) => chat.sessionMessages(sessionId).map((m) => `${m.role}:${m.parts.map((p) => ("text" in p ? p.text : `[${p.type}]`)).join("|")}`);

test("Codex 한도 문구: 한도인지와 풀리는 시각을 읽는다", () => {
  assert.deepEqual(codexLimit("You've hit your usage limit. Try again in 3 hours 20 minutes.", 0), { resetsAt: 3 * 3_600_000 + 20 * 60_000 });
  assert.deepEqual(codexLimit("Rate limit reached", 0), { resetsAt: null });
  assert.equal(codexLimit("model not found"), null);
});

test("이전 대화 요약: 최근 것부터 분량 안에서, 시간 순서로 싣는다", () => {
  const lines = [{ role: "user" as const, text: "가".repeat(50) }, { role: "assistant" as const, text: "나".repeat(50) }, { role: "user" as const, text: "마지막 질문" }];
  const short = runs.handoffPreamble(lines, 80);
  assert.ok(short.includes("마지막 질문") && short.includes("나".repeat(50)) && !short.includes("가".repeat(50)));
  assert.ok(short.indexOf("나".repeat(50)) < short.indexOf("마지막 질문"));
  assert.equal(runs.handoffPreamble([]), "");
});

test("루틴 다음 실행 시각: 매일·매주·매달, 없는 날짜는 말일", () => {
  const at = (s: string) => new Date(s);
  const local = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${d.getHours()}`;
  assert.equal(local(nextRunAt({ cadence: "daily", hour: 9 }, at("2026-12-08T08:00:00"))), "2026-12-08 9");
  assert.equal(local(nextRunAt({ cadence: "daily", hour: 9 }, at("2026-12-08T09:00:00"))), "2026-12-09 9");
  // 2026-12-08은 화요일. 다음 월요일은 14일.
  assert.equal(local(nextRunAt({ cadence: "weekly", hour: 9, weekday: 1 }, at("2026-12-08T10:00:00"))), "2026-12-14 9");
  assert.equal(local(nextRunAt({ cadence: "weekly", hour: 9, weekday: 2 }, at("2026-12-08T08:00:00"))), "2026-12-08 9");
  assert.equal(local(nextRunAt({ cadence: "monthly", hour: 8, monthDay: 31 }, at("2027-02-01T00:00:00"))), "2027-02-28 8");
  assert.equal(local(nextRunAt({ cadence: "monthly", hour: 8, monthDay: 1 }, at("2026-12-08T00:00:00"))), "2027-01-01 8");
});

test("대기열: 답하는 중에 온 메시지는 차례대로 보내고, 같은 메시지는 한 번만 받는다", async () => {
  let release: () => void = () => {};
  script("claude", async function* (input, nth) {
    if (nth === 0) await new Promise<void>((r) => { release = r; });
    yield { type: "text", delta: `답:${input.prompt.split("\n").at(-1)}` };
  });
  const id = chat.createSession("claude");
  assert.equal(chat.send({ sessionId: id, display: "하나", prompt: "하나", clientId: "c1" }).status, "started");
  assert.equal(chat.send({ sessionId: id, display: "둘", prompt: "둘", clientId: "c2" }).status, "queued");
  assert.equal(chat.send({ sessionId: id, display: "둘", prompt: "둘", clientId: "c2" }).status, "duplicate");
  assert.equal(chat.send({ sessionId: id, display: "셋", prompt: "셋", clientId: "c3" }).status, "queued");
  const queued = all<{ id: string; display: string }>("SELECT id, display FROM chat_queue WHERE session_id = ? ORDER BY created_at, rowid", id);
  chat.removeQueued(id, queued[1].id); // "셋"은 보내기 전에 지운다
  release();
  await settle(id);
  assert.deepEqual(texts(id), ["user:하나", "assistant:답:하나", "user:둘", "assistant:답:둘"]);
  assert.equal(chat.send({ sessionId: id, display: "하나", prompt: "하나", clientId: "c1" }).status, "duplicate");
  const recorded = all<{ trigger: string; status: string }>("SELECT trigger, status FROM agent_run WHERE session_id = ? ORDER BY created_at, rowid", id);
  assert.deepEqual(recorded.map((r) => `${r.trigger}:${r.status}`), ["user:completed", "queue:completed"]);
});

test("엔진 전환: 한도에 걸리면 다른 엔진으로 이어 가고, 이유와 이전 대화를 함께 건넨다", async () => {
  script("claude", say("첫 답"));
  script("codex", say("코덱스가 이어서 답"));
  const id = chat.createSession("claude");
  chat.send({ sessionId: id, display: "첫 질문", prompt: "첫 질문" });
  await settle(id);

  const resetsAt = Date.now() + 2 * 3_600_000;
  script("claude", async function* () { yield { type: "limit", resetsAt, message: "한도" }; });
  calls.length = 0;
  chat.send({ sessionId: id, display: "둘째 질문", prompt: "둘째 질문" });
  await settle(id);

  assert.deepEqual(calls.map((c) => c.engine), ["claude", "codex"]);
  // 새 엔진은 앞의 대화를 모르므로 요약을 받는다. 엔진 쪽 대화 id는 이어 쓰지 않는다.
  assert.ok(calls[1].input.prompt.includes("<이전 대화>") && calls[1].input.prompt.includes("첫 답") && calls[1].input.prompt.endsWith("둘째 질문"));
  assert.equal(calls[1].input.engineSessionId, null);
  const last = chat.sessionMessages(id).at(-1)!;
  assert.ok(last.parts.some((p) => p.type === "note" && p.text.includes("Codex로 이어 갑니다")));
  assert.ok(last.parts.some((p) => p.type === "text" && p.text === "코덱스가 이어서 답"));
  assert.equal(get<{ engine: string }>("SELECT engine FROM chat_session WHERE id = ?", id)!.engine, "codex");
  // 한도에 걸린 엔진은 풀릴 때까지 쉬는 것으로 읽힌다. 다음 질문은 처음부터 다른 엔진으로 간다.
  assert.equal(runs.cooldownUntil("claude"), resetsAt);
  assert.equal(chat.chooseEngine("claude").engine, "codex");
  assert.equal(chat.chooseEngine("claude", Date.now(), false).engine, "claude");

  // 둘 다 한도면 넘기지 않고 이유를 적고 멈춘다.
  script("codex", async function* () { yield { type: "limit", resetsAt: null, message: "한도" }; });
  chat.send({ sessionId: id, display: "셋째 질문", prompt: "셋째 질문" });
  await settle(id);
  const stopped = chat.sessionMessages(id).at(-1)!;
  assert.ok(stopped.parts.some((p) => p.type === "error" && p.text.includes("여기서 멈춥니다")));
  // 성공한 실행이 다시 생기면 쉬는 상태가 풀린다.
  script("claude", say("다시 됨"));
  run("UPDATE agent_run SET finished_at = ? WHERE engine = 'claude' AND error_code = 'usage_limit'", new Date(Date.now() - 5 * 3_600_000).toISOString());
  const fresh = chat.createSession("claude");
  chat.send({ sessionId: fresh, display: "새 질문", prompt: "새 질문" });
  await settle(fresh);
  assert.equal(runs.cooldownUntil("claude"), null);
});

test("재시작 복구: 끊긴 답은 받은 데까지 남기고, 기다리던 메시지는 오래됐으면 보내지 않는다", async () => {
  script("claude", say("이어서 마무리"));
  script("codex", say("이어서 마무리"));
  const id = chat.createSession("claude");
  run("INSERT INTO chat_message (id, session_id, role, parts, created_at) VALUES (?, ?, 'user', ?, ?)", newId("msg"), id, JSON.stringify([{ type: "text", text: "긴 분석 해 줘" }]), now());
  const cut = runs.createRun({ kind: "chat", trigger: "user", sessionId: id, engine: "claude", title: "긴 분석 해 줘" });
  runs.startRun(cut, "claude");
  runs.saveProgress(cut, [{ type: "text", text: "여기까지 썼" }, { type: "tool", id: "t1", name: "query_data", status: "start" }]);
  const stale = chat.createSession("claude");
  run("INSERT INTO chat_queue (id, session_id, display, prompt, created_at) VALUES (?, ?, '옛 메시지', '옛 메시지', ?)", newId("q"), stale, new Date(Date.now() - 3_600_000).toISOString());

  chat.recover();
  const parts = chat.sessionMessages(id).at(-1)!.parts;
  assert.deepEqual(parts.map((p) => p.type), ["text", "tool", "cut"]);
  assert.equal(parts[1].type === "tool" && parts[1].status, "error");
  assert.equal(get<{ status: string; error_code: string }>("SELECT status, error_code FROM agent_run WHERE id = ?", cut)!.status, "interrupted");
  assert.equal(get("SELECT 1 FROM chat_queue WHERE session_id = ?", stale), undefined);
  assert.ok(texts(stale).at(-1)!.includes("보내지 않았습니다") && texts(stale).at(-1)!.includes("옛 메시지"));

  // '이어서 하기'는 끝난 일을 되풀이하지 않도록 먼저 확인하라는 말을 보낸다.
  calls.length = 0;
  chat.resume(id);
  await settle(id);
  assert.ok(calls[0].input.prompt.includes("실제로 끝났는지"));
  assert.ok(texts(id).at(-1)!.includes("이어서 마무리"));
});

test("백그라운드 작업: 정해 준 도구만 열리고, 겹치면 하나로, 할 일이 없으면 AI를 부르지 않는다", async () => {
  let seenScope: string[] | null = null;
  let release: () => void = () => {};
  const play = async function* (input: RunInput): AsyncGenerator<EngineEvent> {
    seenScope = jobs.runScope(input.mcpUrl.split("/").at(-1)!);
    await new Promise<void>((r) => { release = r; });
    yield { type: "tool", id: "a", name: "apply_classifications", status: "start" };
    yield { type: "text", delta: "3건 분류, 1건 보류" };
  };
  script("claude", play);
  script("codex", play);
  const done: string[] = [];
  const spec = { job: "test-job", title: "시험 작업", trigger: "event" as const, prompt: "하세요", instructions: "지침", tools: ["apply_classifications"], maxTurns: 5, timeoutMs: 5_000, onDone: (r: { text: string }) => { done.push(r.text); } };
  const first = jobs.enqueue({ ...spec, triggerKey: "collect:1" });
  const again = jobs.enqueue({ ...spec, triggerKey: "collect:2" });
  assert.equal(first.folded, false);
  assert.deepEqual(again, { runId: first.runId, folded: true });
  for (let i = 0; i < 100 && !seenScope; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seenScope, ["apply_classifications"]);
  release();
  for (let i = 0; i < 100 && !done.length; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(done, ["3건 분류, 1건 보류"]);
  assert.equal(jobs.runScope(first.runId), null); // 끝난 작업의 주소는 닫힌다
  const row = get<{ status: string; tool_calls: number; summary: string }>("SELECT status, tool_calls, summary FROM agent_run WHERE id = ?", first.runId)!;
  assert.deepEqual([row.status, row.tool_calls, row.summary], ["completed", 1, "3건 분류, 1건 보류"]);
  // 같은 사건 표시로는 다시 돌지 않는다.
  assert.equal(jobs.enqueue({ ...spec, triggerKey: "collect:1" }).folded, true);

  calls.length = 0;
  const skipped = jobs.classifyPending("event", "collect:none");
  for (let i = 0; i < 100 && get<{ status: string }>("SELECT status FROM agent_run WHERE id = ?", skipped.runId)!.status === "pending"; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(get<{ status: string }>("SELECT status FROM agent_run WHERE id = ?", skipped.runId)!.status, "skipped");
  assert.equal(calls.length, 0);
});
