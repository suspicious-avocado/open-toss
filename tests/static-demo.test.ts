// 정적 데모(설치 없이 보는 화면): 가짜 데이터를 만드는 스크립트, 브라우저 안의 가짜 서버, 준비된 답변, 빌드 결과.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findInsights, type InsightReport } from "../src/core/insights.ts";
import { APP_CATALOG } from "../src/core/app-catalog.ts";
import { envOf, evaluateBlock } from "../src/core/apps.ts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { planBorrowing, type Candidate } from "../src/core/borrow.ts";
import { LOAN_RULES } from "../src/core/loan-rules.ts";
import { loanPayment, simulateGoal, simulateHomePurchase, simulateRunway } from "../src/core/simulate.ts";
import {
  createDemoBackend, DEMO_UNAVAILABLE, monthlyTotals, nextRoutineRun, pickScript, spendByCategory,
  type DemoEvent, type DemoFixtures, type DemoMessage, type DemoPart, type DemoScript,
} from "../web/src/static-demo/backend.ts";
import { won, wonShort } from "../web/src/static-demo/format.ts";
import { APARTMENT_QUESTION } from "../web/src/static-demo/labels.ts";
import { SUGGESTIONS } from "../web/src/suggestions.ts";

const ROOT = resolve(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "open-toss-static-demo-test-"));
const node = (args: string[], env: Record<string, string | undefined> = {}) =>
  execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", ...args], { cwd: ROOT, stdio: "pipe", env: { ...process.env, ...env } });
function generate(name: string, env: Record<string, string | undefined> = {}): string {
  const out = join(work, name);
  node([join(ROOT, "scripts/make-static-demo.ts"), "--out", out], env);
  return readFileSync(out, "utf8");
}
const raw = generate("fixtures.json");
const fixtures = JSON.parse(raw) as DemoFixtures;
const o = fixtures.overview;
const { profile } = fixtures.demo;
/** 원장의 대출: 잔액, 금리, 월 상환액. */
const loans = o.loans as { name: string; balance: number; rate: number | null; monthly_payment: number | null }[];
/** 지금 갚고 있는 대출의 월 상환액. */
const loanPay = loans.reduce((sum, l) => sum + (l.monthly_payment ?? 0), 0);

/** 기다림 없이 도는 가짜 서버. */
const instant = (options: { streamed?: boolean } = {}) => createDemoBackend(fixtures, { sleep: async () => {}, streamed: () => options.streamed ?? true });
const rejects = async (promise: Promise<unknown>) => promise.then(() => assert.fail("거절해야 하는 요청이 통과했습니다."), (e: Error & { status?: number }) => e);
/** 새 대화에서 한 마디를 보내고 답이 끝날 때까지의 이벤트와 저장된 대화를 돌려준다. */
async function ask(backend: ReturnType<typeof instant>, text: string) {
  const { id } = (await backend.request("POST", "/sessions", {})) as { id: string };
  const events: DemoEvent[] = [];
  const done = new Promise<void>((finish) => backend.subscribe(id, (e) => { events.push(e); if (e.type === "done") finish(); }));
  assert.deepEqual(await backend.request("POST", `/sessions/${id}/messages`, { text }), { status: "started" });
  await done;
  const { messages } = (await backend.request("GET", `/sessions/${id}`)) as { messages: DemoMessage[] };
  return { id, events, messages };
}
const textOf = (parts: DemoPart[]) => parts.map((p) => (p.type === "text" ? p.text : "")).join("");
const scriptFor = (id: string): DemoScript => fixtures.demo.scripts.find((s) => s.id === id) ?? assert.fail(`준비된 답변 ${id}가 없습니다.`);

// ── 가짜 데이터 ───────────────────────────────────────────────────────────
test("가짜 데이터에는 화면이 처음 그리는 데 필요한 것이 모두 들어 있다", () => {
  assert.deepEqual(fixtures.session, { role: "owner", device: null, mode: "demo" });
  assert.equal(fixtures.state.mode, "demo");
  assert.equal(fixtures.today, "2026-12-06");
  assert.equal(o.month, "2026-12");
  assert.ok(o.accounts.length >= 6 && o.holdings.length >= 3);
  // "돈이 필요할 때"를 보여 줄 대출 하나와 직접 적은 자산(보험 해지환급금) 하나가 들어 있다.
  assert.deepEqual(loans.map((l) => [l.name, l.balance > 0, (l.monthly_payment ?? 0) > 0]), [["직장인 신용대출", true, true]]);
  assert.deepEqual(o.assets.map((a) => [a.kind, a.name]), [["other", "보험 해지환급금"]]);
  assert.ok(profile.creditScore > 0 && profile.annualIncome > 0 && profile.employmentType && profile.housingStatus);
  assert.equal(fixtures.transactions.length, o.txnCount);
  assert.ok(fixtures.categories.some((c) => c.id === "food.delivery"));
  assert.deepEqual(Object.keys(fixtures.cards), o.monthly.map((m) => m.month));
  assert.deepEqual(fixtures.cards[o.month], o.cardUsage);
  assert.ok(fixtures.dashboards.length >= 2);
  for (const d of fixtures.dashboards) assert.equal(fixtures.boards[d.id].widgets.length, d.widgetCount);
  for (const board of Object.values(fixtures.boards)) for (const w of board.widgets) assert.ok(!w.error && (w.rows as unknown[]).length > 0, `${board.title}의 위젯이 비어 있습니다.`);
  assert.equal(fixtures.alerts.length, 2);
  assert.equal(fixtures.notifications.filter((n) => !n.read).length, 1);
  assert.equal(fixtures.state.unread, 1);
  assert.equal(fixtures.routines.length, 1);
  assert.ok(fixtures.runs.length >= 1);
  assert.deepEqual(fixtures.goals, []);
  assert.deepEqual(fixtures.sessions, []);
  // 웹에서 찾아보기는 켜져 있고 잠겨 있지 않다 (만드는 컴퓨터의 환경 변수와 상관없이).
  assert.deepEqual([fixtures.state.settings.webResearch, fixtures.state.settings.webResearchLocked], [true, false]);
  assert.equal(JSON.parse(generate("web-off.json", { OPEN_TOSS_WEB: "off" })).state.settings.webResearchLocked, false);
});

test("가짜 데이터의 수집 시각은 고정돼 있고, 두 번 만들어도 같은 내용이 나온다", () => {
  assert.equal(o.lastSync?.finished_at, "2026-12-06T00:00:00.000Z");
  assert.equal(generate("again.json"), raw);
});

test("가짜 데이터에는 토큰, 이 컴퓨터의 경로, 긴 숫자열이 없다", () => {
  const strings: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") strings.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) { strings.push(key); walk(child); }
  };
  walk(fixtures);
  assert.ok(strings.length > 1000);
  // 절대 경로의 머리 부분. 이 파일에 그 글자가 그대로 남지 않게 조각으로 적는다.
  const absolute = new RegExp(`(^|[\\s"'=(])(/(${["Users", "home", "private", "tmp", "var", "opt", "etc"].join("|")})/|[A-Za-z]:\\\\)`);
  for (const s of strings) {
    assert.doesNotMatch(s, /\d{7,}/, `긴 숫자열: ${s}`);
    assert.doesNotMatch(s, /[A-Za-z0-9_-]{24,}/, `토큰처럼 보이는 글: ${s}`);
    assert.doesNotMatch(s, absolute, `경로: ${s}`);
    assert.doesNotMatch(s, /https?:\/\/|\/mcp\/|token|password|secret/i, `주소나 비밀값: ${s}`);
  }
  assert.equal(fixtures.state.externalMcp, null);
  assert.deepEqual(fixtures.phone, { access: false, hostPinned: false, tailscale: false, endpoints: [], devices: [], offer: null });
  assert.deepEqual(fixtures.state.collect, { state: "idle", configured: false, startedAt: null, finishedAt: null, summary: null, error: null, nextAt: null });
  // 계좌·카드 번호는 끝 네 자리만.
  for (const a of o.accounts) assert.match(a.number_tail ?? "", /^\d{4}$/);
});

test("가짜 데이터의 요약 값은 거래 목록에서 다시 계산한 값과 같다", () => {
  const byName = (list: { name: string; amount: number }[]) => Object.fromEntries(list.map((c) => [c.name, c.amount]));
  assert.deepEqual(byName(spendByCategory(fixtures.transactions, o.month)), byName(o.byCategory));
  assert.deepEqual(monthlyTotals(fixtures.transactions), o.monthly);
  assert.equal(fixtures.transactions.filter((t) => t.category_source === "pending").length, o.pendingCount);
  assert.deepEqual(Object.keys(fixtures.demo.classify).sort(), fixtures.transactions.filter((t) => t.category_source === "pending").map((t) => t.id).sort());
  for (const [month, usage] of Object.entries(fixtures.cards)) {
    const spent = fixtures.transactions.filter((t) => t.account_kind === "card" && t.occurred_at.startsWith(month)).reduce((sum, t) => sum - t.amount, 0);
    assert.equal(usage.total, spent, `${month} 카드값`);
  }
  // 순자산 = 현금 + 투자 + 직접 적은 자산 - 대출. 각 값은 계좌·보유종목·자산·대출 목록에서 다시 더한 것과 같다.
  const balance = (...kinds: string[]) => o.accounts.filter((a) => kinds.includes(a.kind)).reduce((sum, a) => sum + a.balance, 0);
  const held = (o.holdings as { value: number }[]).reduce((sum, h) => sum + h.value, 0);
  assert.deepEqual([o.cash, o.investments, o.property, o.liabilities],
    [balance("bank", "savings"), held + balance("securities"), o.assets.reduce((sum, a) => sum + a.value, 0), loans.reduce((sum, l) => sum + l.balance, 0)]);
  assert.ok(o.property > 0 && o.liabilities > 0);
  assert.equal(o.networth, o.cash + o.investments + o.property - o.liabilities);
  const sorted = [...fixtures.transactions].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  assert.deepEqual(fixtures.transactions.map((t) => t.occurred_at), sorted.map((t) => t.occurred_at));
});

