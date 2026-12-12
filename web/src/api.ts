import type { ChartPart } from "../../src/core/chat-chart.ts";
import type { AskAnswer, AskPart, AskStatus } from "../../src/core/ask.ts";
// 질문 카드의 모양과 규칙은 서버와 같은 파일을 쓴다 (src/core/ask.ts, 순수한 규칙만 있다).
export type { AskAnswer, AskPart, AskQuestion, AskStatus } from "../../src/core/ask.ts";
import type { CardsPart } from "../../src/core/cards.ts";
export type { LinkCard } from "../../src/core/cards.ts";

/** 서버가 거절했거나(status) 서버에 닿지 못했을 때(status 0). */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// 정적 데모(설치 없이 보는 화면)에는 서버가 없다. 그때는 브라우저 안의 가짜 서버가 대신 답한다.
// __STATIC_DEMO__는 빌드할 때 정해지고, 평소 빌드에서는 아래 데모용 갈래가 통째로 빠진다.
const demoBackend = () => import("./static-demo/browser.ts");
async function demoRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const { request } = await demoBackend();
  try {
    return (await request(method, path, body)) as T;
  } catch (e) {
    throw new ApiError((e as { status?: number }).status ?? 400, (e as Error).message);
  }
}

export async function api<T = any>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  if (__STATIC_DEMO__) return demoRequest<T>(init?.method ?? (init?.body ? "POST" : "GET"), path, init?.body);
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: init?.method ?? (init?.body ? "POST" : "GET"),
      headers: init?.body ? { "content-type": "application/json" } : undefined,
      body: init?.body ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError(0, "컴퓨터에 닿지 않습니다. 컴퓨터가 켜져 있는지, 이 기기의 Tailscale이 켜져 있는지 확인해 주세요.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `요청 실패 (${res.status})`);
  return data as T;
}

