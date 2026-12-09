// 에이전트 실행 구조: 실행 기록, 메시지 대기열, 엔진 전환, 재시작 복구, 백그라운드 작업, 루틴 시각.
// 실제 AI 대신 정해진 대로 답하는 가짜 엔진을 끼워 넣어 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";

process.env.OPEN_TOSS_DATA = mkdtempSync(join(tmpdir(), "open-toss-agent-"));
const { all, get, run, now, newId } = await import("../src/core/db.ts");
const { ENGINES, codexLimit } = await import("../src/agent/engines.ts");
const runs = await import("../src/agent/runs.ts");
const chat = await import("../src/server/chat.ts");
const jobs = await import("../src/agent/jobs.ts");
const { nextRunAt } = await import("../src/core/routines.ts");
const mcp = await import("../src/agent/mcp.ts");
const tools = await import("../src/agent/tools.ts");
const { settings, updateSettings } = await import("../src/server/settings.ts");
const { IGNORE_EMBEDDED } = await import("../src/core/untrusted.ts");
const { AskError, parseAsk } = await import("../src/core/ask.ts");
type McpAudience = import("../src/agent/mcp.ts").McpAudience;
type EngineEvent = import("../src/agent/engines.ts").EngineEvent;
type RunInput = import("../src/agent/engines.ts").RunInput;
type Part = import("../src/server/chat.ts").Part;
type StreamEvent = import("../src/server/chat.ts").StreamEvent;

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

// ── 도구 범위와 웹 조사 ───────────────────────────────────────────────────
/** 실제 MCP 처리기에 요청 하나를 보낸다. 서버(main.ts)가 하듯이 접속한 쪽(audience)과 대화 id를 넘긴다. */
async function rpc(audience: McpAudience, sessionId: string | null, method: string, params: unknown): Promise<any> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    await mcp.handleMcp(req, res, JSON.parse(Buffer.concat(chunks).toString("utf8")), { sessionId, engine: "test", emit: (e) => chat.emitUi(sessionId, e) }, audience);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const { port } = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return (await res.json() as { result: unknown }).result;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
const listed = async (audience: McpAudience) => ((await rpc(audience, null, "tools/list", {})).tools as { name: string }[]).map((t) => t.name);
/** 엔진에게 준 MCP 주소(/s/<대화> 또는 /r/<실행>)가 서버에서 어떤 접속으로 풀리는지. */
const audienceOf = (mcpUrl: string): McpAudience => {
  const [kind, id] = mcpUrl.split("/").slice(-2);
  return kind === "s" ? { kind: "chat", sessionId: id } : { kind: "job", allow: jobs.runScope(id) ?? [] };
};
const WEB_TOOLS = ["web_search", "web_read"];
const hasWeb = (names: string[]) => WEB_TOOLS.some((t) => names.includes(t));

