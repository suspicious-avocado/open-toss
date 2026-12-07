export async function api<T = any>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers: init?.body ? { "content-type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `요청 실패 (${res.status})`);
  return data as T;
}

export type Part =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; status: "start" | "done" | "error"; input?: unknown }
  | { type: "approval"; approvalId: string }
  | { type: "dashboard"; dashboardId: string; title: string }
  | { type: "error"; text: string };
export type Message = { id: string; role: "user" | "assistant"; parts: Part[] };
export type Engine = "claude" | "codex";
export type CollectStatus = {
  state: "idle" | "running" | "ok" | "error";
  configured: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  summary: string | null;
  error: string | null;
  nextAt: string | null;
};
export type AppState = {
  mode: "demo" | "live";
  collect: CollectStatus;
  settings: { engine: Engine; claudeModel: string; codexModel: string; externalMcpWrite: boolean };
  externalMcp: { path: string; toolCount: number };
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
