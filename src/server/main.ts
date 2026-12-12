// open-toss 서버: 웹 앱(API + 정적 파일)과 MCP 엔드포인트를 한 포트로 제공한다.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import qrcode from "qrcode-generator";
import { all, get, run, DATA_DIR } from "../core/db.ts";
import * as ledger from "../core/ledger.ts";
import * as boards from "../core/boards.ts";
import * as assets from "../core/assets.ts";
import { handleMcp, toolsForAudience } from "../agent/mcp.ts";
import { demoCodexModels } from "../demo/codex-models.ts";
import { codexModels } from "./codex-models.ts";
import { WORKDIR, type EngineName } from "../agent/engines.ts";
import * as jobs from "../agent/jobs.ts";
import { webResearch } from "../agent/tools.ts";
import { recentRuns } from "../agent/runs.ts";
import { commitImport, previewImport } from "../collect/import-file.ts";
import { collectStatus, onCollected, refreshCredentialStatus, runIbkCollect } from "../collect/run.ts";
import { startIbkSchedule } from "../collect/schedule.ts";
import { MAX_FILE_BYTES } from "../collect/tabular.ts";
import { seedDemoLedger } from "../demo/seed.ts";
import { announceInsights } from "./insight-news.ts";
import { findingsDue, insightReportFor } from "./insight-findings.ts";
import { APP_CATALOG } from "../core/app-catalog.ts";
import { autostartStatus, disableAutostart, enableAutostart } from "./autostart.ts";
import * as chat from "./chat.ts";
import { AskError } from "../core/ask.ts";
import { createDeviceRegistry, deviceLabel, formatCode, PairingError, type DeviceInfo } from "./devices.ts";
import { dropImport, pruneImports, readImport, stashImport } from "./imports.ts";
import { candidateEndpoints, classifySource, lanAddresses, tailnetAddresses, tailscaleHttpsUrl, type SourceClass } from "./network.ts";
import { createLogos } from "./logos.ts";
import { publicSettings, settings, settingsPatchFor, updateSettings } from "./settings.ts";
import { getUpload, MAX_BYTES, pruneUploads, readUpload, saveUpload } from "./uploads.ts";

const DEMO = process.env.OPEN_TOSS_DEMO === "1";
const PORT = Number(process.env.OPEN_TOSS_PORT ?? 8787);
// 바인드 주소를 직접 정하면 그 주소만 쓴다. 정하지 않으면 이 컴퓨터 안에서만 받고,
// 폰 연결을 켰을 때 Tailscale 주소에서도 받는다.
const HOST_PINNED = process.env.OPEN_TOSS_HOST !== undefined;
const HOST = process.env.OPEN_TOSS_HOST ?? "127.0.0.1";
const ALLOW_PUBLIC = process.env.OPEN_TOSS_ALLOW_PUBLIC === "1";
const WEB_DIR = resolve(import.meta.dirname, "../../web/dist");
// 앱 안의 에이전트만 아는 키. 프로세스마다 새로 만들고 저장하지 않는다.
const INTERNAL_KEY = randomBytes(24).toString("base64url");
// 채팅은 대화마다(/s/), 백그라운드 작업은 실행마다(/r/) 따로 된 MCP 주소를 받는다.
chat.configure({ mcpUrl: (sessionId) => `http://127.0.0.1:${PORT}/mcp/${INTERNAL_KEY}/s/${sessionId}` });
jobs.configure({ mcpUrl: (runId) => `http://127.0.0.1:${PORT}/mcp/${INTERNAL_KEY}/r/${runId}` });
const registry = createDeviceRegistry(join(DATA_DIR, "devices.json"));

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

/** 파일 그대로 온 요청 본문을 읽는다. 한도를 넘으면 받다가 멈춘다. */
async function readBytes(req: IncomingMessage, limit: number, tooBig: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, tooBig);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

const json = (res: ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

// ── 누가 보낸 요청인가 ────────────────────────────────────────────────────
// 주인: 이 컴퓨터의 터미널에 나온 토큰으로 들어온 브라우저. 기기 연결·해제를 할 수 있다.
// 기기: 연결 코드로 들어온 폰. 자기 열쇠만 갖고, 다른 기기를 관리하거나 주인 토큰을 볼 수 없다.
type Who = { role: "owner" } | { role: "device"; device: DeviceInfo };

const cookie = (req: IncomingMessage, name: string) =>
  req.headers.cookie?.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v) ?? "";
};
const viaProxy = (req: IncomingMessage) => classifySource(req.socket.remoteAddress) === "loopback" && !!header(req, "x-forwarded-for");

