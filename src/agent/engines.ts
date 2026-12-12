// 구독 AI 엔진 어댑터. 둘 다 사용자의 로컬 로그인(Claude Code / Codex CLI)을 그대로 쓰고,
// open-toss MCP 서버에 붙어 같은 도구를 호출한다. 엔진 내장 도구(셸·파일)는 쓰지 않는다.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { Codex, type UserInput } from "@openai/codex-sdk";
import { DATA_DIR } from "../core/db.ts";
import { settings } from "../server/settings.ts";
import { systemPrompt } from "./prompt.ts";

export type EngineName = "claude" | "codex";
export type EngineEvent =
  | { type: "text"; delta: string }
  | { type: "tool"; id: string; name: string; status: "start" | "done" | "error"; input?: unknown }
  | { type: "session"; engineSessionId: string }
  /** 구독 사용량 한도에 걸려 멈췄다. resetsAt은 한도가 풀리는 시각(ms), 모르면 null. */
  | { type: "limit"; resetsAt: number | null; message: string }
  /** 실행이 끝날 때 한 번: 모델을 몇 번 불렀고 토큰을 얼마나 썼는지. */
  | { type: "usage"; turns?: number; inputTokens?: number; outputTokens?: number }
  | { type: "error"; message: string };

export type RunInput = {
  prompt: string;
  mcpUrl: string;                 // 이 채팅 세션 전용 MCP 주소 (토큰 포함)
  engineSessionId: string | null; // 이어 갈 엔진 쪽 대화 id
  signal: AbortSignal;
  /** 함께 보여 줄 사진과 PDF. 글 파일은 prompt에 이미 실려 있다. */
  attachments?: { path: string; mime: string; name: string; kind: "image" | "pdf" }[];
  /** 에이전트 지침. 비우면 채팅용 기본 지침을 쓴다. 백그라운드 작업은 일에 맞는 짧은 지침을 준다. */
  instructions?: string;
  /** 모델을 부를 수 있는 최대 횟수. 사용자 없이 도는 작업이 끝없이 돌지 않게 한다. */
  maxTurns?: number;
};

// 엔진이 내장 도구로 건드릴 수 있는 범위를 빈 폴더로 한정한다.
export const WORKDIR = join(DATA_DIR, "agent-workdir");
mkdirSync(WORKDIR, { recursive: true });
const MCP_NAME = "opentoss";
const stripPrefix = (name: string) => name.replace(/^mcp__opentoss__/, "");

export async function* runClaude(input: RunInput): AsyncGenerator<EngineEvent> {
  const abort = new AbortController();
  input.signal.addEventListener("abort", () => abort.abort(), { once: true });
  const model = settings().claudeModel || undefined;
  const stream = query({
    prompt: input.attachments?.length ? claudeMessage(input) : input.prompt,
    options: {
      systemPrompt: input.instructions ?? systemPrompt(),
      tools: [],                              // 내장 도구 전부 끔
      mcpServers: { [MCP_NAME]: { type: "http", url: input.mcpUrl, timeout: 120_000 } },
      allowedTools: [`mcp__${MCP_NAME}`],
      strictMcpConfig: true,
      settingSources: [],                     // 사용자의 CLAUDE.md·훅·다른 MCP를 끌어오지 않는다
      permissionMode: "dontAsk",
      includePartialMessages: true,
      cwd: WORKDIR,
      maxTurns: input.maxTurns ?? 150,
      abortController: abort,
      ...(model ? { model } : {}),
      ...(input.engineSessionId ? { resume: input.engineSessionId } : {}),
    },
  });

  let announced = false;
  let needBreak = false; // 도구 호출 뒤 이어지는 글은 문단을 나눈다
  // 한도 거절 알림은 요청이 실제로 막혔을 때만 '한도'로 전한다 (초과 사용으로 이어지는 경우가 있다).
  let rejected: { resetsAt: number | null } | null = null;
  let limitSent = false;
  for await (const msg of stream) {
    if (msg.type === "rate_limit_event") {
      const info = msg.rate_limit_info;
      if (info.status === "rejected") rejected = { resetsAt: toMillis(info.resetsAt) };
      continue;
    }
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
      if (msg.error === "rate_limit") {
        limitSent = true;
        yield { type: "limit", resetsAt: rejected?.resetsAt ?? null, message: claudeErrorText(msg.error) };
      } else if (msg.error) yield { type: "error", message: claudeErrorText(msg.error) };
    } else if (msg.type === "user" && msg.parent_tool_use_id === null && Array.isArray(msg.message.content)) {
      for (const block of msg.message.content) {
        if (typeof block === "object" && block.type === "tool_result") {
          yield { type: "tool", id: block.tool_use_id, name: "", status: block.is_error ? "error" : "done" };
          needBreak = true;
        }
      }
    } else if (msg.type === "result") {
      yield { type: "usage", turns: msg.num_turns, inputTokens: msg.usage?.input_tokens, outputTokens: msg.usage?.output_tokens };
      if (msg.subtype === "success") continue;
      if (rejected && !limitSent) yield { type: "limit", resetsAt: rejected.resetsAt, message: claudeErrorText("rate_limit") };
      else if (msg.subtype === "error_max_turns") yield { type: "error", message: "단계가 너무 많아 여기서 멈췄습니다. 이어서 하라고 말하면 계속합니다." };
      else if (!limitSent) yield { type: "error", message: `에이전트가 중단되었습니다 (${msg.subtype}).` };
    }
  }
}