// ── 가짜 서버: 미니앱 ─────────────────────────────────────────────────────
test("가짜 서버의 미니앱: 기본 목록에서 더하면 미리 계산해 둔 화면이 보드에 생기고, 입력값은 이 화면 안에서만 기억한다", async () => {
  const b = instant();
  const catalog = (await b.request("GET", "/apps/catalog")) as { template: string; title: string; about: string }[];
  assert.deepEqual(catalog.map((t) => t.template), APP_CATALOG.map((t) => t.template));
  // 기본 미니앱마다 실제 서버가 계산한 화면이 준비돼 있고, 조회에 실패한 조각이 없다.
  assert.deepEqual(Object.keys(fixtures.apps ?? {}), APP_CATALOG.map((t) => t.template));
  for (const t of APP_CATALOG) assert.ok(fixtures.apps![t.template].widgets.length === t.blocks.length && fixtures.apps![t.template].widgets.every((w) => !w.error), t.template);

  const made = (await b.request("POST", "/dashboards", { template: "budget" })) as { id: string };
  const list = (await b.request("GET", "/dashboards")) as DemoFixtures["dashboards"];
  assert.equal(list.length, fixtures.dashboards.length + 1);
  assert.deepEqual([list.at(-1)!.id, list.at(-1)!.template, list.at(-1)!.interactive], [made.id, "budget", true]);
  const board = (await b.request("GET", `/dashboards/${made.id}`)) as NonNullable<DemoFixtures["apps"]>[string];
  assert.deepEqual({ ...board, id: "" }, { ...fixtures.apps!.budget, id: "" });

  // 계산 조각은 화면이 서버와 같은 규칙으로 계산한다: 남은 예산 = 예산 − 이번 달 쓴 돈.
  const left = board.widgets.find((w) => w.title === "남은 예산") as never;
  const envWith = (now: typeof board) => envOf({ inputs: [] }, { ...now.values, ...Object.fromEntries(now.inputs!.map((i) => [i.key, i.value])) }, {});
  const budget = board.inputs!.find((i) => i.key === "budget")!;
  assert.ok(budget.value !== null && budget.value === budget.default && !budget.set);
  assert.deepEqual(evaluateBlock(left, envWith(board)), { value: budget.value! - board.values!.spent! });

  // 입력을 바꾸면 그 값으로 계산되고, null을 보내면 기본값으로 돌아간다.
  const changed = (await b.request("PATCH", `/dashboards/${made.id}/inputs`, { budget: 1_000_000 })) as typeof board;
  assert.deepEqual([changed.inputs![0].value, changed.inputs![0].set], [1_000_000, true]);
  assert.deepEqual(evaluateBlock(left, envWith(changed)), { value: 1_000_000 - board.values!.spent! });
  assert.deepEqual(await b.request("GET", `/dashboards/${made.id}`), changed);
  const reset = (await b.request("PATCH", `/dashboards/${made.id}/inputs`, { budget: null })) as typeof board;
  assert.deepEqual([reset.inputs![0].value, reset.inputs![0].set], [budget.default, false]);
  assert.equal((await rejects(b.request("PATCH", `/dashboards/${made.id}/inputs`, { nope: 1 }))).message, '"nope"라는 입력은 이 미니앱에 없습니다.');
  assert.equal((await rejects(b.request("POST", "/dashboards", { template: "none" }))).message, "그런 기본 미니앱은 없습니다.");
  // 새로 연 화면에는 남지 않는다.
  assert.equal(((await instant().request("GET", "/dashboards")) as unknown[]).length, fixtures.dashboards.length);
});

// ── 가짜 서버: 발견 ───────────────────────────────────────────────────────
test("가짜 서버의 발견은 서버와 같은 계산을 가짜 거래로 돌린 것이고, 분류를 바꾸면 따라 바뀐다", async () => {
  const b = instant();
  const o = fixtures.overview;
  const first = (await b.request("GET", "/insights")) as InsightReport;
  assert.deepEqual(first, findInsights({ txns: fixtures.transactions, cash: o.cash, investments: o.investments, property: o.property, liabilities: o.liabilities }));
  // 데모를 처음 연 사람이 볼 것이 넉넉히 있다: 발견이 다섯 가지 이상이고 저마다 계산 방법이 있다.
  assert.equal(first.txnCount, fixtures.transactions.length);
  assert.ok(first.insights.length >= 5 && first.insights.every((i) => i.title && i.how && i.ask), first.insights.map((i) => i.id).join(","));
  // 매달 나가는 결제 하나를 이체로 바꾸면 그 발견의 건수가 줄어든다.
  const recurring = first.insights.find((i) => i.id === "recurring")!;
  const name = recurring.evidence[0].description;
  for (const t of fixtures.transactions.filter((x) => x.description === name)) await b.request("PATCH", `/transactions/${t.id}`, { categoryId: "transfer.self" });
  const second = (await b.request("GET", "/insights")) as InsightReport;
  assert.equal(second.insights.find((i) => i.id === "recurring")?.evidenceCount ?? 0, recurring.evidenceCount - 1);
});

// ── 가짜 서버: 조회 ───────────────────────────────────────────────────────
test("가짜 서버는 조회 경로마다 가짜 데이터를 그대로 돌려준다", async () => {
  const b = instant();
  const get = (path: string) => b.request("GET", path);
  assert.deepEqual(await get("/session"), fixtures.session);
  assert.deepEqual(await get("/state"), fixtures.state);
  const catalog = await get("/codex-models") as { defaultModel: string; models: { id: string }[] };
  assert.ok(catalog.models.some((m) => m.id === catalog.defaultModel));
  assert.deepEqual(await get("/collect"), fixtures.state.collect);
  assert.deepEqual(await get("/autostart"), fixtures.autostart);
  assert.deepEqual(await get("/phone"), fixtures.phone);
  assert.deepEqual(await get("/overview"), o);
  assert.deepEqual(await get("/categories"), fixtures.categories);
  assert.deepEqual(await get("/goals"), fixtures.goals);
  assert.deepEqual(await get("/dashboards"), fixtures.dashboards);
  for (const d of fixtures.dashboards) assert.deepEqual(await get(`/dashboards/${d.id}`), fixtures.boards[d.id]);
  assert.deepEqual(await get("/alerts"), fixtures.alerts);
  assert.deepEqual(await get("/notifications"), fixtures.notifications);
  assert.deepEqual(await get("/runs"), fixtures.runs);
  assert.deepEqual(await get("/sessions"), fixtures.sessions);
  for (const [month, usage] of Object.entries(fixtures.cards)) assert.deepEqual(await get(`/cards?month=${month}`), usage);
  assert.deepEqual(await get("/cards"), o.cardUsage);
  assert.deepEqual(await get("/cards?month=2027-03"), { ...o.cardUsage, month: "2027-03", total: 0, cards: o.cardUsage.cards.map((c) => ({ ...c, amount: 0, count: 0 })) });
  assert.equal((await rejects(get("/nothing"))).status, 404);
  assert.equal((await rejects(get("/dashboards/dash_none"))).message, "대시보드를 찾을 수 없습니다.");
  assert.equal((await rejects(get("/sessions/chat_none"))).status, 404);
});

test("가짜 서버의 루틴은 예정 시각이 지났으면 지금 기준 다음 시각으로 보여 준다", async () => {
  const [routine] = (await instant().request("GET", "/routines")) as DemoFixtures["routines"];
  assert.deepEqual({ ...routine, next_run_at: "" }, { ...fixtures.routines[0], next_run_at: "" });
  assert.ok(new Date(routine.next_run_at) > new Date());
  const monday = nextRoutineRun({ cadence: "weekly", hour: 9, weekday: 1, month_day: null }, new Date(2026, 11, 6, 10));
  assert.deepEqual([monday.getDate(), monday.getDay(), monday.getHours()], [7, 1, 9]);
  assert.equal(nextRoutineRun({ cadence: "monthly", hour: 8, weekday: null, month_day: 31 }, new Date(2027, 1, 10)).getDate(), 28);
});

test("가짜 서버의 거래 조회는 실제 서버처럼 조건으로 거르고 개수를 자른다", async () => {
  const b = instant();
  const list = async (query: string) => (await b.request("GET", `/transactions?${query}`)) as DemoFixtures["transactions"];
  assert.deepEqual(await b.request("GET", "/transactions"), fixtures.transactions.slice(0, 100));
  assert.equal((await list("limit=120")).length, 120);
  assert.equal((await list("limit=9999")).length, 300);
  const pending = await list("limit=120&pending=1");
  assert.equal(pending.length, o.pendingCount);
  const food = await list("limit=300&group=" + encodeURIComponent("식비"));
  assert.ok(food.length > 50 && food.every((t) => t.category_group === "식비"));
  const found = await list("limit=300&q=" + encodeURIComponent("스타벅스"));
  assert.ok(found.length > 5 && found.every((t) => t.description.includes("스타벅스")));
  const card = o.cardUsage.cards[0];
  const onCard = await list(`kind=card&month=${o.month}&limit=300&account=${card.id}`);
  assert.equal(onCard.length, card.count);
  assert.equal(onCard.reduce((sum, t) => sum - t.amount, 0), card.amount);
  assert.equal((await list(`kind=card&month=${o.month}&limit=300`)).length, o.cardUsage.cards.reduce((sum, c) => sum + c.count, 0));
});