/** 요청이 어디서 왔는지. `tailscale serve`를 거치면 원래 주소가 헤더에 실려 온다. */
function sourceOf(req: IncomingMessage): SourceClass {
  const direct = classifySource(req.socket.remoteAddress);
  return viaProxy(req) ? classifySource(header(req, "x-forwarded-for").split(",")[0].trim()) : direct;
}
const isHttps = (req: IncomingMessage) => viaProxy(req) && header(req, "x-forwarded-proto") === "https";

function whoIs(req: IncomingMessage): Who | null {
  const bearer = header(req, "authorization").replace(/^Bearer\s+/i, "");
  if (same(cookie(req, "ot"), settings().token) || same(bearer, settings().token)) return { role: "owner" };
  const credential = cookie(req, "otd");
  const device = credential ? registry.authenticate(credential, sourceOf(req)) : null;
  return device ? { role: "device", device } : null;
}
const setCookie = (req: IncomingMessage, name: string, value: string, maxAge = 31_536_000) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? "; Secure" : ""}`;

// 끊긴 기기의 실시간 연결을 바로 닫으려고 기기별로 모아 둔다.
const streams = new Map<string, Set<ServerResponse>>();
function endStreams(deviceId: string) {
  for (const res of streams.get(deviceId) ?? []) res.destroy();
  streams.delete(deviceId);
}

// 연결 코드를 마구 넣어 보는 것을 막는다: 주소 하나당 1분에 8번.
const claimTries = new Map<string, { count: number; resetAt: number }>();
function allowClaim(key: string, now = Date.now()): boolean {
  for (const [k, v] of claimTries) if (v.resetAt <= now) claimTries.delete(k);
  const entry = claimTries.get(key) ?? { count: 0, resetAt: now + 60_000 };
  entry.count += 1;
  claimTries.set(key, entry);
  return entry.count <= 8;
}

type Ctx = { req: IncomingMessage; res: ServerResponse; params: string[]; url: URL; body: any; who: Who | null };
type Handler = (ctx: Ctx) => unknown | Promise<unknown>;
type Access = "any" | "owner" | "public";
const routes: { method: string; pattern: RegExp; handler: Handler; access: Access }[] = [];
const route = (method: string, path: string, handler: Handler, access: Access = "any") =>
  routes.push({ method, pattern: new RegExp(`^${path.replace(/:\w+/g, "([^/]+)")}$`), handler, access });

// ── 상태·설정 ─────────────────────────────────────────────────────────────
route("GET", "/api/session", ({ req, who }) => ({
  role: who?.role ?? null,
  device: who?.role === "device" ? { id: who.device.id, name: who.device.name } : null,
  mode: DEMO ? "demo" : "live",
}), "public");
route("POST", "/api/session/leave", ({ req, res, who }) => {
  if (who?.role === "device") { registry.revoke(who.device.id); endStreams(who.device.id); }
  res.setHeader("set-cookie", [setCookie(req, "ot", "", 0), setCookie(req, "otd", "", 0)]);
  return { ok: true };
}, "public");
route("GET", "/api/codex-models", () => DEMO ? demoCodexModels : codexModels(WORKDIR));
route("GET", "/api/state", async ({ who }) => {
  const s = settings();
  return {
    mode: DEMO ? "demo" : "live",
    role: who!.role,
    collect: collectStatus(),
    settings: publicSettings(s),
    unreadChats: chat.unreadSessions(),
    // 외부 AI 주소에는 주인 토큰이 들어 있으므로 연결된 기기에는 보여 주지 않는다.
    externalMcp: who!.role === "owner" ? { path: `/mcp/${s.token}`, toolCount: toolsForAudience({ kind: "external" }).length } : null,
    unread: get<{ n: number }>("SELECT COUNT(*) AS n FROM notification WHERE read = 0")!.n,
  };
});
route("PATCH", "/api/settings", ({ body, who }) => publicSettings(updateSettings(settingsPatchFor(who!.role, body))));
route("GET", "/api/collect", () => collectStatus());
route("POST", "/api/collect", () => {
  if (DEMO) throw new HttpError(400, "데모 모드에서는 수집하지 않습니다.");
  if (collectStatus().state === "running") return { started: false, collect: collectStatus() };
  void runIbkCollect({ trigger: "manual" });
  return { started: true, collect: collectStatus() };
});

// ── 로그인 시 자동 실행 ───────────────────────────────────────────────────
route("GET", "/api/autostart", () => autostartStatus(), "owner");
route("PATCH", "/api/autostart", async ({ body }) => {
  if (DEMO) throw new HttpError(400, "데모 모드는 자동 실행으로 등록하지 않습니다.");
  // 지금 돌고 있는 이 서버는 건드리지 않는다. 켜고 끄는 것은 다음 로그인부터 적용된다.
  return body.enabled ? enableAutostart(DATA_DIR, false) : disableAutostart(false);
}, "owner");

// ── 폰 연결 ───────────────────────────────────────────────────────────────
async function endpoints() {
  // 주소를 직접 정했으면 그 주소로 닿는 길만, 아니면 Tailscale 길만 알려 준다.
  const wide = HOST === "0.0.0.0" || HOST === "::";
  const tailnet = tailnetAddresses().filter((ip) => !HOST_PINNED || wide || ip === HOST);
  const lan = HOST_PINNED ? lanAddresses().filter((ip) => wide || ip === HOST) : [];
  return candidateEndpoints({ port: PORT, tailnet, lan, httpsUrl: await tailscaleHttpsUrl(PORT) });
}
function qrRows(text: string): string[] {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => (qr.isDark(r, c) ? "1" : "0")).join(""));
}
async function phoneStatus() {
  const list = await endpoints();
  const pending = registry.pendingOffer();
  return {
    access: HOST_PINNED || settings().phoneAccess,
    hostPinned: HOST_PINNED,
    tailscale: tailnetAddresses().length > 0,
    endpoints: list,
    devices: registry.list(),
    offer: pending && {
      code: formatCode(pending.code), expiresAt: pending.expiresAt,
      // 코드는 주소의 # 뒤에 둔다. 그 부분은 서버 기록이나 다른 사이트로 넘어가지 않는다.
      links: list.map((e) => ({ ...e, link: `${e.url}/#pair=${pending.code}`, qr: qrRows(`${e.url}/#pair=${pending.code}`) })),
    },
  };
}
route("GET", "/api/phone", () => phoneStatus(), "owner");
route("POST", "/api/phone/offer", async ({ body }) => {
  // 코드를 만드는 것이 곧 "폰에서 접속해도 된다"는 뜻이므로 이때 Tailscale 주소를 연다.
  if (!settings().phoneAccess) updateSettings({ phoneAccess: true });
  await syncListeners();
  registry.offer(Date.now(), body.fresh === true);
  return phoneStatus();
}, "owner");
route("DELETE", "/api/phone/offer", () => (registry.cancelOffer(), phoneStatus()), "owner");
route("PATCH", "/api/phone", async ({ body }) => {
  if (typeof body.access === "boolean") {
    updateSettings({ phoneAccess: body.access });
    if (!body.access) registry.cancelOffer();
    await syncListeners();
  }
  return phoneStatus();
}, "owner");
route("PATCH", "/api/devices/:id", ({ params, body }) => {
  if (!registry.rename(params[0], String(body.name ?? ""))) throw new HttpError(404, "없는 기기입니다.");
  return phoneStatus();
}, "owner");
route("DELETE", "/api/devices/:id", ({ params }) => {
  if (!registry.revoke(params[0])) throw new HttpError(404, "없는 기기입니다.");
  endStreams(params[0]);
  return phoneStatus();
}, "owner");
route("POST", "/api/pair/claim", ({ req, res, body }) => {
  const source = sourceOf(req);
  if (!allowClaim(viaProxy(req) ? header(req, "x-forwarded-for") : (req.socket.remoteAddress ?? ""))) throw new HttpError(429, "잠시 뒤에 다시 시도해 주세요.");
  try {
    const { device, credential } = registry.claim({ code: String(body.code ?? ""), name: deviceLabel(header(req, "user-agent")), source });
    res.setHeader("set-cookie", setCookie(req, "otd", credential));
    return { ok: true, device: { id: device.id, name: device.name } };
  } catch (e) {
    if (e instanceof PairingError) throw new HttpError(403, e.message);
    throw e;
  }
}, "public");