/** 한도가 풀리는 시각을 ms로 맞춘다. SDK는 초 단위로 준다. */
const toMillis = (at: number | undefined) => (at == null ? null : at < 1e12 ? at * 1000 : at);

/**
 * Codex의 실패 문구가 구독 사용량 한도인지 본다. 맞으면 풀리는 시각(모르면 null)을 돌려준다.
 * 문구 예: "You've hit your usage limit. Try again in 3 hours 20 minutes."
 */
export function codexLimit(message: string, now = Date.now()): { resetsAt: number | null } | null {
  if (!/usage limit|rate limit|quota|too many requests|\b429\b/i.test(message)) return null;
  const part = (unit: string) => Number(message.match(new RegExp(`(\\d+)\\s*${unit}`, "i"))?.[1] ?? 0);
  const wait = part("day") * 86_400_000 + part("hour") * 3_600_000 + part("minute") * 60_000;
  return { resetsAt: wait > 0 ? now + wait : null };
}

/** 사진·PDF가 붙은 메시지는 글 한 줄 대신 내용 묶음으로 보낸다. */
async function* claudeMessage(input: RunInput): AsyncGenerator<SDKUserMessage> {
  const blocks = (input.attachments ?? []).map((f) => {
    const data = readFileSync(f.path).toString("base64");
    return f.kind === "pdf"
      ? { type: "document" as const, title: f.name, source: { type: "base64" as const, media_type: "application/pdf" as const, data } }
      : { type: "image" as const, source: { type: "base64" as const, media_type: f.mime as "image/png" | "image/jpeg" | "image/gif" | "image/webp", data } };
  });
  yield { type: "user", parent_tool_use_id: null, message: { role: "user", content: [...blocks, { type: "text", text: input.prompt }] } } as SDKUserMessage;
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
      // 헤드리스라 Codex 쪽 MCP 승인 창은 끈다. 도구는 조회·기록만 하고 돈을 움직이지 않는다.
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
    ? `<instructions>\n${input.instructions ?? systemPrompt()}\n\n셸 명령과 파일 도구는 쓰지 말고 ${MCP_NAME} MCP 도구만 사용합니다.\n</instructions>\n\n${input.prompt}`
    : input.prompt;
  // Codex는 사진만 함께 볼 수 있다 (PDF는 실행기가 미리 걸러 안내한다).
  const images: UserInput[] = (input.attachments ?? []).filter((f) => f.kind === "image").map((f) => ({ type: "local_image", path: f.path }));
  const { events } = await thread.runStreamed(images.length ? [{ type: "text", text: prompt }, ...images] : prompt, { signal: input.signal });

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
    } else if (ev.type === "turn.completed") {
      yield { type: "usage", inputTokens: ev.usage?.input_tokens, outputTokens: ev.usage?.output_tokens };
    } else if (ev.type === "turn.failed" || ev.type === "error") {
      const message = ev.type === "turn.failed" ? ev.error.message : ev.message;
      const limit = codexLimit(message);
      if (limit) yield { type: "limit", resetsAt: limit.resetsAt, message: "Codex(ChatGPT) 구독 사용량 한도에 도달했습니다." };
      else yield { type: "error", message: `Codex 오류: ${message}` };
    }
  }
}

/** 엔진마다 다른 점은 이 표에 적고, 실행기는 엔진 이름이 아니라 이 값을 보고 갈라진다. */
export type Engine = {
  name: EngineName;
  label: string;
  /** PDF를 직접 읽을 수 있는지. */
  readsPdf: boolean;
  /** 지침을 넣는 자리가 따로 있는지. 없으면 대화 첫 차례에 지침을 함께 싣는다. */
  nativeInstructions: boolean;
  run: (input: RunInput) => AsyncGenerator<EngineEvent>;
};
export const ENGINES: Record<EngineName, Engine> = {
  claude: { name: "claude", label: "Claude", readsPdf: true, nativeInstructions: true, run: runClaude },
  codex: { name: "codex", label: "Codex", readsPdf: false, nativeInstructions: false, run: runCodex },
};
export const otherEngine = (name: EngineName): EngineName => (name === "claude" ? "codex" : "claude");
