// 구독 AI 엔진 어댑터. 둘 다 사용자의 로컬 로그인(Claude Code / Codex CLI)을 그대로 쓰고,
// open-toss MCP 서버에 붙어 같은 도구를 호출한다. 엔진 내장 도구(셸·파일)는 쓰지 않는다.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { Codex } from "@openai/codex-sdk";
import { DATA_DIR } from "../core/db.ts";
import { settings } from "../server/settings.ts";
import { systemPrompt } from "./prompt.ts";

export type EngineName = "claude" | "codex";
export type EngineEvent =
  | { type: "text"; delta: string }
  | { type: "tool"; id: string; name: string; status: "start" | "done" | "error"; input?: unknown }
  | { type: "session"; engineSessionId: string }
  | { type: "error"; message: string };

export type RunInput = {
  prompt: string;
  mcpUrl: string;                 // 이 채팅 세션 전용 MCP 주소 (토큰 포함)
  engineSessionId: string | null; // 이어 갈 엔진 쪽 대화 id
  signal: AbortSignal;
};

// 엔진이 내장 도구로 건드릴 수 있는 범위를 빈 폴더로 한정한다.
const WORKDIR = join(DATA_DIR, "agent-workdir");
mkdirSync(WORKDIR, { recursive: true });
const MCP_NAME = "opentoss";
const stripPrefix = (name: string) => name.replace(/^mcp__opentoss__/, "");

export async function* runClaude(input: RunInput): AsyncGenerator<EngineEvent> {
  const abort = new AbortController();
  input.signal.addEventListener("abort", () => abort.abort(), { once: true });
  const model = settings().claudeModel || undefined;
  const stream = query({
    prompt: input.prompt,
    options: {
      systemPrompt: systemPrompt(),
      tools: [],                              // 내장 도구 전부 끔
      mcpServers: { [MCP_NAME]: { type: "http", url: input.mcpUrl, timeout: 120_000 } },
      allowedTools: [`mcp__${MCP_NAME}`],
      strictMcpConfig: true,
      settingSources: [],                     // 사용자의 CLAUDE.md·훅·다른 MCP를 끌어오지 않는다
      permissionMode: "dontAsk",
      includePartialMessages: true,
      cwd: WORKDIR,
      maxTurns: 150,
      abortController: abort,
      ...(model ? { model } : {}),
      ...(input.engineSessionId ? { resume: input.engineSessionId } : {}),
    },
  });

  let announced = false;
  let needBreak = false; // 도구 호출 뒤 이어지는 글은 문단을 나눈다
  for await (const msg of stream) {
    if (!announced && "session_id" in msg && msg.session_id) {
      announced = true;
      yield { type: "session", engineSessionId: msg.session_id };
    }
    if (msg.type === "stream_event" && msg.parent_tool_use_id === null) {
      const ev = msg.event;
      if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
        yield { type: "text", delta: (needBreak ? "\n\n" : "") + ev.delta.text };
        needBreak = false;
      }
    } else if (msg.type === "assistant" && msg.parent_tool_use_id === null) {
      for (const block of msg.message.content) {
        if (block.type === "tool_use") {
          yield { type: "tool", id: block.id, name: stripPrefix(block.name), status: "start", input: block.input };
        }
      }
      if (msg.error) yield { type: "error", message: claudeErrorText(msg.error) };
    } else if (msg.type === "user" && msg.parent_tool_use_id === null && Array.isArray(msg.message.content)) {
      for (const block of msg.message.content) {
        if (typeof block === "object" && block.type === "tool_result") {
          yield { type: "tool", id: block.tool_use_id, name: "", status: block.is_error ? "error" : "done" };
          needBreak = true;
        }
      }
    } else if (msg.type === "result" && msg.subtype !== "success") {
      yield { type: "error", message: `에이전트가 중단되었습니다 (${msg.subtype}).` };
    }
  }
}

function claudeErrorText(code: string): string {
  if (code === "authentication_failed") return "Claude 로그인이 필요합니다. 터미널에서 `claude`를 실행해 로그인해 주세요.";
  if (code === "rate_limit") return "Claude 구독 사용량 한도에 도달했습니다. 잠시 뒤 다시 시도하거나 설정에서 엔진을 바꿔 보세요.";
  if (code === "billing_error") return "Claude 결제·구독 상태를 확인해 주세요.";
  return `Claude 오류: ${code}`;
}

export async function* runCodex(input: RunInput): AsyncGenerator<EngineEvent> {
  const codex = new Codex({
    config: {
      // 도구 실행 여부는 open-toss의 승인 절차가 맡으므로 Codex 쪽 MCP 승인 창은 끈다 (헤드리스라 응답할 사람이 없다).
      mcp_servers: { [MCP_NAME]: { url: input.mcpUrl, tool_timeout_sec: 120, default_tools_approval_mode: "approve" } },
    },
  });
  const model = settings().codexModel || undefined;
  const options = {
    sandboxMode: "read-only" as const,
    approvalPolicy: "never" as const,
    workingDirectory: WORKDIR,
    skipGitRepoCheck: true,
    webSearchMode: "disabled" as const,
    ...(model ? { model } : {}),
  };
  const fresh = !input.engineSessionId;
  const thread = fresh ? codex.startThread(options) : codex.resumeThread(input.engineSessionId!, options);
  // Codex SDK에는 시스템 프롬프트 자리가 없어 대화 첫 턴에 지침을 함께 싣는다.
  const prompt = fresh
    ? `<instructions>\n${systemPrompt()}\n\n셸 명령과 파일 도구는 쓰지 말고 ${MCP_NAME} MCP 도구만 사용합니다.\n</instructions>\n\n${input.prompt}`
    : input.prompt;
  const { events } = await thread.runStreamed(prompt, { signal: input.signal });

  let wroteText = false;
  for await (const ev of events) {
    if (ev.type === "thread.started") yield { type: "session", engineSessionId: ev.thread_id };
    else if (ev.type === "item.started" && ev.item.type === "mcp_tool_call") {
      yield { type: "tool", id: ev.item.id, name: ev.item.tool, status: "start", input: ev.item.arguments };
    } else if (ev.type === "item.completed") {
      const item = ev.item;
      if (item.type === "mcp_tool_call") {
        yield { type: "tool", id: item.id, name: item.tool, status: item.status === "failed" ? "error" : "done" };
      } else if (item.type === "agent_message" && item.text) {
        yield { type: "text", delta: (wroteText ? "\n\n" : "") + item.text };
        wroteText = true;
      } else if (item.type === "error") {
        yield { type: "error", message: `Codex 오류: ${item.message}` };
      }
    } else if (ev.type === "turn.failed") yield { type: "error", message: `Codex 오류: ${ev.error.message}` };
    else if (ev.type === "error") yield { type: "error", message: `Codex 오류: ${ev.message}` };
  }
}

export const ENGINES: Record<EngineName, (input: RunInput) => AsyncGenerator<EngineEvent>> = { claude: runClaude, codex: runCodex };