// ── 데이터 ────────────────────────────────────────────────────────────────
route("GET", "/api/overview", () => ledger.overview());
route("GET", "/api/insights", () => insightReportFor(jobs.findingsRunning()));
// 사용자가 직접 "AI로 찾기"를 눌렀을 때. 이미 찾는 중이면 그 실행을 돌려준다.
route("POST", "/api/insights/refresh", () => jobs.findFindings("manual"));
route("GET", "/api/categories", () => ledger.categories());
route("GET", "/api/transactions", ({ url }) => {
  const q = url.searchParams;
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (q.get("month")) { where.push("month = ?"); params.push(q.get("month")!); }
  if (q.get("group")) { where.push("category_group = ?"); params.push(q.get("group")!); }
  if (q.get("kind")) { where.push("account_kind = ?"); params.push(q.get("kind")!); }
  if (q.get("account")) { where.push("account_id = ?"); params.push(q.get("account")!); }
  if (q.get("pending") === "1") where.push("category_source = 'pending'");
  if (q.get("q")) { where.push("description LIKE ?"); params.push(`%${q.get("q")}%`); }
  const limit = Math.min(300, Number(q.get("limit") ?? 100));
  return all(
    `SELECT id, occurred_at, amount, description, account, category_id, category, category_group, category_kind, category_source
     FROM v_txn ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY occurred_at DESC LIMIT ?`, ...params, limit,
  );
});
// 카드 상세: 카드별로 그 달에 쓴 돈. 달을 주지 않으면 이번 달.
route("GET", "/api/cards", ({ url }) => {
  const month = url.searchParams.get("month") ?? "";
  return ledger.cardUsage(/^\d{4}-\d{2}$/.test(month) ? month : undefined);
});
route("PATCH", "/api/transactions/:id", ({ params, body }) => {
  ledger.setCategoryByUser(params[0], String(body.categoryId));
  return { ok: true };
});