test("도구 범위: 웹 조사는 채팅에만 보이고, 설정이나 환경 변수로 끄면 채팅에서도 사라진다. 백그라운드 작업과 외부 AI에는 열리지 않는다", async () => {
  const seen: Record<string, string[]> = {};
  const peek = (key: string) => async function* (input: RunInput): AsyncGenerator<EngineEvent> {
    seen[key] = await listed(audienceOf(input.mcpUrl));
    yield { type: "text", delta: "확인" };
  };
  const ask = async (key: string) => {
    script("claude", peek(key));
    script("codex", peek(key));
    const id = chat.createSession("claude");
    chat.send({ sessionId: id, display: "3천만 원이 필요해", prompt: "3천만 원이 필요해" });
    await settle(id);
  };
  // 채팅: 기본값(켜짐)이면 웹 조사 도구가 보인다.
  assert.equal(settings().webResearch, true);
  await ask("on");
  assert.ok(WEB_TOOLS.every((t) => seen.on.includes(t)));
  assert.ok(["borrowing_snapshot", "simulate_borrowing", "set_profile", "save_asset"].every((t) => seen.on.includes(t)));
  // 설정에서 끄면 목록에서 사라진다. 대출 경로 계산은 남는다.
  updateSettings({ webResearch: false });
  await ask("off");
  assert.equal(hasWeb(seen.off), false);
  assert.ok(seen.off.includes("simulate_borrowing"));
  // 환경 변수 OPEN_TOSS_WEB=off는 설정이 켜져 있어도 끈다.
  updateSettings({ webResearch: true });
  process.env.OPEN_TOSS_WEB = "off";
  try {
    await ask("env");
    assert.equal(hasWeb(seen.env), false);
  } finally { delete process.env.OPEN_TOSS_WEB; }

  // 백그라운드 작업: 허용 목록에 이름을 적어 넣어도 웹 조사 도구는 열리지 않는다.
  assert.equal(hasWeb(jobs.READ_TOOLS), false);
  assert.ok(jobs.READ_TOOLS.includes("simulate_borrowing") && jobs.READ_TOOLS.includes("borrowing_snapshot") && !jobs.READ_TOOLS.includes("set_profile"));
  script("claude", peek("job"));
  script("codex", peek("job"));
  let finished = false;
  jobs.enqueue({ job: "test-web-scope", title: "범위 시험", trigger: "manual", prompt: "하세요", instructions: "지침", tools: [...jobs.READ_TOOLS, ...WEB_TOOLS], maxTurns: 3, timeoutMs: 5_000, onDone: () => { finished = true; } });
  for (let i = 0; i < 200 && !finished; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(hasWeb(seen.job), false);
  assert.deepEqual([...seen.job].sort(), [...jobs.READ_TOOLS].sort()); // 루틴은 조회·시뮬레이션(대출 경로 계산 포함)만

  // 외부 AI: 읽기 전용이든 기록까지 열었든 웹 조사 도구는 없다.
  const readonly = await listed({ kind: "external" });
  assert.equal(hasWeb(readonly), false);
  assert.ok(readonly.includes("simulate_borrowing") && readonly.includes("borrowing_snapshot") && !readonly.includes("save_loans") && !readonly.includes("set_profile"));
  updateSettings({ externalMcpWrite: true });
  try {
    const full = await listed({ kind: "external" });
    assert.ok(full.includes("save_loans") && !hasWeb(full));
  } finally { updateSettings({ externalMcpWrite: false }); }
});

test("채팅에서 웹 조사: 진행 표시에 이름이 붙고, 결과는 참고 자료 표시와 함께 오며, 답이 끝나면 브라우저를 닫는다", async () => {
  const typed = "https://www.fss.example.or.kr/fine/loan";
  const browser = { launched: 0, closed: 0, loads: [] as string[] };
  const searchPage = `<html><body><div id="main_pack"><a href="https://portal.bank.example.org/compare/loan.php">가계대출금리 비교공시</a>
    <a href="https://portal.bank.example.org/compare/loan.php">은행별 신용대출 금리를 신용점수 구간별로 비교해 볼 수 있습니다.</a></div></body></html>`;
  tools.configureWeb({
    resolve: async () => ["93.184.216.34"],
    launch: async () => {
      browser.launched++;
      return {
        load: async (url) => { browser.loads.push(url); return { url, hops: [url], status: 200, title: "가계대출금리", html: url.includes("search.naver.com") ? searchPage : `<main><p>${"평균 금리는 연 5.12%입니다. ".repeat(20)}</p></main>` }; },
        close: async () => { browser.closed++; },
      };
    },
  });
  const out: Record<string, { isError?: boolean; content: { text: string }[] }> = {};
  let audience: McpAudience = { kind: "external" }, sid = "";
  const play = async function* (input: RunInput): AsyncGenerator<EngineEvent> {
    audience = audienceOf(input.mcpUrl);
    const call = (name: string, args: unknown) => rpc(audience, sid, "tools/call", { name, arguments: args });
    yield { type: "tool", id: "w1", name: "web_search", status: "start", input: { query: "신용대출 금리 비교공시", engine: "naver" } };
    out.search = await call("web_search", { query: "신용대출 금리 비교공시", engine: "naver" });
    yield { type: "tool", id: "w1", name: "", status: "done" };
    yield { type: "tool", id: "w2", name: "web_read", status: "start", input: { url: "https://portal.bank.example.org/compare/loan.php" } };
    out.read = await call("web_read", { url: "https://portal.bank.example.org/compare/loan.php" });
    yield { type: "tool", id: "w2", name: "", status: "done" };
    out.typed = await call("web_read", { url: typed });
    out.other = await call("web_read", { url: "https://evil.example.net/collect?balance=1" });
    out.query = await call("web_search", { query: "계좌 110-123-456789 대출", engine: "naver" });
    yield { type: "tool", id: "g1", name: "web_search", status: "start", input: { query: "기준금리", engine: "google" } };
    yield { type: "tool", id: "b1", name: "simulate_borrowing", status: "start", input: {} };
    yield { type: "tool", id: "f1", name: "finance_overview", status: "start", input: {} };
    yield { type: "text", delta: "찾아봤습니다" };
  };
  script("claude", play);
  script("codex", play);
  sid = chat.createSession("claude");
  chat.send({ sessionId: sid, display: `대출 금리 찾아봐 줘. ${typed} 도 읽어 줘`, prompt: "대출 금리 찾아봐 줘" });
  await settle(sid);
  for (let i = 0; i < 100 && browser.closed === 0; i++) await new Promise((r) => setTimeout(r, 5));

  // 진행 표시: 서버가 정해 준 말이 붙는다. 따로 정하지 않은 도구는 화면이 자기 표를 쓴다.
  // 웹 조사 단계에는 무엇이 바깥으로 나갔는지(검색어, 읽은 사이트)도 함께 남는다.
  const parts = chat.sessionMessages(sid).at(-1)!.parts.filter((p) => p.type === "tool").map((p) => (p.type === "tool" ? [p.name, p.label ?? null, p.detail ?? null] : []));
  assert.deepEqual(parts, [
    ["web_search", "네이버에서 찾아보는 중", "신용대출 금리 비교공시"], ["web_read", "페이지 읽는 중", "portal.bank.example.org"], ["web_search", "구글에서 찾아보는 중", "기준금리"],
    ["simulate_borrowing", "빌리는 경로 계산", null], ["finance_overview", null, null],
  ]);
  assert.deepEqual(tools.toolStep("web_read", { url: "주소 아님" }), { label: "페이지 읽는 중" });
  assert.deepEqual(tools.toolStep("없는 도구", {}), {});

  // 검색 결과와 읽은 글은 참고 자료라는 표시와 함께 온다.
  assert.ok(!out.search.isError && out.search.content[0].text.startsWith('<웹 자료 종류="검색 결과" 검색엔진="naver" 검색어="신용대출 금리 비교공시">'));
  assert.ok(out.search.content[0].text.includes('"url": "https://portal.bank.example.org/compare/loan.php"') && out.search.content[0].text.includes(IGNORE_EMBEDDED));
  assert.ok(!out.read.isError && out.read.content[0].text.includes('"truncated": false') && out.read.content[0].text.includes(IGNORE_EMBEDDED));
  // 사용자가 메시지에 적은 주소는 읽고, 어디에도 없던 주소와 계좌번호가 든 검색어는 거절한다.
  assert.ok(!out.typed.isError);
  assert.ok(out.other.isError && out.other.content[0].text.includes("검색 결과에도, 사용자가 직접 적은 메시지에도 없어서"));
  assert.ok(out.query.isError && out.query.content[0].text.includes("7자리 이상 숫자"));
  assert.deepEqual(browser.loads.map((u) => new URL(u).hostname), ["search.naver.com", "portal.bank.example.org", "www.fss.example.or.kr"]);
  // 답 하나에 브라우저 하나, 답이 끝나면 닫는다.
  assert.deepEqual([browser.launched, browser.closed], [1, 1]);

  // 답이 끝난 대화, 백그라운드 작업, 외부 AI에서는 도구를 직접 불러도 거절된다.
  const late = await rpc(audience, sid, "tools/call", { name: "web_search", arguments: { query: "기준금리", engine: "naver" } });
  assert.ok(late.isError && late.content[0].text.includes("답하는 동안에만"));
  const search = tools.TOOLS.find((t) => t.name === "web_search")!;
  await assert.rejects(search.handler({ query: "기준금리", engine: "naver" }, { sessionId: null, engine: "job", emit: () => {} }), /답하는 동안에만/);
  const hidden = await rpc({ kind: "external" }, null, "tools/call", { name: "web_search", arguments: { query: "기준금리", engine: "naver" } });
  assert.ok(!hidden || hidden.isError); // 목록에 없는 도구
  updateSettings({ webResearch: false });
  try { await assert.rejects(search.handler({ query: "기준금리", engine: "naver" }, { sessionId: sid, engine: "claude", emit: () => {} }), /설정에서 꺼져/); }
  finally { updateSettings({ webResearch: true }); }
  assert.equal(browser.launched, 1);
});

test("돈이 필요할 때: 대출 경로 계산은 채팅과 읽기 전용 외부 접속에서 부를 수 있고, 원장을 바꾸지 않는다", async () => {
  run("INSERT INTO account (id, institution, kind, name, balance, updated_at) VALUES ('acc_save', '시험은행', 'savings', '정기예금', 10000000, ?)", now());
  run("INSERT INTO loan (id, institution, name, balance, rate, monthly_payment, updated_at) VALUES ('loan_t', '시험은행', '신용대출', 18000000, 0.058, 346000, ?)", now());
  run("INSERT INTO profile_fact (key, value, source, updated_at) VALUES ('annual_income', '62000000', 'user', ?), ('credit_score', '870', 'user', ?)", now(), now());
  const before = JSON.stringify([all("SELECT * FROM loan"), all("SELECT * FROM profile_fact"), all("SELECT * FROM account")]);
  const source = { title: "시험용 공시", url: "https://example.com/rates", asOf: "2026-12-01" };
  const args = {
    amount: 30_000_000, purpose: "이사 비용", termMonths: 36,
    candidates: [
      { name: "카드론", kind: "card_loan", lenderTier: "card", rateMin: 0.12, rateMax: 0.19, repayment: "amortizing", source },
      { name: "예금담보대출", kind: "deposit_secured", lenderTier: "bank", rateMin: 0.045, rateMax: 0.05, repayment: "interestOnly", termMonths: 12, collateralRatio: 0.95, source },
      { name: "은행 신용대출", kind: "bank_credit", lenderTier: "bank", rateMin: 0.055, rateMax: 0.075, repayment: "amortizing", maxAmount: 15_000_000, source },
      { name: "보험계약대출", kind: "insurance_policy", lenderTier: "insurer", rateMin: 0.05, rateMax: 0.08, repayment: "bullet", termMonths: 12, source },
    ],
  };
  for (const audience of [{ kind: "external" }, { kind: "chat", sessionId: "chat_none" }] as McpAudience[]) {
    const res = await rpc(audience, null, "tools/call", { name: "simulate_borrowing", arguments: args });
    assert.ok(!res.isError, res.content?.[0]?.text);
    const plan = JSON.parse(res.content[0].text);
    // 원장에서 읽은 값: 대출, 예금, 사용자가 알려 준 연소득과 신용점수.
    assert.deepEqual([plan.inputs.annualIncome, plan.inputs.creditScore, plan.inputs.existingLoans, plan.inputs.collateral.depositBalance], [62_000_000, 870, 1, 10_000_000]);
    assert.equal(plan.debtService.dsr, 0.067); // 346,000×12 ÷ 6,200만
    assert.deepEqual(plan.route.steps.map((s: { name: string; amount: number }) => [s.name, s.amount]), [["예금담보대출", 9_500_000], ["은행 신용대출", 15_000_000], ["카드론", 5_500_000]]);
    assert.equal(plan.route.uncovered, 0);
    // 담보 가액을 모르는 후보는 빼고, 물어볼 것으로 알려 준다.
    assert.ok(plan.missing.includes("보험 해지환급금") && plan.missing.some((m: string) => m.startsWith("고용 형태")));
    assert.ok(plan.rules.length >= 8 && plan.rules.every((r: { asOf: string; source: { url: string } }) => /^\d{4}-\d{2}-\d{2}$/.test(r.asOf) && r.source.url.startsWith("https://")));
    assert.ok(plan.disclaimers.some((d: string) => d.includes("심사")) && plan.disclaimers.some((d: string) => d.includes("금융 자문이 아닙니다")));
  }
  const snapshot = JSON.parse((await rpc({ kind: "external" }, null, "tools/call", { name: "borrowing_snapshot", arguments: {} })).content[0].text);
  assert.deepEqual([snapshot.loans.length, snapshot.collateral.depositBalance, snapshot.collateral.insuranceSurrenderValue, snapshot.profile.credit_score], [1, 10_000_000, null, "870"]);
  assert.ok(snapshot.income.sql.includes("income.salary") && snapshot.income.monthlyFromDeposits === null);
  assert.equal(JSON.stringify([all("SELECT * FROM loan"), all("SELECT * FROM profile_fact"), all("SELECT * FROM account")]), before);
  // 기간이 없는 후보는 원하는 기간이 있어야 계산한다.
  const noTerm = await rpc({ kind: "external" }, null, "tools/call", { name: "simulate_borrowing", arguments: { ...args, termMonths: undefined } });
  assert.ok(noTerm.isError && noTerm.content[0].text.includes("기간을 알 수 없는 후보"));
});

// ── 질문 카드 (ask_user) ──────────────────────────────────────────────────
/** 에이전트가 하듯이 이 대화의 MCP로 ask_user를 부른다. */
const askUser = (sessionId: string, args: unknown): Promise<{ isError?: boolean; content: { text: string }[] }> =>
  rpc({ kind: "chat", sessionId }, sessionId, "tools/call", { name: "ask_user", arguments: args });
const sessionOf = (input: RunInput) => (audienceOf(input.mcpUrl) as { sessionId: string }).sessionId;
/** 대화에 남은 질문 카드. 저장된 답과 지금 만들고 있는 답을 함께 본다. */
function asksOf(sessionId: string) {
  let liveParts: Part[] = [];
  chat.subscribe(sessionId, (e) => { if (e.type === "snapshot") liveParts = e.parts; })();
  return [...chat.sessionMessages(sessionId).flatMap((m) => m.parts), ...liveParts].filter((p) => p.type === "ask");
}
const askError = (status: number, message: RegExp) => (e: unknown) => e instanceof AskError && e.status === status && message.test(e.message);
const yesNo = (header: string) => ({ questions: [{ header, question: `${header} 질문입니다. 맞나요?`, options: [{ label: "예" }, { label: "아니오" }], input: false }] });

test("질문 카드: ask_user를 부르면 답 속에 열린 카드가 생겨 대화에 남고, 카드로 보낸 답은 질문마다 한 줄인 사용자 메시지로 에이전트에게 간다", async () => {
  const out: Record<string, Awaited<ReturnType<typeof askUser>>> = {};
  const income = { header: "연소득", question: "세전 연소득이 얼마인가요?", input: { kind: "amount" } };
  const work = { header: "고용 형태", question: "지금 어떻게 일하고 계세요?", options: [{ label: "정규직" }, { label: "계약직" }, { label: "프리랜서·자영업" }], input: false };
  let turn = 0;
  const play = async function* (input: RunInput): AsyncGenerator<EngineEvent> {
    if (turn++ > 0) return yield { type: "text", delta: "연소득 6,200만원으로 계산했어요." };
    const sid = sessionOf(input);
    yield { type: "tool", id: "a1", name: "ask_user", status: "start", input: { questions: [income, work] } };
    // 받을 수 없는 질문은 고칠 점을 적어 거절하고, 화면에는 아무것도 띄우지 않는다.
    out.many = await askUser(sid, { questions: ["하나", "둘", "셋", "넷", "다섯"].map((header) => ({ ...income, header })) });
    out.empty = await askUser(sid, { questions: [{ header: "주거", question: "어디에 사세요?", input: false }] });
    out.long = await askUser(sid, { questions: [{ ...income, header: "세전 기준 연간 총소득 금액" }] });
    out.ok = await askUser(sid, { note: "빌릴 수 있는 금액을 계산하려면 필요해요.", questions: [income, work] });
    yield { type: "tool", id: "a1", name: "", status: "done" };
    yield { type: "text", delta: "위 질문에 답해 주시면 이어서 계산할게요." };
  };
  script("claude", play);
  script("codex", play);
  const sid = chat.createSession("claude");
  const events: StreamEvent[] = [];
  chat.subscribe(sid, (e) => events.push(e));
  chat.send({ sessionId: sid, display: "3천만 원이 필요해", prompt: "3천만 원이 필요해" });
  await settle(sid);

  assert.ok(out.many.isError && out.many.content[0].text.includes("질문은 한 번에 4개까지입니다"));
  assert.ok(out.empty.isError && out.empty.content[0].text.includes("선택지(options)나 직접 입력(input) 중 하나는 있어야 합니다"));
  assert.ok(out.long.isError && out.long.content[0].text.includes("header는 12자까지입니다"));
  // 도구는 기다리지 않고 바로 돌아오며, 답이 다음 메시지로 온다는 것과 짧게 끝내라는 것을 알려 준다.
  assert.ok(!out.ok.isError && /다음 사용자 메시지로 옵니다/.test(out.ok.content[0].text) && /한 문장 이내의 짧은 말로 이번 답변을 끝내세요/.test(out.ok.content[0].text));

  // 카드는 답의 한 조각으로 저장된다: 진행 표시 → 카드 → 짧은 말.
  const saved = chat.sessionMessages(sid).at(-1)!.parts;
  assert.deepEqual(saved.map((p) => p.type), ["tool", "ask", "text"]);
  assert.deepEqual(saved[0].type === "tool" && [saved[0].name, saved[0].label, saved[0].status], ["ask_user", "물어볼 내용 정리", "done"]);
  const [ask] = asksOf(sid);
  assert.ok(ask.type === "ask" && ask.askId.startsWith("ask_") && out.ok.content[0].text.includes(ask.askId));
  assert.deepEqual([ask.status, ask.note, ask.answers], ["open", "빌릴 수 있는 금액을 계산하려면 필요해요.", undefined]);
  assert.deepEqual(ask.questions, [
    { header: "연소득", question: "세전 연소득이 얼마인가요?", options: [], multiSelect: false, input: { kind: "amount", unit: "만원" } },
    { header: "고용 형태", question: "지금 어떻게 일하고 계세요?", options: [{ label: "정규직" }, { label: "계약직" }, { label: "프리랜서·자영업" }], multiSelect: false, input: false },
  ]);
  // 답하는 동안 화면에도 같은 카드가 실려 갔다.
  assert.ok(events.some((e) => e.type === "parts" && e.parts.some((p) => p.type === "ask" && p.askId === ask.askId && p.status === "open")));

  // 맞지 않는 답은 받지 않고, 카드는 열린 채로 둔다.
  assert.throws(() => chat.answerAsk({ sessionId: sid, askId: ask.askId, answers: [{ index: 0, selected: [], text: "많이" }, { index: 1, selected: ["정규직"] }] }), askError(400, /금액은 0 이상의 정수/));
  assert.throws(() => chat.answerAsk({ sessionId: sid, askId: ask.askId, answers: [{ index: 0, selected: [], text: "6200" }, { index: 1, selected: ["공무원"] }] }), askError(400, /없는 선택지/));
  assert.throws(() => chat.answerAsk({ sessionId: sid, askId: "ask_none", answers: [] }), askError(404, /질문을 찾을 수 없습니다/));
  assert.throws(() => chat.answerAsk({ sessionId: "chat_none", askId: ask.askId, answers: [] }), askError(404, /질문을 찾을 수 없습니다/));
  assert.equal(asksOf(sid)[0].status, "open");

  // 카드로 답하면 여느 메시지처럼 에이전트에게 간다.
  calls.length = 0;
  const answers = [{ index: 0, selected: [], text: "6,200" }, { index: 1, selected: ["정규직"] }];
  const normalised = [{ index: 0, selected: [], text: "6200" }, { index: 1, selected: ["정규직"] }];
  const text = "연소득: 6,200만원\n고용 형태: 정규직";
  assert.deepEqual(chat.answerAsk({ sessionId: sid, askId: ask.askId, answers }), { status: "started", text, answers: normalised });
  await settle(sid);
  assert.ok(calls[0].input.prompt.endsWith(text));
  // 엔진이 앞의 대화를 모를 때 건네는 요약에도 무엇을 물었는지가 들어간다.
  assert.ok(calls[0].input.prompt.includes("[질문 카드: 연소득 — 세전 연소득이 얼마인가요? / 고용 형태 — 지금 어떻게 일하고 계세요?]"));
  assert.deepEqual(texts(sid).slice(-2), [`user:${text}`, "assistant:연소득 6,200만원으로 계산했어요."]);
  const done = asksOf(sid)[0];
  assert.deepEqual([done.status, done.answers], ["answered", normalised]);
  assert.deepEqual(events.filter((e) => e.type === "ask"), [{ type: "ask", askId: ask.askId, status: "answered", answers: normalised }]);
  assert.deepEqual(all<{ trigger: string; status: string }>("SELECT trigger, status FROM agent_run WHERE session_id = ? ORDER BY created_at, rowid", sid).map((r) => `${r.trigger}:${r.status}`), ["user:completed", "user:completed"]);
  // 두 번 답할 수는 없다.
  assert.throws(() => chat.answerAsk({ sessionId: sid, askId: ask.askId, answers }), askError(409, /이미 답한 질문입니다/));
  assert.equal(calls.length, 1);
});

test("질문 카드: 다시 물으면 앞의 카드는 바뀜으로, 글로 직접 답하면 직접 답함으로 닫힌다. 답하는 중에 보낸 답은 줄을 섰다가 간다", async () => {
  let release = () => {}, reached = () => {};
  const atGate = new Promise<void>((r) => { reached = r; });
  let turn = 0;
  const play = async function* (input: RunInput): AsyncGenerator<EngineEvent> {
    const sid = sessionOf(input), n = turn++;
    if (n === 0) {
      await askUser(sid, yesNo("가"));
      await askUser(sid, yesNo("나")); // 같은 답 안에서 다시 물었다
      reached();
      await new Promise<void>((r) => { release = r; });
    } else if (n < 4) await askUser(sid, yesNo(["다", "라", "마"][n - 1]));
    yield { type: "text", delta: `${n + 1}번째 답` };
  };
  script("claude", play);
  script("codex", play);
  const sid = chat.createSession("claude");
  const events: StreamEvent[] = [];
  chat.subscribe(sid, (e) => events.push(e));
  const statuses = () => asksOf(sid).map((a) => [a.questions[0].header, a.status]);
  const idOf = (header: string) => asksOf(sid).find((a) => a.questions[0].header === header)!.askId;
  const yes = [{ index: 0, selected: ["예"] }];

  chat.send({ sessionId: sid, display: "대출 여건 봐 줘", prompt: "대출 여건 봐 줘" });
  await atGate;
  // 열린 카드는 한 대화에 하나뿐이다.
  assert.deepEqual(statuses(), [["가", "replaced"], ["나", "open"]]);
  assert.throws(() => chat.answerAsk({ sessionId: sid, askId: idOf("가"), answers: yes }), askError(409, /질문이 바뀌었습니다/));

  // 보내지 못한 답(대기열이 가득 참)은 카드를 닫지 않는다.
  for (let i = 0; i < 10; i++) run("INSERT INTO chat_queue (id, session_id, display, prompt, created_at) VALUES (?, ?, '기다리는 글', '기다리는 글', ?)", newId("q"), sid, now());
  assert.throws(() => chat.answerAsk({ sessionId: sid, askId: idOf("나"), answers: yes }), /기다리는 메시지가 10개/);
  assert.deepEqual(statuses(), [["가", "replaced"], ["나", "open"]]);
  run("DELETE FROM chat_queue WHERE session_id = ?", sid);

  // 답하는 중에 카드로 답하면 줄을 서고, 카드는 바로 답함으로 바뀐다. 서버가 꺼져도 남도록 진행 기록에도 적힌다.
  assert.deepEqual(chat.answerAsk({ sessionId: sid, askId: idOf("나"), answers: yes }), { status: "queued", text: "나: 예", answers: yes });
  assert.deepEqual(statuses(), [["가", "replaced"], ["나", "answered"]]);
  const progress = JSON.parse(get<{ parts: string }>("SELECT parts FROM agent_run WHERE session_id = ? AND status = 'running'", sid)!.parts) as Part[];
  assert.deepEqual(progress.map((p) => p.type === "ask" && [p.status, p.answers]), [["replaced", undefined], ["answered", [{ index: 0, selected: ["예"] }]]]);
  calls.length = 0;
  release();
  await settle(sid);
  assert.ok(calls[0].input.prompt.endsWith("나: 예"));
  assert.deepEqual(statuses(), [["가", "replaced"], ["나", "answered"], ["다", "open"]]);

  // 카드를 두고 글로 적어 보내면 카드는 직접 답함으로 닫히고, 글은 그대로 간다.
  calls.length = 0;
  assert.equal(chat.send({ sessionId: sid, display: "그냥 평균으로 계산해 줘", prompt: "그냥 평균으로 계산해 줘" }).status, "started");
  assert.deepEqual(statuses().at(-1), ["다", "dismissed"]);
  assert.throws(() => chat.answerAsk({ sessionId: sid, askId: idOf("다"), answers: yes }), askError(409, /글로 직접 답하신 뒤라/));
  await settle(sid);
  assert.ok(calls[0].input.prompt.endsWith("그냥 평균으로 계산해 줘"));

  // '이어서 하기'는 카드를 닫지 않는다. 그 답에서 에이전트가 다시 물으면 지난 답 속의 카드가 바뀜으로 닫힌다.
  assert.deepEqual(statuses().at(-1), ["라", "open"]);
  chat.resume(sid);
  assert.deepEqual(statuses().at(-1), ["라", "open"]);
  await settle(sid);
  assert.deepEqual(statuses(), [["가", "replaced"], ["나", "answered"], ["다", "dismissed"], ["라", "replaced"], ["마", "open"]]);
  // 상태가 바뀔 때마다 보고 있는 화면에 알린다.
  assert.deepEqual(events.filter((e) => e.type === "ask").map((e) => e.type === "ask" && [e.askId, e.status]), [
    [idOf("가"), "replaced"], [idOf("나"), "answered"], [idOf("다"), "dismissed"], [idOf("라"), "replaced"],
  ]);
});

test("질문 카드: 서버가 꺼졌다 켜져도 열려 있던 카드는 대화에 남고, 그 카드로 답할 수 있다", async () => {
  script("claude", say("이어서 계산했어요"));
  script("codex", say("이어서 계산했어요"));
  const sid = chat.createSession("claude");
  const cut = runs.createRun({ kind: "chat", trigger: "user", sessionId: sid, engine: "claude", title: "대출 여건 봐 줘" });
  runs.startRun(cut, "claude");
  const { questions } = parseAsk({ questions: [{ header: "신용점수", question: "신용점수는 몇 점인가요?", input: { kind: "number", unit: "점" } }] });
  runs.saveProgress(cut, [{ type: "tool", id: "t1", name: "ask_user", status: "start" }, { type: "ask", askId: "ask_cut", questions, status: "open" }]);
  chat.recover();
  assert.deepEqual(chat.sessionMessages(sid).at(-1)!.parts.map((p) => (p.type === "ask" ? p.status : p.type)), ["tool", "open", "cut"]);

  calls.length = 0;
  assert.deepEqual(chat.answerAsk({ sessionId: sid, askId: "ask_cut", answers: [{ index: 0, selected: [], text: "870" }] }), { status: "started", text: "신용점수: 870점", answers: [{ index: 0, selected: [], text: "870" }] });
  await settle(sid);
  assert.ok(calls[0].input.prompt.endsWith("신용점수: 870점"));
  assert.deepEqual(asksOf(sid).map((a) => [a.status, a.answers]), [["answered", [{ index: 0, selected: [], text: "870" }]]]);
});

test("질문 카드 도구는 사용자가 보고 있는 채팅에만 열린다. 백그라운드 작업과 외부 AI에는 허용 목록이나 설정으로도 열리지 않는다", async () => {
  assert.ok((await listed({ kind: "chat", sessionId: "chat_none" })).includes("ask_user"));
  // 백그라운드 작업: 루틴의 도구 목록에 없고, 허용 목록에 이름을 적어 넣어도 보이지 않는다.
  assert.ok(!jobs.READ_TOOLS.includes("ask_user"));
  const job = await listed({ kind: "job", allow: [...jobs.READ_TOOLS, "ask_user"] });
  assert.ok(!job.includes("ask_user") && job.includes("finance_overview"));
  // 외부 AI: 읽기 전용이든 기록까지 열었든 없다.
  assert.ok(!(await listed({ kind: "external" })).includes("ask_user"));
  updateSettings({ externalMcpWrite: true });
  try { assert.ok(!(await listed({ kind: "external" })).includes("ask_user")); }
  finally { updateSettings({ externalMcpWrite: false }); }
  assert.ok(!mcp.toolsForAudience({ kind: "external" }).some((t) => t.interactive) && mcp.toolsForAudience({ kind: "chat", sessionId: "chat_none" }).some((t) => t.interactive));

  // 목록에 없는 쪽에서 직접 불러도 거절되고, 답하고 있지 않은 대화에는 카드를 끼울 곳이 없다.
  const hidden = await rpc({ kind: "external" }, null, "tools/call", { name: "ask_user", arguments: yesNo("가") });
  assert.ok(!hidden || hidden.isError);
  const tool = tools.TOOLS.find((t) => t.name === "ask_user")!;
  await assert.rejects(tool.handler(yesNo("가"), { sessionId: null, engine: "job", emit: () => {} }), /사용자가 보고 있는 채팅에서만/);
  const idle = chat.createSession("claude");
  const late = await askUser(idle, yesNo("가"));
  assert.ok(late.isError && late.content[0].text.includes("답하는 동안에만 물을 수 있습니다"));
  assert.deepEqual(asksOf(idle), []);
});

test("지침: 사용자에게 물을 때는 질문 카드를 쓰게 하고, 글로 물어보라던 옛 문장과 어긋나지 않는다", async () => {
  const { systemPrompt } = await import("../src/agent/prompt.ts");
  const prompt = systemPrompt();
  const section = prompt.slice(prompt.indexOf("# 사용자에게 물을 때"), prompt.indexOf("# 데이터"));
  for (const phrase of ["ask_user", "get_profile", "한 번에 4개까지", "가정을 밝히고", "2~5개", "kind=amount", "kind=number", "한 문장으로 답변을 끝냅니다", "set_profile", "다시 묻지 않고", "글로 물어도 됩니다", "도구 목록에 없으면"]) {
    assert.ok(section.includes(phrase), phrase);
  }
  // 다른 절은 이 규칙을 가리킨다. 따로 "물어본다"고만 적어 둔 문장은 남기지 않는다.
  assert.doesNotMatch(prompt, /없으면 물어본 뒤|없으면 질문\)|않았으면 물어봅니다/);
  assert.ok(prompt.split('"사용자에게 물을 때"대로').length >= 5);
});