export type UploadInfo = { id: string; name: string; kind: "image" | "pdf" | "text"; mime: string; size: number };
/** 파일을 이 컴퓨터의 open-toss에 올린다. 돌려받은 번호를 메시지에 붙여 보낸다. */
export async function uploadFile(file: File): Promise<UploadInfo> {
  if (__STATIC_DEMO__) return demoRequest<UploadInfo>("POST", "/uploads");
  let res: Response;
  try {
    res = await fetch("/api/uploads", { method: "POST", headers: { "content-type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(file.name) }, body: file });
  } catch {
    throw new ApiError(0, "파일을 올리지 못했습니다. 연결을 확인해 주세요.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `올리기 실패 (${res.status})`);
  return data as UploadInfo;
}

// ── 거래 파일 가져오기 (은행·카드사에서 내려받은 엑셀·CSV) ───────────────
export type ImportKind = "bank" | "savings" | "card" | "securities" | "other";
export type ImportColumn = "date" | "time" | "out" | "in" | "amount" | "cancelAmount" | "type" | "description" | "summary" | "counterparty" | "memo" | "balance";
/** 역할 → 열 번호(0부터). 고칠 때 null은 "이 역할의 열은 없다"는 뜻이다. */
export type ImportMapping = Partial<Record<ImportColumn, number | null>>;
export type ImportRow = { occurredAt: string; amount: number; description: string; counterparty?: string; balanceAfter?: number };
export type ImportPreview = {
  id: string; name: string; format: "csv" | "xlsx" | "html"; kind: ImportKind; kindGuess: "bank" | "card";
  headerRow: number; headers: string[]; mapping: ImportMapping;
  totalRows: number; parsedRows: number; skippedRows: number; skipped: { row: number; reason: string; text: string }[];
  dateRange: { from: string; to: string } | null; sumIn: number; sumOut: number; sample: ImportRow[];
  latestBalance: number | null; suggested: { institution?: string; numberTail?: string }; warnings: string[];
};
export type ImportResult = {
  accountId: string; institution: string; accountName: string; kind: ImportKind; numberTail: string | null;
  received: number; inserted: number; duplicates: number; skippedRows: number; balance: number;
};
export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
/** 거래 파일을 올려, 무엇을 어떻게 읽었는지 돌려받는다. 원장에는 아직 넣지 않는다. */
export async function previewImportFile(file: File): Promise<ImportPreview> {
  if (__STATIC_DEMO__) return demoRequest<ImportPreview>("POST", "/import/preview");
  if (file.size > IMPORT_MAX_BYTES) throw new ApiError(413, "파일이 너무 큽니다. 10MB까지 가져올 수 있어요. 기간을 나눠서 내려받아 주세요.");
  let res: Response;
  try {
    res = await fetch("/api/import/preview", { method: "POST", headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(file.name) }, body: file });
  } catch {
    throw new ApiError(0, "파일을 올리지 못했습니다. 연결을 확인해 주세요.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `파일을 읽지 못했습니다 (${res.status})`);
  return data as ImportPreview;
}

export type Part =
  | ChartPart
  | { type: "text"; text: string; summary?: string }
  | { type: "file"; id: string; name: string; kind: UploadInfo["kind"] }
  // label: 진행 표시에 쓸 말을 서버가 정해 준 도구. detail: 그 옆에 보여 줄 짧은 내용(검색어, 읽는 사이트).
  | { type: "tool"; id: string; name: string; status: "start" | "done" | "error"; input?: unknown; label?: string; detail?: string }
  | { type: "approval"; approvalId: string }
  | { type: "dashboard"; dashboardId: string; title: string }
  // 에이전트가 띄운 질문 카드. 상태(열림·답함·직접 답함·바뀜)와 답이 함께 온다.
  | AskPart
  // 에이전트가 웹에서 찾은 것을 보여 주는 카드 묶음.
  | CardsPart
  | { type: "note"; text: string }
  | { type: "cut" }
  | { type: "error"; text: string };
export type QueueItem = { id: string; text: string; files: number };
/** 대화마다 서버가 흘려보내는 실시간 이벤트. */
export type StreamEvent =
  | { type: "snapshot"; running: boolean; parts: Part[]; queue?: QueueItem[]; startedAt?: number | null }
  | { type: "parts"; parts: Part[]; startedAt?: number | null }
  | { type: "queue"; queue: QueueItem[] }
  // 질문 카드의 상태가 바뀌었다. 지금 받고 있는 답 속의 카드든 지난 답 속의 카드든 같은 이벤트로 온다.
  | { type: "ask"; askId: string; status: AskStatus; answers?: AskAnswer[] }
  | { type: "data_changed" }
  | { type: "done" };
/** 대화의 실시간 이벤트를 받기 시작한다. 돌려준 함수로 끊는다. */
export function openEvents(sessionId: string, onEvent: (e: StreamEvent) => void): () => void {
  if (__STATIC_DEMO__) {
    let closed = false, off = () => {};
    void demoBackend().then(({ subscribe }) => { if (!closed) off = subscribe(sessionId, onEvent); });
    return () => { closed = true; off(); };
  }
  const es = new EventSource(`/api/sessions/${sessionId}/events`);
  es.onmessage = (m) => onEvent(JSON.parse(m.data));
  return () => es.close();
}
export type Run = {
  id: string; kind: "chat" | "job"; job: string | null; trigger: string; engine: Engine | null;
  status: "pending" | "running" | "completed" | "failed" | "interrupted" | "stopped" | "skipped";
  title: string; summary: string | null; error: string | null; errorCode: string | null; toolCalls: number;
  createdAt: string; startedAt: string | null; finishedAt: string | null;
};
export type Routine = {
  id: string; title: string; prompt: string; cadence: "daily" | "weekly" | "monthly"; hour: number;
  weekday: number | null; month_day: number | null; enabled: number; next_run_at: string; last_run_at: string | null;
};
export type Message = { id: string; role: "user" | "assistant"; parts: Part[] };
export type Engine = "claude" | "codex";
export type CollectStatus = {
  state: "idle" | "running" | "ok" | "error";
  configured: boolean;
  /** 인증서 비밀번호가 어디에 있는지. "file"이면 예전 방식의 평문 파일이다. */
  passwordSource?: "env" | "keychain" | "dpapi" | "secret-service" | "file" | null;
  startedAt: string | null;
  finishedAt: string | null;
  summary: string | null;
  error: string | null;
  nextAt: string | null;
};
export type Session = { role: "owner" | "device" | null; device: { id: string; name: string } | null; mode: "demo" | "live" };
export type Endpoint = { url: string; kind: "tailscale-https" | "tailscale" | "lan"; secure: boolean };
export type Device = { id: string; name: string; pairedAt: string; lastSeenAt: string | null; lastSource: "loopback" | "tailnet" | "private" | "public" | null };
export type PhoneStatus = {
  access: boolean;
  hostPinned: boolean;
  tailscale: boolean;
  endpoints: Endpoint[];
  devices: Device[];
  offer: { code: string; expiresAt: number; links: (Endpoint & { link: string; qr: string[] })[] } | null;
};
export type Autostart = { supported: boolean; enabled: boolean; managed: boolean };
export type AppState = {
  mode: "demo" | "live";
  role: "owner" | "device";
  collect: CollectStatus;
  settings: {
    engine: Engine; claudeModel: string; codexModel: string; externalMcpWrite: boolean; engineFailover: boolean; autoClassify: boolean;
    /** 채팅 에이전트가 웹을 찾아봐도 되는지. webResearchLocked면 환경 변수로 꺼 둔 것이라 화면에서 켤 수 없다. */
    webResearch: boolean; webResearchLocked: boolean;
  };
  unreadChats: number;
  externalMcp: { path: string; toolCount: number } | null;
  unread: number;
};

const nf = new Intl.NumberFormat("ko-KR");
export const won = (n: number) => `${nf.format(Math.round(n))}원`;
/** 큰 금액을 억·만 단위로 줄여 쓴다. */
export function wonShort(n: number): string {
  const sign = n < 0 ? "-" : "";
  const v = Math.abs(Math.round(n));
  if (v >= 100_000_000) {
    const eok = Math.floor(v / 100_000_000), man = Math.round((v % 100_000_000) / 10_000);
    return `${sign}${eok}억${man ? ` ${nf.format(man)}만` : ""}원`;
  }
  if (v >= 10_000) return `${sign}${nf.format(Math.round(v / 10_000))}만원`;
  return `${sign}${nf.format(v)}원`;
}
export const num = (n: number) => nf.format(Math.round(n * 100) / 100);