// 금융사 로고. 처음 한 번만 그 금융사 홈페이지에서 받아 데이터 폴더에 둔다. 데모 모드는 밖으로 나가지 않는다.
const logos = createLogos({ dir: join(DATA_DIR, "logos"), enabled: !DEMO });
route("GET", "/api/logos/:id", async ({ res, params }) => {
  const logo = await logos.get(params[0]);
  if (!logo) throw new HttpError(404, "로고가 없습니다.");
  res.writeHead(200, { "content-type": logo.mime, "cache-control": "private, max-age=604800", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" });
  res.end(logo.data);
  return STREAMING;
});

// ── 거래 파일 가져오기 (은행·카드사에서 내려받은 엑셀·CSV) ───────────────
// 파일 올리기와 미리보기(POST /api/import/preview)는 아래 handle()에서 따로 받는다(JSON이 아니라 파일 그대로 오므로).
// 올린 파일은 데이터 폴더의 tmp에 잠깐 두고, 넣고 나면 지운다.
route("POST", "/api/import/remap", ({ body }) => {
  // 종류나 열을 고친 대로 다시 읽어 보여 준다.
  const file = readImport(body.id);
  return { id: body.id, name: file.name, ...previewImport(file, { kind: body.kind, mapping: body.mapping }) };
});
route("POST", "/api/import/commit", ({ body }) => {
  const result = commitImport(readImport(body.id), {
    institution: body.institution, accountName: body.accountName, kind: body.kind,
    numberTail: body.numberTail, balance: body.balance, mapping: body.mapping,
  });
  dropImport(body.id);
  return result;
});

// ── 직접 적는 자산 (집·보증금, 자동차 등) ────────────────────────────────
route("POST", "/api/assets", ({ body }) => {
  const saved = assets.saveAsset({ id: typeof body.id === "string" ? body.id : undefined, kind: body.kind, name: body.name, value: body.value, tenure: body.tenure, memo: body.memo });
  ledger.snapshotNetworth();
  return saved;
});
route("DELETE", "/api/assets/:id", ({ params }) => {
  if (!assets.deleteAsset(params[0])) throw new HttpError(404, "없는 자산입니다.");
  ledger.snapshotNetworth();
  return { ok: true };
});

// ── 목표·대시보드·알림 ───────────────────────────────────────────────────
route("GET", "/api/goals", () => boards.listGoals());
route("DELETE", "/api/goals/:id", ({ params }) => (run("DELETE FROM goal WHERE id = ?", params[0]), { ok: true }));
route("GET", "/api/dashboards", () => boards.dashboardCards());
// 미니앱: 기본 목록에서 골라 내 보드에 더하고, 화면에서 바꾼 입력값을 적어 둔다.
route("GET", "/api/apps/catalog", () => APP_CATALOG.map((t) => ({ template: t.template, title: t.title, about: t.about ?? null, icon: t.icon ?? null, tone: t.tone ?? null })));
route("POST", "/api/dashboards", ({ body }) => boards.addFromCatalog(String(body?.template ?? "")));
route("PATCH", "/api/dashboards/:id/inputs", ({ params, body }) => boards.setDashboardInputs(params[0], body ?? {}));
route("GET", "/api/dashboards/:id", ({ params }) => boards.dashboardData(params[0]));
route("DELETE", "/api/dashboards/:id", ({ params }) => (run("DELETE FROM dashboard WHERE id = ?", params[0]), { ok: true }));
route("GET", "/api/alerts", () => all("SELECT id, name, op, threshold, message, enabled, last_value, last_state, last_checked_at FROM alert ORDER BY created_at"));
route("PATCH", "/api/alerts/:id", ({ params, body }) => (run("UPDATE alert SET enabled = ? WHERE id = ?", body.enabled ? 1 : 0, params[0]), { ok: true }));
route("DELETE", "/api/alerts/:id", ({ params }) => (run("DELETE FROM alert WHERE id = ?", params[0]), { ok: true }));
route("GET", "/api/notifications", () => all("SELECT * FROM notification ORDER BY created_at DESC LIMIT 100"));
route("POST", "/api/notifications/read", () => (run("UPDATE notification SET read = 1 WHERE read = 0"), { ok: true }));

// ── 채팅 ──────────────────────────────────────────────────────────────────
route("GET", "/api/sessions", () => chat.listSessions());
route("POST", "/api/sessions", ({ body }) => ({ id: chat.createSession(body.engine as EngineName | undefined) }));
route("GET", "/api/sessions/:id", ({ params }) => ({ messages: chat.sessionMessages(params[0]), running: chat.isRunning(params[0]) }));
route("DELETE", "/api/sessions/:id", ({ params }) => (chat.stop(params[0]), webResearch.forget(params[0]), run("DELETE FROM chat_session WHERE id = ?", params[0]), { ok: true }));
route("POST", "/api/sessions/:id/stop", ({ params }) => (chat.stop(params[0]), { ok: true }));
route("POST", "/api/sessions/:id/messages", ({ params, body }) => {
  const text = String(body.text ?? "").trim();
  if (!text) throw new HttpError(400, "메시지가 비어 있습니다.");
  const engine = body.engine === "claude" || body.engine === "codex" ? (body.engine as EngineName) : undefined;
  const clientId = typeof body.clientId === "string" ? body.clientId.slice(0, 64) : undefined;
  const attachments = Array.isArray(body.attachments) ? body.attachments.filter((a: unknown): a is string => typeof a === "string") : undefined;
  return chat.send({ sessionId: params[0], display: text, prompt: text, engine, clientId, attachments });
});
// 질문 카드에 답한다. 답은 검사한 뒤 여느 메시지와 같은 길로 에이전트에게 간다.
route("POST", "/api/sessions/:id/asks/:askId", ({ params, body }) => {
  const engine = body.engine === "claude" || body.engine === "codex" ? (body.engine as EngineName) : undefined;
  try {
    return chat.answerAsk({ sessionId: params[0], askId: params[1], answers: body.answers, engine });
  } catch (e) {
    if (e instanceof AskError) throw new HttpError(e.status, e.message);
    throw e;
  }
});
route("POST", "/api/sessions/:id/queue/:qid/now", ({ params }) => (chat.sendNow(params[0], params[1]), { ok: true }));
// 첨부 파일 보기 (대화 속 사진 등). 올리기는 아래 handle()에서 따로 받는다(JSON이 아니라 파일 그대로 오므로).
route("GET", "/api/uploads/:id", ({ res, params }) => {
  const file = getUpload(params[0]);
  if (!file) throw new HttpError(404, "없는 파일입니다.");
  res.writeHead(200, { "content-type": file.kind === "text" ? "text/plain; charset=utf-8" : file.mime, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-disposition": "inline" });
  res.end(readUpload(file.id));
  return STREAMING;
});
route("DELETE", "/api/sessions/:id/queue/:qid", ({ params }) => (chat.removeQueued(params[0], params[1]), { ok: true }));
route("POST", "/api/sessions/:id/resume", ({ params }) => chat.resume(params[0]));

// ── 에이전트 활동: 실행 기록, 백그라운드 작업, 루틴 ───────────────────────
route("GET", "/api/runs", () => recentRuns(40));
route("POST", "/api/jobs/classify", () => jobs.classifyPending("manual"));
route("GET", "/api/routines", () => jobs.listRoutines());
route("PATCH", "/api/routines/:id", ({ params, body }) => (jobs.setRoutineEnabled(params[0], !!body.enabled), { ok: true }));
route("DELETE", "/api/routines/:id", ({ params }) => (jobs.deleteRoutine(params[0]), { ok: true }));
route("POST", "/api/routines/:id/run", ({ params }) => {
  const routine = jobs.listRoutines().find((r) => r.id === params[0]);
  if (!routine) throw new HttpError(404, "없는 루틴입니다.");
  return jobs.runRoutine(routine, "manual");
});
route("GET", "/api/sessions/:id/events", ({ req, res, params, who }) => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
  const unsubscribe = chat.subscribe(params[0], (e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
  const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
  const deviceId = who?.role === "device" ? who.device.id : null;
  if (deviceId) streams.set(deviceId, (streams.get(deviceId) ?? new Set()).add(res));
  req.on("close", () => {
    clearInterval(ping);
    unsubscribe();
    if (deviceId) streams.get(deviceId)?.delete(res);
  });
  return STREAMING;
});
const STREAMING = Symbol("streaming");

// ── 정적 파일 ─────────────────────────────────────────────────────────────
// 앱 화면 파일에는 개인 데이터가 없으므로 로그인 없이 내준다. 연결 전의 폰도 연결 화면을 띄워야 한다.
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
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  });
  res.end(readFileSync(file));
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const path = url.pathname;
  try {
    // MCP: /mcp/<앱 내부 키>/s/<대화 id> (채팅, 전체 도구 + 켜져 있으면 웹 조사), /mcp/<앱 내부 키>/r/<실행 id> (백그라운드 작업, 정해 준 도구만),
    //      /mcp/<접속 토큰> (외부 AI). 누구에게 어떤 도구를 보여 줄지는 mcp.ts의 toolsForAudience가 정한다.
    const mcp = path.match(/^\/mcp\/([\w-]+)(?:\/(s|r)\/([\w-]+))?$/);
    if (mcp) {
      const [, key, kind, id] = mcp;
      const internal = !!id && same(key, INTERNAL_KEY);
      if (!internal && !(same(key, settings().token) && !id)) throw new HttpError(401, "MCP 접속 키가 올바르지 않습니다.");
      const body = req.method === "POST" ? await readJson(req) : undefined;
      if (internal && kind === "r") {
        // 끝난 작업의 주소는 더 쓸 수 없다.
        const allow = jobs.runScope(id);
        if (!allow) throw new HttpError(401, "끝난 작업의 MCP 주소입니다.");
        await handleMcp(req, res, body, { sessionId: null, engine: "job", emit: () => {} }, { kind: "job", allow });
        return;
      }
      const sid = internal ? id : null;
      const engine = internal ? (get<{ engine: string }>("SELECT engine FROM chat_session WHERE id = ?", id)?.engine ?? "agent") : "external";
      await handleMcp(req, res, body, { sessionId: sid, engine, emit: (e) => chat.emitUi(sid, e) }, internal ? { kind: "chat", sessionId: id } : { kind: "external" });
      return;
    }

    // 주소의 ?token= 으로 처음 들어오면 쿠키로 바꿔 준다.
    const token = url.searchParams.get("token");
    if (token && same(token, settings().token)) {
      url.searchParams.delete("token");
      res.writeHead(302, { "set-cookie": setCookie(req, "ot", token), location: url.pathname + url.search });
      res.end();
      return;
    }

    if (path.startsWith("/api/")) {
      // 쿠키 인증이므로 다른 사이트에서 보낸 변경 요청은 받지 않는다.
      const origin = req.headers.origin;
      if (req.method !== "GET" && origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, "허용되지 않은 출처입니다.");
      const who = whoIs(req);
      if (path === "/api/uploads" && req.method === "POST") {
        if (!who) throw new HttpError(401, "연결되지 않은 기기입니다.");
        const limit = Math.max(...Object.values(MAX_BYTES));
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) {
          size += (c as Buffer).length;
          if (size > limit) throw new HttpError(413, "파일이 너무 큽니다. 사진은 5MB, PDF는 10MB까지 올릴 수 있어요.");
          chunks.push(c as Buffer);
        }
        let name = "파일";
        try { name = decodeURIComponent(header(req, "x-file-name")) || name; } catch { /* 이름을 읽지 못하면 기본 이름을 쓴다 */ }
        json(res, saveUpload(name, Buffer.concat(chunks)));
        return;
      }
      if (path === "/api/import/preview" && req.method === "POST") {
        if (!who) throw new HttpError(401, "연결되지 않은 기기입니다.");
        const data = await readBytes(req, MAX_FILE_BYTES, "파일이 너무 큽니다. 10MB까지 가져올 수 있어요. 기간을 나눠서 내려받아 주세요.");
        let name = "파일";
        try { name = decodeURIComponent(header(req, "x-file-name")) || name; } catch { /* 이름을 읽지 못하면 기본 이름을 쓴다 */ }
        const id = stashImport(name, data);
        try {
          const file = readImport(id);
          json(res, { id, name: file.name, ...previewImport(file) });
        } catch (e) {
          // 읽지 못한 파일은 남겨 두지 않는다.
          dropImport(id);
          throw e;
        }
        return;
      }
      for (const r of routes) {
        const m = r.method === req.method ? path.match(r.pattern) : null;
        if (!m) continue;
        if (r.access !== "public" && !who) throw new HttpError(401, "연결되지 않은 기기입니다.");
        if (r.access === "owner" && who?.role !== "owner") throw new HttpError(403, "기기 연결은 open-toss를 켠 컴퓨터에서만 관리할 수 있습니다.");
        const body = req.method === "GET" || req.method === "DELETE" ? {} : await readJson(req);
        const out = await r.handler({ req, res, params: m.slice(1).map(decodeURIComponent), url, body, who });
        if (out !== STREAMING) json(res, out ?? { ok: true });
        return;
      }
      throw new HttpError(who ? 404 : 401, who ? "없는 경로입니다." : "연결되지 않은 기기입니다.");
    }
    serveStatic(path, res);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 400;
    if (!res.headersSent) json(res, { error: (e as Error).message }, status);
    else res.end();
  }
}

// ── 수신 주소 ─────────────────────────────────────────────────────────────
// 기본은 이 컴퓨터 안(127.0.0.1)에서만 받는다. 폰 연결을 켜면 Tailscale 주소에서도 받는다.
// 같은 공유기의 다른 기기나 인터넷에서는 닿지 않는다. Tailscale 구간은 암호화되어 있다.
function newServer(): Server {
  const server = createServer(handle);
  // 인터넷에서 직접 들어온 연결은 요청을 읽기 전에 끊는다.
  server.on("connection", (socket) => {
    if (!ALLOW_PUBLIC && classifySource(socket.remoteAddress) === "public") socket.destroy();
  });
  return server;
}
const extra = new Map<string, Server>();
const listenOn = (server: Server, address: string) => new Promise<boolean>((done) => {
  server.once("error", () => done(false));
  server.listen(PORT, address, () => done(true));
});
/** 폰 연결 설정과 지금 있는 Tailscale 주소에 맞춰 수신 주소를 열고 닫는다. */
async function syncListeners() {
  const want = !HOST_PINNED && settings().phoneAccess ? tailnetAddresses() : [];
  for (const [address, server] of extra) {
    if (want.includes(address)) continue;
    extra.delete(address);
    server.close();
    server.closeAllConnections();
  }
  for (const address of want) {
    if (extra.has(address)) continue;
    const server = newServer();
    if (await listenOn(server, address)) extra.set(address, server);
  }
}

// 알림 조건은 수집 직후 외에도 주기적으로 평가한다 (날짜가 바뀌어 조건이 달라질 수 있으므로).
setInterval(() => { try { boards.evaluateAlerts(); } catch { /* 다음 주기에 다시 */ } }, 10 * 60_000).unref();
// 수집과 자동 분류가 끝난 뒤의 내역으로 새 발견이 생겼는지 본다. 데모의 가짜 원장으로는 알리지 않는다.
if (!DEMO) setInterval(() => { try { announceInsights(); } catch { /* 다음 주기에 다시 */ } }, 10 * 60_000).unref();
// Tailscale이 나중에 켜지거나 주소가 바뀌어도 따라간다.
setInterval(() => void syncListeners(), 30_000).unref();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { try { registry.flush(); } catch { /* 종료 중 */ } process.exit(0); });
if (DEMO) seedDemoLedger();
else if (process.env.OPEN_TOSS_COLLECT !== "off") startIbkSchedule();
// 화면이 처음 상태를 물을 때 "인증서 없음"으로 보이지 않도록 미리 한 번 확인해 둔다.
void refreshCredentialStatus();