// ── 가짜 서버: 변경 ───────────────────────────────────────────────────────
test("가짜 서버에서 거래의 분류를 바꾸면 거래와 요약에 반영된다", async () => {
  const b = instant();
  const target = fixtures.transactions.find((t) => t.category_source === "pending" && t.occurred_at.startsWith(o.month))!;
  assert.deepEqual(await b.request("PATCH", `/transactions/${target.id}`, { categoryId: "culture.hobby" }), { ok: true });
  const after = (await b.request("GET", "/overview")) as typeof o;
  const [changed] = ((await b.request("GET", "/transactions?limit=300")) as DemoFixtures["transactions"]).filter((t) => t.id === target.id);
  assert.deepEqual([changed.category_id, changed.category, changed.category_group, changed.category_kind, changed.category_source], ["culture.hobby", "취미·문화", "문화·여가", "expense", "user"]);
  assert.equal(after.pendingCount, o.pendingCount - 1);
  assert.equal(after.byCategory.find((c) => c.name === "문화·여가")?.amount, -target.amount);
  assert.equal(after.byCategory.find((c) => c.name === "분류 대기")!.amount, o.byCategory.find((c) => c.name === "분류 대기")!.amount + target.amount);
  assert.equal(after.byCategory.reduce((sum, c) => sum + c.amount, 0), o.byCategory.reduce((sum, c) => sum + c.amount, 0));
  assert.match((await rejects(b.request("PATCH", `/transactions/${target.id}`, { categoryId: "nope" }))).message, /분류를 찾을 수 없습니다/);
  // 받은 가짜 데이터 원본은 그대로다.
  assert.equal(fixtures.transactions.find((t) => t.id === target.id)!.category_source, "pending");
});

test("가짜 서버에서 자동 분류를 누르면 남겨 둔 거래가 정해 둔 분류로 바뀐다", async () => {
  const b = instant();
  assert.equal(((await b.request("POST", "/jobs/classify")) as { folded: boolean }).folded, false);
  await new Promise((done) => setTimeout(done, 5));
  const after = (await b.request("GET", "/overview")) as typeof o;
  assert.equal(after.pendingCount, 0);
  assert.ok(!after.byCategory.some((c) => c.name === "분류 대기"));
  const all = (await b.request("GET", "/transactions?limit=300")) as DemoFixtures["transactions"];
  for (const [id, categoryId] of Object.entries(fixtures.demo.classify)) {
    const t = all.find((x) => x.id === id)!;
    assert.deepEqual([t.category_id, t.category_source], [categoryId, "agent"]);
  }
  const [run] = (await b.request("GET", "/runs")) as DemoFixtures["runs"];
  assert.deepEqual([run.job, run.status, run.summary], ["classify", "completed", `${o.pendingCount}건 분류, 0건 보류`]);
  await b.request("POST", "/jobs/classify");
  assert.deepEqual(((await b.request("GET", "/runs")) as DemoFixtures["runs"])[0].summary, "분류할 새 거래가 없습니다.");
});

test("가짜 서버에서 알림을 읽고, 설정을 바꾸고, 알림 조건과 루틴과 대시보드를 끄고 지울 수 있다", async () => {
  const b = instant();
  await b.request("POST", "/notifications/read");
  assert.equal(((await b.request("GET", "/state")) as DemoFixtures["state"]).unread, 0);
  assert.ok(((await b.request("GET", "/notifications")) as DemoFixtures["notifications"]).every((n) => n.read === 1));

  const saved = await b.request("PATCH", "/settings", { engine: "codex", codexModel: " gpt ", autoClassify: false, engineFailover: "yes", token: "x" });
  assert.deepEqual(saved, { ...fixtures.state.settings, engine: "codex", codexModel: "gpt", autoClassify: false });
  assert.deepEqual(((await b.request("GET", "/state")) as DemoFixtures["state"]).settings, saved);
  // 웹에서 찾아보기도 다른 스위치처럼 껐다 켤 수 있다. 참·거짓이 아닌 값과 잠금 여부는 받지 않는다.
  const webOff = await b.request("PATCH", "/settings", { webResearch: false, webResearchLocked: true });
  assert.deepEqual(webOff, { ...(saved as object), webResearch: false, webResearchLocked: false });
  assert.equal(((await b.request("GET", "/state")) as DemoFixtures["state"]).settings.webResearch, false);
  assert.equal(((await b.request("PATCH", "/settings", { webResearch: "true" })) as DemoFixtures["state"]["settings"]).webResearch, false);
  assert.equal(((await b.request("PATCH", "/settings", { webResearch: true })) as DemoFixtures["state"]["settings"]).webResearch, true);
  assert.equal(fixtures.state.settings.webResearch, true);

  const [alert] = fixtures.alerts, [routine] = fixtures.routines, [board] = fixtures.dashboards;
  await b.request("PATCH", `/alerts/${alert.id}`, { enabled: false });
  assert.equal(((await b.request("GET", "/alerts")) as DemoFixtures["alerts"])[0].enabled, 0);
  await b.request("DELETE", `/alerts/${alert.id}`);
  assert.equal(((await b.request("GET", "/alerts")) as unknown[]).length, fixtures.alerts.length - 1);
  await b.request("PATCH", `/routines/${routine.id}`, { enabled: false });
  assert.equal(((await b.request("GET", "/routines")) as DemoFixtures["routines"])[0].enabled, 0);
  await b.request("DELETE", `/routines/${routine.id}`);
  assert.deepEqual(await b.request("GET", "/routines"), []);
  await b.request("DELETE", `/dashboards/${board.id}`);
  assert.equal(((await b.request("GET", "/dashboards")) as unknown[]).length, fixtures.dashboards.length - 1);
  assert.equal((await rejects(b.request("GET", `/dashboards/${board.id}`))).message, "대시보드를 찾을 수 없습니다.");
  assert.equal((await rejects(b.request("PATCH", "/devices/dev_1", { name: "내 폰" }))).message, "없는 기기입니다.");
});

test("가짜 서버에서 자산을 더하고 고치고 지우면 순자산이 따라 바뀐다", async () => {
  const b = instant();
  const home = (await b.request("POST", "/assets", { kind: "real_estate", name: " 전세 보증금 ", value: 250_000_000.4, tenure: "jeonse", memo: "" })) as { id: string; name: string; value: number; tenure: string; memo: null };
  assert.deepEqual([home.name, home.value, home.tenure, home.memo], ["전세 보증금", 250_000_000, "jeonse", null]);
  await b.request("POST", "/assets", { kind: "car", name: "아반떼", value: 12_000_000, tenure: "own" });
  let after = (await b.request("GET", "/overview")) as typeof o;
  // 처음부터 있던 자산(보험 해지환급금)은 그대로 남고, 더한 것이 종류 순서대로 끼어든다.
  const seeded = o.assets.map((a) => [a.kind, a.name, a.tenure]);
  assert.equal(seeded.length, 1);
  assert.deepEqual(after.assets.map((a) => [a.kind, a.name, a.tenure]), [["car", "아반떼", null], ...seeded, ["real_estate", "전세 보증금", "jeonse"]]);
  assert.equal(after.property, o.property + 262_000_000);
  assert.equal(after.networth, o.networth + 262_000_000);
  assert.equal(after.networth, after.cash + after.investments + after.property - after.liabilities);
  await b.request("POST", "/assets", { id: home.id, kind: "real_estate", name: "전세 보증금", value: 260_000_000, tenure: "jeonse" });
  await b.request("DELETE", `/assets/${after.assets[0].id}`);
  after = (await b.request("GET", "/overview")) as typeof o;
  assert.deepEqual([after.assets.length, after.property, after.networth], [o.assets.length + 1, o.property + 260_000_000, o.networth + 260_000_000]);
  // 처음부터 있던 자산을 지우면 그만큼 순자산이 준다.
  await b.request("DELETE", `/assets/${o.assets[0].id}`);
  after = (await b.request("GET", "/overview")) as typeof o;
  assert.deepEqual([after.property, after.networth], [260_000_000, o.networth - o.property + 260_000_000]);
  assert.equal((await rejects(b.request("POST", "/assets", { kind: "boat", name: "배", value: 1 }))).message, "자산 종류가 올바르지 않습니다.");
  assert.equal((await rejects(b.request("POST", "/assets", { kind: "car", name: " ", value: 1 }))).message, "자산 이름을 적어 주세요.");
  assert.equal((await rejects(b.request("POST", "/assets", { kind: "car", name: "차", value: -1 }))).message, "금액은 0 이상의 숫자로 적어 주세요.");
  assert.equal((await rejects(b.request("DELETE", "/assets/asset_none"))).status, 404);
});

