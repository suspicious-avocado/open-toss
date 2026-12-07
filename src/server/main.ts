// open-toss 서버: 웹 앱(API + 정적 파일)과 MCP 엔드포인트를 한 포트로 제공한다.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { all, get, run, DATA_DIR } from "../core/db.ts";
import * as ledger from "../core/ledger.ts";
import * as boards from "../core/boards.ts";
import { handleMcp, toolsFor } from "../agent/mcp.ts";
import { SYNC_PROMPT } from "../agent/prompt.ts";
import type { EngineName } from "../agent/engines.ts";
import { device, DEVICE_MODE, asAdb, asMock } from "../device/index.ts";
import { findAdb } from "../device/adb.ts";
import { renderScreen } from "../device/types.ts";
import * as chat from "./chat.ts";
import { settings, updateSettings } from "./settings.ts";

const PORT = Number(process.env.OPEN_TOSS_PORT ?? 8787);
const HOST = process.env.OPEN_TOSS_HOST ?? "127.0.0.1";
const WEB_DIR = resolve(import.meta.dirname, "../../web/dist");
// 앱 안의 에이전트만 아는 키. 프로세스마다 새로 만들고 저장하지 않는다.
const INTERNAL_KEY = randomBytes(24).toString("base64url");
const sessionMcpUrl = (sessionId: string) => `http://127.0.0.1:${PORT}/mcp/${INTERNAL_KEY}/s/${sessionId}`;

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 4 * 1024 * 1024) throw new HttpError(413, "요청이 너무 큽니다.");
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "JSON 형식이 아닙니다.");
  }
}