// 지난번에 끊긴 답과 기다리던 메시지를 정리하고, 사용자 없이 도는 작업을 연결한다.
chat.recover();
onCollected(({ inserted, finishedAt }) => {
  // 같은 수집으로 두 번 돌지 않게 수집 시각을 표시로 쓴다.
  if (inserted > 0 && settings().autoClassify) jobs.classifyPending("event", `collect:${finishedAt}`);
  // 분류 작업 뒤에 줄을 서므로, 분류가 끝난 내역으로 발견을 찾는다.
  autoFindings();
});
/**
 * AI 발견을 알아서 찾을 때: 거래가 있는데 아직 찾은 적이 없거나, 일주일이 지났고 그동안 내역이 늘었을 때. 하루에 한 번까지만 시도한다.
 * 거래를 AI에 자동으로 보내는 일이므로 자동 분류와 같은 설정을 따른다. 데모의 가짜 원장으로는 알아서 돌지 않는다.
 */
function autoFindings() {
  try { if (!DEMO && settings().autoClassify && findingsDue()) jobs.findFindings("event", `findings:${ledger.today()}`); } catch { /* 다음 주기에 다시 */ }
}
jobs.onFindingsDone((result) => { if (result.status === "completed") { try { announceInsights(); } catch { /* 알림은 다음 주기에 */ } } });
setInterval(autoFindings, 10 * 60_000).unref();
setTimeout(autoFindings, 5_000).unref();
jobs.onRoutineDone(({ title, text, result }) => {
  // 루틴 결과는 알림으로 먼저 보이고, 전체 내용은 새 대화로 남아 그 자리에서 이어 물을 수 있다.
  boards.notify(title, result.status === "completed" ? text.slice(0, 280) : "이번 실행은 끝내지 못했습니다. 설정의 에이전트 활동에서 이유를 볼 수 있어요.");
  if (result.status === "completed") chat.postResult({ title: `루틴 · ${title}`, text, engine: result.engine, engineSessionId: result.engineSessionId });
});
jobs.startScheduler();
setInterval(() => { try { pruneUploads(); } catch { /* 다음에 다시 */ } }, 6 * 60 * 60_000).unref();
setInterval(() => { try { pruneImports(); } catch { /* 다음에 다시 */ } }, 5 * 60_000).unref();