test("가짜 서버에서 루틴을 지금 돌리면 지난번 결과가 새 알림과 안 읽은 대화로 남는다", async () => {
  const b = instant();
  const [routine] = fixtures.routines;
  const last = fixtures.notifications.find((n) => n.title === routine.title)!;
  await b.request("POST", "/notifications/read");
  assert.equal(((await b.request("POST", `/routines/${routine.id}/run`)) as { folded: boolean }).folded, false);
  await new Promise((done) => setTimeout(done, 5));
  const state = (await b.request("GET", "/state")) as DemoFixtures["state"];
  assert.deepEqual([state.unread, state.unreadChats], [1, 1]);
  const [note] = (await b.request("GET", "/notifications")) as DemoFixtures["notifications"];
  assert.deepEqual([note.title, note.body, note.read], [routine.title, last.body, 0]);
  const [chat] = (await b.request("GET", "/sessions")) as { id: string; title: string; unread: number }[];
  assert.deepEqual([chat.title, chat.unread], [`루틴 · ${routine.title}`, 1]);
  assert.deepEqual(((await b.request("GET", `/sessions/${chat.id}`)) as { messages: DemoMessage[] }).messages.map((m) => [m.role, textOf(m.parts)]), [["assistant", last.body]]);
  // 대화를 열면 읽은 것으로 바뀐다.
  b.subscribe(chat.id, () => {})();
  assert.equal(((await b.request("GET", "/state")) as DemoFixtures["state"]).unreadChats, 0);
  assert.equal((await rejects(b.request("POST", "/routines/rtn_none/run"))).message, "없는 루틴입니다.");
});

test("가짜 서버는 서버가 있어야 하는 일을 같은 안내 문구로 거절한다", async () => {
  const b = instant();
  assert.equal(DEMO_UNAVAILABLE, "데모에서는 쓸 수 없어요. 설치하면 내 데이터로 쓸 수 있습니다.");
  const blocked: [string, string][] = [
    ["POST", "/collect"], ["PATCH", "/autostart"], ["POST", "/phone/offer"], ["DELETE", "/phone/offer"], ["PATCH", "/phone"], ["POST", "/pair/claim"],
    ["POST", "/session/leave"], ["POST", "/uploads"], ["POST", "/sessions/chat_1/resume"],
  ];
  for (const [method, path] of blocked) {
    const error = await rejects(b.request(method, path, {}));
    assert.deepEqual([error.status, error.message], [400, DEMO_UNAVAILABLE], `${method} ${path}`);
  }
});