const json = (res: ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

function authed(req: IncomingMessage): boolean {
  const cookie = req.headers.cookie?.split(";").map((c) => c.trim()).find((c) => c.startsWith("ot="))?.slice(3) ?? "";
  const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
  return same(cookie, settings().token) || same(bearer, settings().token);
}

type Handler = (ctx: { req: IncomingMessage; res: ServerResponse; params: string[]; url: URL; body: any }) => unknown | Promise<unknown>;
const routes: { method: string; pattern: RegExp; handler: Handler }[] = [];
const route = (method: string, path: string, handler: Handler) =>
  routes.push({ method, pattern: new RegExp(`^${path.replace(/:\w+/g, "([^/]+)")}$`), handler });

// ── 상태·설정 ─────────────────────────────────────────────────────────────
route("GET", "/api/state", async () => {
  const s = settings();
  return {
    mode: DEVICE_MODE,
    device: await device.status(),
    waitingForAuth: asMock()?.waitingForAuth ?? false,
    settings: { engine: s.engine, claudeModel: s.claudeModel, codexModel: s.codexModel, allowBlindTaps: s.allowBlindTaps, externalMcpWrite: s.externalMcpWrite },
    externalMcp: { path: `/mcp/${s.token}`, toolCount: toolsFor(s.externalMcpWrite ? "full" : "readonly").length },
    unread: get<{ n: number }>("SELECT COUNT(*) AS n FROM notification WHERE read = 0")!.n,
    pendingApprovals: get<{ n: number }>("SELECT COUNT(*) AS n FROM approval WHERE status = 'pending'")!.n,
  };
});
route("PATCH", "/api/settings", ({ body }) => {
  const s = updateSettings(body);
  return { engine: s.engine, claudeModel: s.claudeModel, codexModel: s.codexModel, allowBlindTaps: s.allowBlindTaps, externalMcpWrite: s.externalMcpWrite };
});

// ── 폰 ────────────────────────────────────────────────────────────────────
route("GET", "/api/device/screen", async () => {
  const screen = await device.observe();
  return { app: screen.app, text: renderScreen(screen) };
});
route("POST", "/api/device/pair", async ({ body }) => {
  const adb = asAdb();
  if (!adb) throw new HttpError(400, "데모 모드에서는 폰을 연결하지 않습니다.");
  if (!findAdb()) throw new HttpError(400, "adb가 없습니다. 터미널에서 `npm run setup:adb`를 먼저 실행하세요.");
  const host = String(body.host ?? "").trim();
  if (!/^[\w.:-]+$/.test(host)) throw new HttpError(400, "IP 주소를 확인해 주세요.");
  const out: string[] = [];
  if (body.pairPort && body.code) out.push(await adb.pair(host, Number(body.pairPort), String(body.code).trim()));
  if (body.port) out.push(await adb.connect(host, Number(body.port)));
  return { output: out.join("\n"), device: await device.status() };
});
route("POST", "/api/device/mock-auth", () => ({ ok: asMock()?.completeAuth() ?? false }));

// ── 데이터 ────────────────────────────────────────────────────────────────
route("GET", "/api/overview", () => ledger.overview());
route("GET", "/api/categories", () => ledger.categories());
route("GET", "/api/transactions", ({ url }) => {
  const q = url.searchParams;
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (q.get("month")) { where.push("month = ?"); params.push(q.get("month")!); }
  if (q.get("group")) { where.push("category_group = ?"); params.push(q.get("group")!); }
  if (q.get("pending") === "1") where.push("category_source = 'pending'");
  if (q.get("q")) { where.push("description LIKE ?"); params.push(`%${q.get("q")}%`); }
  const limit = Math.min(300, Number(q.get("limit") ?? 100));
  return all(
    `SELECT id, occurred_at, amount, description, account, category_id, category, category_group, category_kind, category_source
     FROM v_txn ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY occurred_at DESC LIMIT ?`, ...params, limit,
  );
});
route("PATCH", "/api/transactions/:id", ({ params, body }) => {
  ledger.setCategoryByUser(params[0], String(body.categoryId));
  return { ok: true };
});

// ── 목표·대시보드·알림 ───────────────────────────────────────────────────
route("GET", "/api/goals", () => boards.listGoals());
route("DELETE", "/api/goals/:id", ({ params }) => (run("DELETE FROM goal WHERE id = ?", params[0]), { ok: true }));
route("GET", "/api/dashboards", () => boards.listDashboards().map((d) => ({ id: d.id, title: d.title, widgetCount: d.widgets.length })));
route("GET", "/api/dashboards/:id", ({ params }) => boards.dashboardData(params[0]));
route("DELETE", "/api/dashboards/:id", ({ params }) => (run("DELETE FROM dashboard WHERE id = ?", params[0]), { ok: true }));
route("GET", "/api/alerts", () => all("SELECT id, name, op, threshold, message, enabled, last_value, last_state, last_checked_at FROM alert ORDER BY created_at"));
route("PATCH", "/api/alerts/:id", ({ params, body }) => (run("UPDATE alert SET enabled = ? WHERE id = ?", body.enabled ? 1 : 0, params[0]), { ok: true }));
route("DELETE", "/api/alerts/:id", ({ params }) => (run("DELETE FROM alert WHERE id = ?", params[0]), { ok: true }));
route("GET", "/api/notifications", () => all("SELECT * FROM notification ORDER BY created_at DESC LIMIT 100"));
route("POST", "/api/notifications/read", () => (run("UPDATE notification SET read = 1 WHERE read = 0"), { ok: true }));

// ── 승인 ──────────────────────────────────────────────────────────────────
route("GET", "/api/approvals", () => boards.listApprovals().map((a) => ({ ...a, details: JSON.parse(a.details) })));
route("POST", "/api/approvals/:id/decision", async ({ params, body }) => {
  const a = boards.decideApproval(params[0], !!body.approve);
  if (a.session_id) void resumeAfterDecision(a.session_id, a.id, a.title, a.status === "approved");
  return { ...a, details: JSON.parse(a.details) };
});

/** 승인·거절 결과를 그 대화의 에이전트에게 알려 이어서 진행하게 한다. */
async function resumeAfterDecision(sessionId: string, approvalId: string, title: string, approved: boolean) {
  for (let i = 0; i < 240 && chat.isRunning(sessionId); i++) await new Promise((r) => setTimeout(r, 500));
  if (chat.isRunning(sessionId)) return;
  try {
    chat.send({
      sessionId, mcpUrl: sessionMcpUrl(sessionId),
      display: approved ? `승인했어요: ${title}` : `거절했어요: ${title}`,
      prompt: approved
        ? `승인됨 (approvalId: ${approvalId}, "${title}"). 승인된 내용 그대로 지금 실행해 줘. 최종 확인 화면이 승인 내용과 다르면 누르지 말고 알려 줘. 승인은 10분간 유효해.`
        : `거절됨 (approvalId: ${approvalId}, "${title}"). 실행하지 마.`,
    });
  } catch { /* 대화가 지워졌거나 다시 실행 중이면 건너뛴다 */ }
}

// ── 채팅 ──────────────────────────────────────────────────────────────────
route("GET", "/api/sessions", () => chat.listSessions());
route("POST", "/api/sessions", ({ body }) => ({ id: chat.createSession(body.engine as EngineName | undefined) }));
route("GET", "/api/sessions/:id", ({ params }) => ({ messages: chat.sessionMessages(params[0]), running: chat.isRunning(params[0]) }));
route("DELETE", "/api/sessions/:id", ({ params }) => (chat.stop(params[0]), run("DELETE FROM chat_session WHERE id = ?", params[0]), { ok: true }));
route("POST", "/api/sessions/:id/stop", ({ params }) => (chat.stop(params[0]), { ok: true }));
route("POST", "/api/sessions/:id/messages", ({ params, body }) => {
  const preset = body.preset === "sync";
  const text = preset ? "토스에서 내 데이터 가져오기" : String(body.text ?? "").trim();
  if (!text) throw new HttpError(400, "메시지가 비어 있습니다.");
  const engine = body.engine === "claude" || body.engine === "codex" ? (body.engine as EngineName) : undefined;
  chat.send({ sessionId: params[0], display: text, prompt: preset ? SYNC_PROMPT : text, engine, mcpUrl: sessionMcpUrl(params[0]) });
  return { ok: true };
});
route("GET", "/api/sessions/:id/events", ({ req, res, params }) => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
  const unsubscribe = chat.subscribe(params[0], (e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
  const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
  req.on("close", () => { clearInterval(ping); unsubscribe(); });
  return STREAMING;
});
const STREAMING = Symbol("streaming");

// ── 정적 파일 ─────────────────────────────────────────────────────────────
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2",
};
function serveStatic(pathname: string, res: ServerResponse) {
  if (!existsSync(join(WEB_DIR, "index.html"))) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    res.end("웹 앱이 아직 빌드되지 않았습니다. `npm run build`를 실행한 뒤 새로고침하세요.");
    return;
  }
  let file = normalize(join(WEB_DIR, pathname));
  if (!file.startsWith(WEB_DIR) || !existsSync(file) || statSync(file).isDirectory()) file = join(WEB_DIR, "index.html");
  const immutable = pathname.startsWith("/assets/");
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache" });
  res.end(readFileSync(file));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const path = url.pathname;
  try {
    // MCP: /mcp/<앱 내부 키>/s/<대화 id> (앱 안의 에이전트, 전체 도구) 또는 /mcp/<접속 토큰> (외부 AI)
    const mcp = path.match(/^\/mcp\/([\w-]+)(?:\/s\/([\w-]+))?$/);
    if (mcp) {
      const [, key, sessionId] = mcp;
      const internal = !!sessionId && same(key, INTERNAL_KEY);
      if (!internal && !(same(key, settings().token) && !sessionId)) throw new HttpError(401, "MCP 접속 키가 올바르지 않습니다.");
      const body = req.method === "POST" ? await readJson(req) : undefined;
      const sid = internal ? sessionId : null;
      const engine = internal ? (get<{ engine: string }>("SELECT engine FROM chat_session WHERE id = ?", sessionId)?.engine ?? "agent") : "external";
      await handleMcp(req, res, body, { sessionId: sid, engine, emit: (e) => chat.emitUi(sid, e) },
        internal || settings().externalMcpWrite ? "full" : "readonly");
      return;
    }

    // 주소의 ?token= 으로 처음 들어오면 쿠키로 바꿔 준다.
    const token = url.searchParams.get("token");
    if (token && same(token, settings().token)) {
      url.searchParams.delete("token");
      res.writeHead(302, { "set-cookie": `ot=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`, location: url.pathname + url.search });
      res.end();
      return;
    }
    if (!authed(req)) {
      if (path.startsWith("/api/")) throw new HttpError(401, "접속 토큰이 필요합니다.");
      res.writeHead(401, { "content-type": "text/html; charset=utf-8" });
      res.end(`<meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;padding:32px;line-height:1.6"><h3>open-toss</h3><p>서버를 켠 터미널에 표시된 주소(<code>?token=…</code> 포함)로 접속해 주세요.</p>`);
      return;
    }

    if (path.startsWith("/api/")) {
      // 쿠키 인증이므로 다른 사이트에서 보낸 변경 요청은 받지 않는다.
      const origin = req.headers.origin;
      if (req.method !== "GET" && origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, "허용되지 않은 출처입니다.");
      for (const r of routes) {
        const m = r.method === req.method ? path.match(r.pattern) : null;
        if (!m) continue;
        const body = req.method === "GET" || req.method === "DELETE" ? {} : await readJson(req);
        const out = await r.handler({ req, res, params: m.slice(1).map(decodeURIComponent), url, body });
        if (out !== STREAMING) json(res, out ?? { ok: true });
        return;
      }
      throw new HttpError(404, "없는 경로입니다.");
    }
    serveStatic(path, res);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 400;
    if (!res.headersSent) json(res, { error: (e as Error).message }, status);
    else res.end();
  }
});

// 알림 조건은 수집 직후 외에도 주기적으로 평가한다 (날짜가 바뀌어 조건이 달라질 수 있으므로).
setInterval(() => { try { boards.evaluateAlerts(); } catch { /* 다음 주기에 다시 */ } }, 10 * 60_000).unref();

server.listen(PORT, HOST, () => {
  const shown = HOST === "0.0.0.0" ? "<이 컴퓨터의 IP>" : HOST;
  console.log(`\n  open-toss  ·  ${DEVICE_MODE === "mock" ? "데모 모드 (가짜 폰·가짜 데이터)" : "실제 폰 모드 (ADB)"}`);
  console.log(`  앱 열기      http://${shown === "127.0.0.1" ? "localhost" : shown}:${PORT}/?token=${settings().token}`);
  console.log(`  외부 AI MCP  http://${shown}:${PORT}/mcp/${settings().token}`);
  console.log(`  데이터 폴더  ${DATA_DIR}\n`);
});