const main = newServer();
main.once("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE") throw error;
  // 이미 다른 open-toss가 이 포트를 쓰고 있다. 자동 실행이 되풀이해 켜지 않도록 정상 종료한다.
  console.error(`포트 ${PORT}을(를) 이미 쓰고 있습니다. 실행 중인 open-toss가 있는지 확인해 주세요.`);
  process.exit(0);
});
main.listen(PORT, HOST, async () => {
  await syncListeners();
  const shown = HOST === "0.0.0.0" ? "<이 컴퓨터의 IP>" : HOST;
  const phone = (await endpoints())[0]?.url;
  console.log(`\n  open-toss  ·  ${DEMO ? "데모 모드 (가짜 데이터, 수집 없음)" : "기업은행·현대카드 자동 수집"}`);
  console.log(`  앱 열기      http://${shown === "127.0.0.1" ? "localhost" : shown}:${PORT}/?token=${settings().token}`);
  console.log(`  폰에서 쓰기  ${HOST_PINNED || settings().phoneAccess ? (phone ?? "Tailscale을 켜면 주소가 나옵니다") : "앱의 설정 → 폰에서 쓰기 에서 연결 코드를 만드세요"}`);
  console.log(`  외부 AI MCP  http://${shown}:${PORT}/mcp/${settings().token}`);
  console.log(`  데이터 폴더  ${DATA_DIR}\n`);
});