test("화면이 부르는 모든 경로를 가짜 서버가 알고 있다", async () => {
  const b = instant();
  const dir = join(ROOT, "web/src");
  const calls = new Set<string>();
  for (const file of readdirSync(dir).filter((f) => /\.tsx?$/.test(f))) {
    const source = readFileSync(join(dir, file), "utf8");
    // api("/경로", { method, body }) 와 설정 화면의 act("/경로", …) 를 찾는다.
    for (const m of source.matchAll(/\b(?:api|act)(?:<[^()]*?>)?\(\s*(["`])(\/[^"`]*)\1([^)]*)/g)) {
      const method = m[3].match(/method:\s*"(\w+)"/)?.[1] ?? (/\bbody\b/.test(m[3]) ? "POST" : "GET");
      calls.add(`${method} ${m[2].replace(/\$\{[^}]*\}/g, "x").replace(/\?.*$/, "")}`);
    }
  }
  assert.ok(calls.size >= 35, `찾은 호출이 너무 적습니다: ${calls.size}`);
  for (const expected of ["GET /overview", "GET /sessions/x", "POST /sessions/x/messages", "POST /sessions/x/asks/x", "PATCH /transactions/x", "POST /phone/offer", "DELETE /sessions/x/queue/x"]) assert.ok(calls.has(expected), expected);
  for (const call of calls) {
    const [method, path] = call.split(" ");
    const error = await b.request(method, path, {}).then(() => null, (e: Error) => e);
    assert.notEqual(error?.message, "없는 경로입니다.", call);
  }
});

// ── 준비된 답변 ───────────────────────────────────────────────────────────
// 답변의 숫자를 여기서 가짜 데이터로 다시 계산해, 글에 적힌 값과 맞는지 본다.
const past = o.monthly.filter((m) => m.month < o.month).slice(-3);
const average = (key: "spend" | "income") => Math.round(past.reduce((sum, m) => sum + m[key], 0) / past.length);
const avgSpend = average("spend"), avgIncome = average("income");
// 시뮬레이션 도구가 원장에서 읽는 기본값과 같은 규칙: 연소득은 사용자가 알려 준 값, 모을 돈은 남는 돈에서 대출 상환액을 뺀 것, 갚고 있는 대출은 DSR에 넣는다.
const homePlan = (price: number, extraSaving = 0) =>
  simulateHomePurchase({ price, years: 3, currentAssets: o.networth, annualIncome: profile.annualIncome, monthlySaving: avgIncome - avgSpend - loanPay + extraSaving, existingAnnualDebtPayment: loanPay * 12 });
const duration = (months: number) => (months >= 12 ? `${Math.floor(months / 12)}년${months % 12 ? ` ${months % 12}개월` : ""}` : `${months}개월`);
const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
const says = (script: DemoScript, ...amounts: string[]) => { for (const amount of amounts) assert.ok(script.text.includes(amount), `"${script.question}"의 답에 ${amount}이 없습니다.`); };

test("추천 질문마다 준비된 답변이 있고, 같은 뜻으로 물어도 찾는다", () => {
  const { scripts } = fixtures.demo;
  assert.equal(SUGGESTIONS.length, 6);
  assert.deepEqual(scripts.map((s) => s.question), [APARTMENT_QUESTION, ...SUGGESTIONS].map(([, text]) => text));
  for (const s of scripts) {
    assert.equal(pickScript(scripts, s.question), s);
    assert.equal(pickScript(scripts, `  ${s.question.replace(/[?.]/g, "")} `), s);
    assert.ok(s.tools.length >= 2 && s.text.length > 200);
    // 답하는 말투: 결론 한 줄, 근거 몇 줄, 그리고 가정이나 덧붙임.
    assert.match(s.text.split("\n")[0], /\*\*.+\*\*.*요\.$/);
    assert.ok(s.text.split("\n").filter((line) => /^(- |\d\. |\| )/.test(line)).length >= 3);
    assert.doesNotMatch(s.text, /undefined|NaN|null|\$\{/);
  }
  assert.equal(pickScript(scripts, "퇴사하면 얼마나 버텨?")?.id, "runway");
  assert.equal(pickScript(scripts, "이번 달 소비 분석")?.id, "spending");
  assert.equal(pickScript(scripts, "아파트 살 수 있을까")?.id, "home");
  assert.equal(pickScript(scripts, "부업 추천해 줘")?.id, "income");
  assert.equal(pickScript(scripts, "급하게 돈이 필요한데 어디서 빌릴까?")?.id, "borrow");
  assert.equal(pickScript(scripts, "대출 받는 순서 알려 줘")?.id, "borrow");
  assert.equal(pickScript(scripts, "아파트 사려면 대출이 얼마나 나와?")?.id, "home");
  assert.equal(pickScript(scripts, "오늘 날씨 어때?"), null);
});

test("소비 분석 답변의 숫자는 가짜 데이터와 같다", () => {
  const s = scriptFor("spending"), f = s.facts;
  const spent = fixtures.transactions.filter((t) => t.amount < 0 && ["expense", "pending"].includes(t.category_kind));
  const sum = (list: typeof spent) => list.reduce((total, t) => total - t.amount, 0);
  const thisMonth = spent.filter((t) => t.occurred_at.startsWith(o.month));
  const lastDay = fixtures.transactions[0].occurred_at.slice(8, 10);
  const prevSame = sum(spent.filter((t) => t.occurred_at >= "2026-11-01" && t.occurred_at.slice(0, 10) <= `2026-11-${lastDay}`));
  const groups = o.byCategory.filter((c) => c.name !== "분류 대기");
  const waiting = thisMonth.filter((t) => t.category_source === "pending");
  assert.deepEqual(f, {
    spend: sum(thisMonth), prevSame, diff: Math.abs(sum(thisMonth) - prevSame), top1: groups[0].amount, top2: groups[1].amount, top3: groups[2].amount,
    card: o.cardUsage.total, biggest: Math.max(...thisMonth.map((t) => -t.amount)), waitingCount: waiting.length, waiting: sum(waiting),
    prevTotal: o.monthly.find((m) => m.month === "2026-11")!.spend,
  });
  assert.equal(f.spend, o.monthly.at(-1)!.spend);
  says(s, won(f.spend), won(f.prevSame), won(f.diff), `${groups[0].name} ${won(f.top1)}`, `${groups[1].name} ${won(f.top2)}`, `${groups[2].name} ${won(f.top3)}`, won(f.card), won(f.biggest), `${f.waitingCount}건(${won(f.waiting)})`, won(f.prevTotal));
});

test("퇴사 답변의 생존 기간은 현금·투자와 평균 소비로 다시 계산한 값과 같다", () => {
  const s = scriptFor("runway"), f = s.facts;
  // 한 달 생활비는 평균 소비에 대출 상환액을 더한 것이다. 소득이 끊겨도 대출은 갚아야 한다.
  const expense = avgSpend + loanPay;
  assert.ok(loanPay > 0);
  assert.deepEqual([f.cash, f.investments, f.liquid, f.spend, f.loanPayment, f.expense], [o.cash, o.investments, o.cash + o.investments, avgSpend, loanPay, expense]);
  assert.equal(f.months, simulateRunway({ liquidAssets: o.cash + o.investments, monthlyExpense: expense }).months);
  assert.equal(f.leanMonths, simulateRunway({ liquidAssets: o.cash + o.investments, monthlyExpense: expense - f.cut }).months);
  assert.ok(f.leanMonths > f.months);
  says(s, `약 **${duration(f.months)}** 동안`, won(f.liquid), won(f.cash), won(f.investments), won(f.expense), `평균 소비 ${won(f.spend)}에 대출 상환액 ${won(f.loanPayment)}을`, wonShort(f.cut), `${duration(f.leanMonths)}로 늘어요`);
});

test("주택 계획 답변의 숫자는 같은 시뮬레이션으로 다시 계산한 값과 같고, 저장되는 목표와 맞는다", () => {
  const s = scriptFor("home"), f = s.facts;
  const plan = homePlan(f.price);
  assert.equal(plan.feasible, false);
  assert.deepEqual(f, {
    price: 1_500_000_000, gap: plan.equityGap, maxLoan: plan.maxLoan, equityNeeded: plan.equityNeeded, networth: o.networth, monthlySaving: avgIncome - avgSpend - loanPay,
    projected: plan.projectedEquity, required: plan.requiredMonthlySaving, additional: plan.additionalMonthlySavingNeeded, reachable: f.reachable, annualIncome: profile.annualIncome,
    loanPayment: loanPay,
  });
  // 갚고 있는 대출이 없다고 치면 대출 한도가 더 크게 나온다. 답변은 그 대출을 넣은 값이다.
  assert.ok(plan.maxLoan < simulateHomePurchase({ price: f.price, years: 3, currentAssets: o.networth, annualIncome: profile.annualIncome, monthlySaving: f.monthlySaving }).maxLoan);
  // 살 수 있다고 한 집값은 실제로 살 수 있고, 100만원만 올려도 못 산다.
  assert.equal(homePlan(f.reachable).feasible, true);
  assert.equal(homePlan(f.reachable + 1_000_000).feasible, false);
  says(s, wonShort(f.price), wonShort(f.gap), wonShort(f.maxLoan), wonShort(f.equityNeeded), wonShort(f.networth), wonShort(f.monthlySaving), wonShort(f.projected), wonShort(f.required), wonShort(f.reachable), `연소득 ${wonShort(f.annualIncome)}(알려 주신 세전 연소득)`, `지금 갚는 대출(월 ${won(f.loanPayment)})`, plan.loanLimitedBy);
  const { goal } = fixtures.demo;
  assert.equal(s.effect, "save_goal");
  assert.deepEqual([goal.target_amount, goal.monthly_saving, goal.target_date, goal.monthsLeft, goal.currentNetworth], [plan.equityNeeded, f.monthlySaving, "2029-12-06", 36, o.networth]);
  assert.equal(goal.progress, o.networth / plan.equityNeeded);
  assert.deepEqual(goal.plan.map((step) => step.type), ["save", "invest", "spend", "income", "loan"]);
});

test("투자 계획 답변의 숫자는 평균 소득·소비와 실제 이체 금액에서 나온다", () => {
  const s = scriptFor("invest"), f = s.facts;
  const transfer = (name: string) => -fixtures.transactions.find((t) => t.description === name && t.occurred_at.startsWith("2026-11") && t.amount < 0)!.amount;
  const pace = (monthly: number) => simulateGoal({ targetAmount: 100_000_000, months: 60, currentAssets: o.investments, monthlySaving: monthly }).monthsAtCurrentPace;
  const saving = transfer("모으기"), investing = transfer("증권 입금"), surplus = avgIncome - avgSpend, free = surplus - saving - investing;
  assert.deepEqual(f, {
    target: 1_000_000, investing, more: 1_000_000 - investing, income: avgIncome, spend: avgSpend, surplus, saving, free, leftover: free - (1_000_000 - investing),
    investments: o.investments, fastMonths: pace(1_000_000)!, slowMonths: pace(investing)!,
  });
  assert.ok(f.leftover >= 0, "남는 돈보다 많이 보내라고 답하면 안 됩니다.");
  says(s, wonShort(f.target), wonShort(f.investing), won(f.income), won(f.spend), won(f.surplus), wonShort(f.saving), won(f.free), wonShort(f.more), won(f.leftover), won(f.investments),
    `${Math.floor(f.fastMonths / 12)}년 ${f.fastMonths % 12}개월`, `${Math.floor(f.slowMonths / 12)}년 ${f.slowMonths % 12}개월`);
});

test("추가 소득 답변의 집값은 주택 계획 답변과 이어지고, 같은 시뮬레이션과 맞는다", () => {
  const s = scriptFor("income"), f = s.facts, home = scriptFor("home").facts;
  assert.deepEqual([f.additional, f.reachable], [home.additional, home.reachable]);
  for (const [extra, price] of [[f.side, f.withSide], [f.side * 2, f.withDouble]]) {
    assert.equal(homePlan(price, extra).feasible, true);
    assert.equal(homePlan(price + 1_000_000, extra).feasible, false);
  }
  assert.ok(f.reachable < f.withSide && f.withSide < f.withDouble);
  says(s, wonShort(f.additional), wonShort(f.reachable), `월 ${wonShort(f.side)} | ${wonShort(f.withSide)}`, `월 ${wonShort(f.side * 2)} | ${wonShort(f.withDouble)}`);
});

test("돈이 필요할 때 답변의 경로와 금액은 가짜 데이터와 예시 후보로 다시 계산한 값과 같다", () => {
  const s = scriptFor("borrow"), f = s.facts;
  const { amount, candidates } = fixtures.demo.borrowing;
  assert.equal(amount, 30_000_000);
  // 원장에서 담보가 될 수 있는 것: 저축 통장, 보유종목, 직접 적은 보험 해지환급금 (src/core/ledger.ts의 borrowingBasis와 같은 규칙).
  const deposit = o.accounts.filter((a) => a.kind === "savings" && !a.name.includes("청약")).reduce((sum, a) => sum + a.balance, 0);
  const insurance = o.assets.filter((a) => a.kind === "other" && /해지환급금|해약환급금|보험/.test(`${a.name} ${a.memo ?? ""}`)).reduce((sum, a) => sum + a.value, 0);
  const securities = (o.holdings as { value: number }[]).reduce((sum, h) => sum + h.value, 0);
  assert.ok(deposit > 0 && insurance > 0 && securities > 0);
  const plan = planBorrowing({
    amount, candidates: candidates as Candidate[], annualIncome: profile.annualIncome,
    loans: loans.map((l) => ({ name: l.name, balance: l.balance, rate: l.rate, monthlyPayment: l.monthly_payment })),
    collateral: { depositBalance: deposit, insuranceSurrenderValue: insurance, securitiesValue: securities },
  });
  const { route } = plan, steps = route.steps;
  const card = plan.candidates.find((c) => c.kind === "card_loan")!;
  assert.deepEqual(steps.map((step) => step.kind), ["deposit_secured", "insurance_policy", "bank_credit"]);
  assert.deepEqual([route.covered, route.uncovered, card.usableAmount], [amount, 0, amount]);
  const expected: Record<string, number> = {
    need: amount, covered: route.covered,
    ...Object.fromEntries(steps.flatMap((step) => [[`amount${step.order}`, step.amount], [`payMin${step.order}`, step.monthlyPayment.min], [`payMax${step.order}`, step.monthlyPayment.max]])),
    monthlyMin: route.monthlyPayment.min, monthlyMax: route.monthlyPayment.max, interestMin: route.totalInterest.min, interestMax: route.totalInterest.max, atMaturity: route.atMaturity.max,
    existingPayment: loanPay, dsrBefore: plan.debtService.dsr!, dsrAfter: route.dsrAfter!, dsrCap: LOAN_RULES.dsrCapBank.value,
    cardInterestMin: card.totalInterest!.min, cardInterestMax: card.totalInterest!.max,
    annualIncome: profile.annualIncome, creditScore: profile.creditScore, deposit, insurance,
  };
  assert.deepEqual(f, expected);

  // 같은 값을 경로 계산기 없이 셈으로도 확인한다.
  const [byDeposit, byInsurance, credit] = ["deposit_secured", "insurance_policy", "bank_credit"].map((kind) => candidates.find((c) => c.kind === kind)!);
  const term = credit.termMonths;
  assert.ok(candidates.every((c) => c.termMonths === term));
  // 담보대출은 담보의 정해 둔 비율까지, 나머지는 신용대출이 채운다.
  assert.deepEqual([f.amount1, f.amount2, f.amount3], [Math.round(deposit * byDeposit.collateralRatio!), Math.round(insurance * byInsurance.collateralRatio!), amount - f.amount1 - f.amount2]);
  // 이자만 내는 대출: 달마다 금액 × 금리 ÷ 12, 만기에 원금. 원리금균등: 같은 금액을 달마다 내고, 낸 돈에서 원금을 뺀 것이 이자.
  const monthlyInterest = (principal: number, rate: number) => (principal * rate) / 12;
  const installment = (rate: number) => loanPayment(f.amount3, rate, term / 12);
  assert.deepEqual([f.payMin1, f.payMax1], [Math.round(monthlyInterest(f.amount1, byDeposit.rateMin)), Math.round(monthlyInterest(f.amount1, byDeposit.rateMax))]);
  assert.deepEqual([f.payMin2, f.payMax2], [Math.round(monthlyInterest(f.amount2, byInsurance.rateMin)), Math.round(monthlyInterest(f.amount2, byInsurance.rateMax))]);
  assert.deepEqual([f.payMin3, f.payMax3], [Math.round(installment(credit.rateMin)), Math.round(installment(credit.rateMax))]);
  assert.deepEqual([f.monthlyMin, f.monthlyMax], [f.payMin1 + f.payMin2 + f.payMin3, f.payMax1 + f.payMax2 + f.payMax3]);
  const interest = (edge: "rateMin" | "rateMax") => Math.round(monthlyInterest(f.amount1, byDeposit[edge]) * term) + Math.round(monthlyInterest(f.amount2, byInsurance[edge]) * term) + Math.round(installment(credit[edge]) * term - f.amount3);
  assert.deepEqual([f.interestMin, f.interestMax], [interest("rateMin"), interest("rateMax")]);
  assert.equal(f.atMaturity, f.amount1 + f.amount2);
  // DSR: 지금은 갚고 있는 대출의 연 상환액 ÷ 연소득. 받은 뒤에는 신용대출의 연 상환액(최고 금리)이 더해지고, 담보대출 둘은 들어가지 않는다.
  const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
  assert.equal(f.dsrBefore, round4((loanPay * 12) / profile.annualIncome));
  assert.equal(f.dsrAfter, round4((loanPay * 12 + installment(credit.rateMax) * 12) / profile.annualIncome));
  assert.ok(f.dsrBefore < f.dsrAfter && f.dsrAfter < f.dsrCap);
  // 경로에 넣지 않은 카드론으로 전부 빌리면 이자가 더 많다.
  assert.ok(f.cardInterestMin > f.interestMax);

  const range = (min: number, max: number) => `${won(min)}~${won(max)}`;
  const rate = (c: { rateMin: number; rateMax: number }) => `연 ${pct(c.rateMin)}~${pct(c.rateMax)}`;
  says(s, `${wonShort(amount)}은 **예·적금 담보대출 → 보험계약대출 → 은행 신용대출** 순서`,
    `1. 예·적금 담보대출 **${wonShort(f.amount1)}**: ${rate(byDeposit)}, 매달 이자만 ${range(f.payMin1, f.payMax1)}`,
    `2. 보험계약대출 **${wonShort(f.amount2)}**: ${rate(byInsurance)}, 매달 이자만 ${range(f.payMin2, f.payMax2)}`,
    `3. 은행 신용대출 **${wonShort(f.amount3)}**: ${rate(credit)}, ${duration(term)} 원리금균등으로 매달 ${range(f.payMin3, f.payMax3)}`,
    `매달 내는 돈은 모두 ${range(f.monthlyMin, f.monthlyMax)}`, `${duration(term)} 동안의 이자는 ${range(f.interestMin, f.interestMax)}`,
    `${duration(term)} 뒤 원금 ${wonShort(f.atMaturity)}을 한꺼번에`,
    `지금 갚는 대출(월 ${won(f.existingPayment)})까지 더한 DSR은 ${pct(f.dsrBefore)}에서 ${pct(f.dsrAfter)}로`, `은행 한도는 ${pct(f.dsrCap)}예요(${LOAN_RULES.dsrCapBank.asOf}에 확인한 값)`,
    `마이너스통장(${rate(candidates.find((c) => c.kind === "overdraft")!)})과 카드론(${rate(candidates.find((c) => c.kind === "card_loan")!)})`, `이자가 ${range(f.cardInterestMin, f.cardInterestMax)}으로 늘고`,
    `세전 연소득 ${wonShort(profile.annualIncome)}, 신용점수 ${profile.creditScore}점, ${profile.employmentType}(알려 주신 값)`,
    `통장 ${wonShort(deposit)}의 ${pct(byDeposit.collateralRatio!)}`, `보험 해지환급금 ${wonShort(insurance)}의 ${pct(byInsurance.collateralRatio!)}`);
});

test("돈이 필요할 때 답변은 금리가 예시임과 심사·자문·신청에 관한 사실을 밝히고, 약속하는 말을 쓰지 않는다", () => {
  const s = scriptFor("borrow");
  const { candidates } = fixtures.demo.borrowing;
  // 데모는 웹을 찾아보지 않는다. 후보는 모두 예시이고, 출처 칸에도 그렇게 적혀 있으며 주소는 없다.
  assert.deepEqual(candidates.map((c) => c.kind), ["deposit_secured", "insurance_policy", "bank_credit", "overdraft", "card_loan"]);
  for (const c of candidates) {
    assert.match(c.name, /^예시 /);
    assert.deepEqual(c.source, { title: "데모용 예시 금리 (실제 상품 아님)", url: "", asOf: fixtures.today });
    assert.ok(c.rateMin > 0 && c.rateMin < c.rateMax && c.rateMax < LOAN_RULES.maxLegalRate.value);
  }
  assert.match(s.text, /이 데모는 실제로 웹을 찾아보지 않아요\. 위 금리와 담보 비율은 \*\*데모용 예시\*\*이고, 설치한 앱은 지금 금리를 웹에서 찾아 출처와 기준일을 함께 적어요\./);
  assert.match(s.text, /실제 금리와 한도는 각 금융사의 심사로 정해지니/);
  assert.match(s.text, /이 답은 금융 자문이 아니고, open-toss는 대출을 신청하지 않아요\.$/);
  assert.doesNotMatch(s.text, /추천|보장|승인|확정|https?:/);
  // 다른 답변과 견줄 만한 길이.
  assert.ok(s.text.length < 1000, `답이 너무 깁니다: ${s.text.length}자`);
});

// ── 채팅: 준비된 답변을 흘려보낸다 ────────────────────────────────────────
test("추천 질문을 보내면 실제 서버와 같은 순서로 도구 단계가 먼저 나오고 답이 조금씩 이어진다", async () => {
  const b = instant();
  const s = scriptFor("runway");
  const { events, messages } = await ask(b, s.question);
  assert.deepEqual(events.map((e) => e.type).filter((type, i, all) => type !== all[i - 1]), ["snapshot", "parts", "done"]);
  assert.deepEqual(events[0], { type: "snapshot", running: false, parts: [], queue: [], startedAt: null });
  const steps = events.filter((e) => e.type === "parts").map((e) => e.parts);
  assert.deepEqual(steps[0], []);
  // 도구 단계: 하나씩 시작했다가 끝나고, 글은 모든 단계가 끝난 뒤에 온다.
  assert.deepEqual(steps[1].map((p) => [p.type, p.type === "tool" && p.name, p.type === "tool" && p.status]), [["tool", s.tools[0].name, "start"]]);
  assert.deepEqual(steps[2].map((p) => p.type === "tool" && p.status), ["done"]);
  const firstText = steps.findIndex((parts) => parts.some((p) => p.type === "text"));
  assert.deepEqual(steps[firstText].filter((p) => p.type === "tool").map((p) => p.type === "tool" && [p.name, p.status]), s.tools.map((t) => [t.name, "done"]));
  // 글은 여러 번에 나뉘어 길어지기만 하고, 끝에는 준비된 답 그대로다.
  const texts = steps.slice(firstText).map(textOf);
  assert.ok(texts.length > 20);
  for (let i = 1; i < texts.length; i++) assert.ok(texts[i].startsWith(texts[i - 1]) && texts[i].length > texts[i - 1].length);
  assert.equal(texts.at(-1), s.text);
  assert.ok(steps.every((parts) => typeof parts === "object") && events.filter((e) => e.type === "parts").every((e) => typeof e.startedAt === "number"));

  assert.deepEqual(messages.map((m) => m.role), ["user", "assistant"]);
  assert.equal(textOf(messages[0].parts), s.question);
  assert.deepEqual(messages[1].parts.map((p) => p.type), [...s.tools.map(() => "tool"), "chart", "text"]);
  assert.equal(textOf(messages[1].parts), s.text);
  const [session] = (await b.request("GET", "/sessions")) as { title: string; engine: string; unread: number }[];
  assert.deepEqual([session.title, session.engine, session.unread], [s.question.slice(0, 40), "claude", 0]);
  const [run] = (await b.request("GET", "/runs")) as DemoFixtures["runs"];
  assert.deepEqual([run.kind, run.status, run.toolCalls, run.title], ["chat", "completed", s.tools.length, s.question]);
});

test("돈이 필요할 때 답변은 실제 흐름과 같은 도구 단계를 진행 표시에 쓸 말, 검색어, 읽는 곳과 함께 보여 준다", async () => {
  const s = scriptFor("borrow");
  assert.deepEqual(s.tools, [
    { name: "borrowing_snapshot", label: "대출 여건 확인" },
    { name: "web_search", label: "네이버에서 찾아보는 중", detail: "직장인 신용대출 금리 비교공시" },
    { name: "web_read", label: "페이지 읽는 중", detail: "example.com" },
    { name: "simulate_borrowing", label: "빌리는 경로 계산" },
  ]);
  // 검색어에는 사용자를 알아볼 수 있는 숫자(금액, 연소득, 신용점수)가 없다.
  assert.doesNotMatch(s.tools[1].detail!, /\d/);
  const { events, messages } = await ask(instant(), s.question);
  const toolsOf = (parts: DemoPart[]) => parts.flatMap((p) => (p.type === "tool" ? [p] : []));
  assert.deepEqual(toolsOf(messages[1].parts).map(({ name, status, label, detail }) => ({ name, status, label, detail })), s.tools.map((t) => ({ name: t.name, status: "done", label: t.label, detail: t.detail })));
  // 찾아보는 동안에도 검색어가 함께 온다.
  const searching = events.flatMap((e) => (e.type === "parts" ? toolsOf(e.parts) : [])).find((p) => p.name === "web_search" && p.status === "start");
  assert.deepEqual([searching?.label, searching?.detail], [s.tools[1].label, s.tools[1].detail]);
  assert.equal(textOf(messages[1].parts), s.text);
  // 따로 정해 둔 말이 없는 도구의 단계에는 label·detail이 붙지 않는다 (화면이 도구 이름으로 고른다).
  const plain = toolsOf((await ask(instant(), scriptFor("runway").question)).messages[1].parts);
  assert.ok(plain.length === 2 && plain.every((p) => !("label" in p) && !("detail" in p)));
});

test("움직임 줄이기를 켠 기기에는 답변 글을 한 번에 보낸다", async () => {
  const s = scriptFor("spending");
  const { events, messages } = await ask(instant({ streamed: false }), s.question);
  const texts = events.filter((e) => e.type === "parts").map((e) => textOf(e.parts)).filter(Boolean);
  assert.deepEqual(texts, [s.text]);
  assert.equal(textOf(messages[1].parts), s.text);
});

test("준비되지 않은 질문에는 데모임을 알리고 할 수 있는 질문과 설치를 안내한다", async () => {
  const { events, messages } = await ask(instant(), "지난주에 커피를 몇 번 마셨어?");
  assert.deepEqual(messages[1].parts, [{ type: "text", text: fixtures.demo.fallback }]);
  assert.ok(!events.some((e) => e.type === "parts" && e.parts.some((p) => p.type === "tool")));
  assert.match(fixtures.demo.fallback, /데모/);
  assert.match(fixtures.demo.fallback, /설치하면 내 데이터로/);
  for (const [, question] of SUGGESTIONS) assert.ok(fixtures.demo.fallback.includes(`- ${question}`));
  assert.ok(fixtures.demo.fallback.length < 400);
});

test("질문 카드를 보여 달라고 하면 실제 흐름처럼 카드가 뜨고, 카드로 보낸 답은 질문마다 한 줄인 내 메시지로 간다", async () => {
  const b = instant({ streamed: false });
  const sample = fixtures.demo.ask ?? assert.fail("가짜 데이터에 질문 카드 보기가 없습니다.");
  // 금액 입력, 고르기, 숫자 입력, 여러 개 고르기가 하나씩 들어 있다.
  assert.deepEqual(sample.questions.map((q) => [q.header, q.options.length, q.multiSelect, q.input && q.input.kind, q.input && q.input.unit]), [
    ["연소득", 0, false, "amount", "만원"], ["고용 형태", 4, false, "text", undefined], ["신용점수", 0, false, "number", "점"], ["담보", 3, true, false, false],
  ]);
  const { id } = (await b.request("POST", "/sessions", {})) as { id: string };
  const events: DemoEvent[] = [];
  let finished = 0;
  const waiters: (() => void)[] = [];
  b.subscribe(id, (e) => { events.push(e); if (e.type === "done") { finished++; waiters.splice(0).forEach((wake) => wake()); } });
  const turns = async (n: number) => { while (finished < n) await new Promise<void>((wake) => waiters.push(wake)); };
  const say = (text: string) => b.request("POST", `/sessions/${id}/messages`, { text });
  const cards = async () => ((await b.request("GET", `/sessions/${id}`)) as { messages: DemoMessage[] }).messages.flatMap((m) => m.parts).filter((p) => p.type === "ask");

  await say("질문 카드 보여 줘");
  await turns(1);
  const [first] = await cards();
  assert.deepEqual([first.status, first.note, first.questions], ["open", sample.note, sample.questions]);
  const { messages } = (await b.request("GET", `/sessions/${id}`)) as { messages: DemoMessage[] };
  // 실제 서버와 같은 순서: 진행 표시 → 카드 → 한 줄로 끝내는 말.
  assert.deepEqual(messages[1].parts.map((p) => (p.type === "tool" ? `${p.name}:${p.label}:${p.status}` : p.type === "text" ? p.text : p.type)), ["ask_user:물어볼 내용 정리:done", "ask", sample.text]);
  assert.equal(pickScript(fixtures.demo.scripts, "질문 카드 보여 줘"), null);

  // 맞지 않는 답과 없는 카드는 실제 서버와 같은 말로 거절한다.
  const answer = (askId: string, answers: unknown) => b.request("POST", `/sessions/${id}/asks/${askId}`, { answers });
  const skip = (index: number) => ({ index, selected: [], skipped: true });
  assert.deepEqual([(await rejects(answer(first.askId, [skip(0)]))).status, (await rejects(answer(first.askId, [skip(0)]))).message], [400, "\"고용 형태\" 질문의 답이 없습니다. 모르면 '잘 모르겠어요'를 골라 주세요."]);
  assert.deepEqual([(await rejects(answer("ask_none", []))).status, (await rejects(answer("ask_none", []))).message], [404, "질문을 찾을 수 없습니다."]);
  assert.equal((await rejects(b.request("POST", "/sessions/chat_none/asks/ask_none", { answers: [] }))).status, 404);

  // 답하면 카드는 답함으로 바뀌고, 답은 내 메시지로 가서 데모의 기본 답이 돌아온다.
  const text = "연소득: 6,200만원\n고용 형태: 프리랜서·자영업\n신용점수: 잘 모르겠어요\n담보: 청약통장, 집";
  const answers = [{ index: 0, selected: [], text: "6200" }, { index: 1, selected: ["프리랜서·자영업"] }, skip(2), { index: 3, selected: ["청약통장", "집"] }];
  assert.deepEqual(await answer(first.askId, [{ index: 0, selected: [], text: "6,200" }, { index: 1, selected: ["프리랜서·자영업"] }, skip(2), { index: 3, selected: ["집", "청약통장"] }]), { status: "started", text, answers });
  await turns(2);
  assert.deepEqual(events.filter((e) => e.type === "ask"), [{ type: "ask", askId: first.askId, status: "answered", answers }]);
  assert.deepEqual((await cards()).map((c) => [c.status, c.answers]), [["answered", answers]]);
  const after = ((await b.request("GET", `/sessions/${id}`)) as { messages: DemoMessage[] }).messages;
  assert.deepEqual(after.slice(2).map((m) => [m.role, textOf(m.parts)]), [["user", text], ["assistant", fixtures.demo.fallback]]);
  assert.deepEqual([(await rejects(answer(first.askId, answers))).status, (await rejects(answer(first.askId, answers))).message], [409, "이미 답한 질문입니다."]);

  // 카드를 두고 글로 적어 보내면 카드는 직접 답함으로 닫힌다.
  await say("질문카드 다시");
  await turns(3);
  const second = (await cards()).at(-1)!;
  await say("그냥 계산해 줘");
  assert.equal((await rejects(answer(second.askId, answers))).message, "글로 직접 답하신 뒤라 이 질문은 닫혔습니다.");
  await turns(4);
  assert.deepEqual((await cards()).map((c) => c.status), ["answered", "dismissed"]);
  // 답을 기다리는 카드가 있는데 다시 묻게 되면(줄을 서 있던 글이 또 묻게 한 경우) 앞의 카드는 바뀜으로 닫힌다. 열린 카드는 하나뿐이다.
  assert.deepEqual([await say("질문 카드 보여 줘"), await say("질문 카드 한 번 더")], [{ status: "started" }, { status: "queued" }]);
  await turns(6);
  assert.deepEqual((await cards()).map((c) => c.status), ["answered", "dismissed", "replaced", "open"]);
  assert.deepEqual(events.filter((e) => e.type === "ask").map((e) => e.type === "ask" && e.status), ["answered", "dismissed", "replaced"]);
});

test("주택 계획 답변을 받으면 목표가 저장되어 홈에 나타나고, 다시 물어도 하나만 남는다", async () => {
  const b = instant();
  const question = scriptFor("home").question;
  const { events } = await ask(b, question);
  const changed = events.findIndex((e) => e.type === "data_changed");
  assert.ok(changed > 0 && events.slice(changed).some((e) => e.type === "parts" && e.parts.some((p) => p.type === "text")), "목표는 답변 글보다 먼저 저장됩니다.");
  assert.deepEqual(await b.request("GET", "/goals"), [fixtures.demo.goal]);
  await ask(b, question);
  assert.equal(((await b.request("GET", "/goals")) as unknown[]).length, 1);
  // 자산을 더하면 목표의 달성률도 따라 오른다.
  await b.request("POST", "/assets", { kind: "other", name: "금", value: 10_000_000 });
  const [goal] = (await b.request("GET", "/goals")) as DemoFixtures["goals"];
  assert.equal(goal.currentNetworth, o.networth + 10_000_000);
  assert.ok(goal.progress > fixtures.demo.goal.progress);
  assert.deepEqual(await b.request("DELETE", `/goals/${goal.id}`), { ok: true });
  assert.deepEqual(await b.request("GET", "/goals"), []);
});

test("답하는 중에 보낸 메시지는 줄을 섰다가 이어서 가고, 멈추면 받은 데까지 남기고 중단을 적는다", async () => {
  // 손으로 풀어 주기 전에는 끝나지 않는 기다림으로 답을 붙잡아 둔다.
  let release = () => {};
  const gate = new Promise<void>((open) => { release = open; });
  const b = createDemoBackend(fixtures, { sleep: () => gate, streamed: () => false });
  const { id } = (await b.request("POST", "/sessions", { engine: "codex" })) as { id: string };
  const events: DemoEvent[] = [];
  let finished = 0;
  const twice = new Promise<void>((done) => b.subscribe(id, (e) => { events.push(e); if (e.type === "done" && ++finished === 2) done(); }));
  assert.deepEqual(await b.request("POST", `/sessions/${id}/messages`, { text: scriptFor("runway").question }), { status: "started" });
  assert.deepEqual(await b.request("POST", `/sessions/${id}/messages`, { text: "그럼 이건?" }), { status: "queued" });
  assert.deepEqual(await b.request("POST", `/sessions/${id}/messages`, { text: "지울 메시지" }), { status: "queued" });
  const queued = events.findLast((e) => e.type === "queue")!;
  assert.deepEqual(queued.type === "queue" && queued.queue.map((q) => [q.text, q.files]), [["그럼 이건?", 0], ["지울 메시지", 0]]);
  await b.request("DELETE", `/sessions/${id}/queue/${queued.type === "queue" ? queued.queue[1].id : ""}`);
  assert.equal(((await b.request("GET", `/sessions/${id}`)) as { running: boolean }).running, true);
  // 다시 붙으면 진행 중인 답과 기다리는 메시지를 이어 받는다.
  const snapshots: DemoEvent[] = [];
  b.subscribe(id, (e) => snapshots.push(e))();
  assert.deepEqual([snapshots[0].type === "snapshot" && snapshots[0].running, snapshots[0].type === "snapshot" && snapshots[0].queue.length], [true, 1]);
  assert.equal((await rejects(b.request("POST", `/sessions/${id}/messages`, { text: "  " }))).message, "메시지가 비어 있습니다.");

  await b.request("POST", `/sessions/${id}/stop`);
  release();
  await twice;
  const { messages, running } = (await b.request("GET", `/sessions/${id}`)) as { messages: DemoMessage[]; running: boolean };
  assert.equal(running, false);
  assert.deepEqual(messages.map((m) => m.role), ["user", "assistant", "user", "assistant"]);
  assert.deepEqual(messages[1].parts, [{ type: "error", text: "사용자가 중단했습니다." }]);
  assert.equal(textOf(messages[2].parts), "그럼 이건?");
  assert.equal(textOf(messages[3].parts), fixtures.demo.fallback);
  const [second, first] = (await b.request("GET", "/runs")) as DemoFixtures["runs"];
  assert.deepEqual([first.status, first.errorCode, first.engine, second.status, second.trigger], ["stopped", "stopped", "codex", "completed", "queue"]);
  await b.request("DELETE", `/sessions/${id}`);
  assert.deepEqual(await b.request("GET", "/sessions"), []);
});

// ── 빌드 ──────────────────────────────────────────────────────────────────
const vite = join(ROOT, "node_modules/vite/bin/vite.js");
const filesUnder = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? filesUnder(join(dir, f.name)) : [join(dir, f.name)]));
/** 데모에만 있어야 하는 글: 가짜 데이터의 카드 이름, 준비된 답변, 데모 안내 문구와 저장소 주소. */
const DEMO_ONLY = ["데모카드", "준비된 질문", "데모에서는 쓸 수 없어요", "남양주 아파트 세 곳", "다산한신휴플러스", "demo.invalid"];

test("평소 빌드에는 정적 데모의 코드와 가짜 데이터가 들어가지 않는다", { skip: !existsSync(vite) && "vite가 설치되지 않았습니다." }, () => {
  const out = join(work, "dist");
  node([vite, "build", "--outDir", out, "--emptyOutDir", "--logLevel", "silent"], { VITE_STATIC_DEMO: undefined, OPEN_TOSS_DEMO_BASE: undefined });
  const scripts = filesUnder(out).filter((f) => f.endsWith(".js"));
  assert.deepEqual(scripts.map((f) => f.slice(out.length + 1).replace(/-[\w-]+\.js$/, ".js")).sort(), ["assets/index.js", "sw.js"]);
  for (const file of scripts) for (const word of DEMO_ONLY) assert.ok(!readFileSync(file, "utf8").includes(word), `${word} → ${file.slice(out.length)}`);
  assert.match(readFileSync(join(out, "index.html"), "utf8"), /href="\/manifest\.webmanifest"/);
  assert.equal(JSON.parse(readFileSync(join(out, "manifest.webmanifest"), "utf8")).start_url, "/");
});

test("정적 데모 빌드는 저장소 이름 아래 주소에서 열리고, 서비스 워커 없이 가짜 데이터를 싣는다", { skip: !existsSync(vite) && "vite가 설치되지 않았습니다." }, () => {
  const out = join(work, "dist-demo");
  node([vite, "build", "--outDir", out, "--emptyOutDir", "--logLevel", "silent"], { VITE_STATIC_DEMO: "1", OPEN_TOSS_DEMO_BASE: undefined, OPEN_TOSS_DEMO_FIXTURES: join(work, "fixtures.json") });
  const html = readFileSync(join(out, "index.html"), "utf8");
  const manifest = JSON.parse(readFileSync(join(out, "manifest.webmanifest"), "utf8")) as { id: string; start_url: string; scope: string; icons: { src: string }[] };
  // 화면 파일과 앱 정보 파일이 가리키는 주소는 모두 /open-toss/ 아래에 있고, 그 자리에 파일이 있다.
  const urls = [...[...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]), ...manifest.icons.map((icon) => icon.src)];
  assert.ok(urls.length >= 9);
  for (const url of urls) {
    assert.ok(url.startsWith("/open-toss/"), url);
    assert.ok(existsSync(join(out, url.slice("/open-toss/".length))), `${url}에 파일이 없습니다.`);
  }
  assert.deepEqual([manifest.id, manifest.start_url, manifest.scope], ["/open-toss/", "/open-toss/", "/open-toss/"]);
  assert.ok(!existsSync(join(out, "sw.js")));
  for (const [page, name] of [["watch", "open-toss"], ["watch/loan", "home-financing"]]) {
    const watch = readFileSync(join(out, page, "index.html"), "utf8");
    const movie = watch.match(/<video[^>]*src="\/open-toss\/([^"]+\.mp4)"/)?.[1];
    assert.ok(movie && existsSync(join(out, movie)), page + "에서 재생할 영상이 없습니다.");
    assert.deepEqual(readFileSync(join(out, movie)), readFileSync(join(ROOT, "docs", name + ".mp4")));
  }
  const bundle = filesUnder(out).filter((f) => f.endsWith(".js")).map((f) => readFileSync(f, "utf8")).join("\n");
  for (const word of DEMO_ONLY) assert.ok(bundle.includes(word), word);
  assert.ok(!bundle.includes("설치해서 내 데이터로 쓰기"));
  assert.ok(filesUnder(out).some(f => /apartments-.*\.png$/.test(f)));
  assert.ok(bundle.includes(scriptFor("runway").text.split("\n")[0].replaceAll("**", "")) || bundle.includes("지금 퇴사하면 약"));
  // 서버를 부르는 코드는 남지 않는다 (첨부 파일 보기 링크만 /api를 가리키는데, 데모에는 첨부가 없다).
  assert.ok(!bundle.includes("EventSource") && !bundle.includes("sw.js") && !/fetch\(`?\/api/.test(bundle));
});

test("추천 질문의 차트가 글보다 먼저 나오고, 두 시나리오가 원장으로 계산한 수치와 같다", async () => {
  for (const s of fixtures.demo.scripts) {
    const { messages, events } = await ask(instant(), s.question);
    const firstChart = events.find(e => e.type === "parts" && e.parts.some(p => p.type === "chart"));
    assert.ok(firstChart?.type === "parts" && !textOf(firstChart.parts));
    assert.deepEqual(messages[1].parts.find(p => p.type === "chart"), s.chart);
    if (s.chart?.kind === "runway") {
      assert.equal(s.chart.months, s.facts.months);
      assert.equal(s.chart.expense, s.facts.expense);
      assert.equal(s.chart.assets, s.facts.liquid);
      assert.deepEqual(s.chart.comparison, { cut: s.facts.cut, months: s.facts.leanMonths });
    } else {
      assert.ok(s.chart && s.chart.points.length >= 2 && s.chart.points.every(p => Number.isFinite(p.value)));
      if (s.id === "spending") assert.deepEqual(s.chart.points.map(p => p.value), [s.facts.prevSame, s.facts.spend]);
    }
  }
});

test("남양주 거래 카드와 저축 차트의 부족액이 같고 움직임 설정과 무관하게 저장된다", async () => {
  const s = scriptFor("namyangju");
  const { cash, loan, price, monthly, months } = s.facts;
  const gap = price - cash - loan;
  assert.equal(pickScript(fixtures.demo.scripts, "남양주 아파트 비교")?.id, s.id);
  assert.equal(months, Math.ceil(gap / monthly));
  assert.ok(s.chart?.kind === "line");
  assert.deepEqual(s.chart.points.map(p => p.value), [gap, gap - 6 * monthly, gap - 12 * monthly, 0]);
  for (const streamed of [true, false]) {
    const { messages } = await ask(instant({ streamed }), s.question);
    const cards = messages[1].parts.find(p => p.type === "cards");
    assert.equal(cards?.cards.length, 3);
    assert.ok(cards?.cards[0].points?.includes("추가 자금 " + wonShort(gap) + " 필요"));
    assert.equal(new Set(cards?.cards.map(c => c.url)).size, 3);
    assert.equal(textOf(messages[1].parts), s.text);
  }
});
