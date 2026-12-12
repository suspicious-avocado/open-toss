// 정적 데모(설치 없이 보는 화면)에 넣을 가짜 데이터와 준비된 답변을 만든다.
//
//   node scripts/make-static-demo.ts [--out 파일]     기본: web/src/static-demo/fixtures.json
//
// 손으로 적지 않고 실제 코드로 만든다.
//  1. 임시 데이터 폴더에 데모 서버(OPEN_TOSS_DEMO=1)를 띄운다. 서버가 가짜 원장을 채운다.
//  2. 에이전트가 쓰는 것과 같은 도구로 거래를 분류하고 대시보드·알림·루틴·목표를 만든다.
//  3. 준비된 답변의 숫자를 같은 도구(시뮬레이션, 조회)로 계산해 글에 넣는다.
//     "돈이 필요할 때" 답변만은 웹에서 찾은 금리 대신 여기 적어 둔 예시 후보를 쓰고, 답에 예시라고 밝힌다.
//  4. 화면이 부르는 조회 경로를 그대로 불러 답을 모은다.
//  5. 이 컴퓨터에만 맞는 값(토큰, 경로, 기기 목록, 수집 상태)을 빼고 파일로 쓴다.
// 은행이나 AI에는 접속하지 않는다. 시계를 고정해서 언제 어디서 만들어도 같은 내용이 나온다.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseAsk } from "../src/core/ask.ts";
import type { Candidate, planBorrowing } from "../src/core/borrow.ts";
import type { DemoBoard, DemoCardUsage, DemoFixtures, DemoGoal, DemoOverview, DemoScript, DemoStep, DemoTxn } from "../web/src/static-demo/backend.ts";
import { won, wonShort } from "../web/src/static-demo/format.ts";
import { APARTMENT_QUESTION } from "../web/src/static-demo/labels.ts";
import { SUGGESTIONS } from "../web/src/suggestions.ts";

const ROOT = resolve(import.meta.dirname, "..");
const outFlag = process.argv.indexOf("--out");
const OUT = resolve(outFlag > 0 ? process.argv[outFlag + 1] : join(ROOT, "web/src/static-demo/fixtures.json"));
// 만들다 실패하면 예전 파일로 빌드되지 않게 먼저 지운다.
rmSync(OUT, { force: true });

// ── 환경: 임시 폴더, 빈 포트, 고정된 시계 ─────────────────────────────────
const freePort = () => new Promise<number>((done, fail) => {
  const probe = createServer();
  probe.once("error", fail);
  probe.listen(0, "127.0.0.1", () => {
    const { port } = probe.address() as { port: number };
    probe.close(() => done(port));
  });
});
const DATA = mkdtempSync(join(tmpdir(), "open-toss-static-demo-"));
process.on("exit", () => rmSync(DATA, { recursive: true, force: true }));
const PORT = await freePort();
Object.assign(process.env, { TZ: "Asia/Seoul", OPEN_TOSS_DATA: DATA, OPEN_TOSS_DEMO: "1", OPEN_TOSS_COLLECT: "off", OPEN_TOSS_PORT: String(PORT), OPEN_TOSS_HOST: "127.0.0.1" });
delete process.env.OPEN_TOSS_ALLOW_PUBLIC;
// 웹 조사를 환경 변수로 꺼 둔 컴퓨터에서 만들어도 데모의 설정 화면은 같게 나온다.
delete process.env.OPEN_TOSS_WEB;

/** 가짜 데이터의 "지금": 한국 시각 2026년 12월 6일 09:00. 데모 원장의 마지막 거래 다음 날이다. */
const NOW = Date.parse("2026-12-06T00:00:00Z");
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
let clock = NOW;
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length) super(...(args as [number]));
    else super(clock);
  }
  static now() { return clock; }
}
globalThis.Date = FixedDate as unknown as DateConstructor;

// 서버는 켜지고 나서 접속 주소(토큰 포함)를 적는다. 여기서는 필요 없으므로 적지 않게 한다.
console.log = () => {};
await import("../src/server/main.ts");

const { all, get, readQuery } = await import("../src/core/db.ts");
const ledger = await import("../src/core/ledger.ts");
const boards = await import("../src/core/boards.ts");
const { APP_CATALOG } = await import("../src/core/app-catalog.ts");
const runs = await import("../src/agent/runs.ts");
const { TOOLS, toolStep } = await import("../src/agent/tools.ts");
const { settings } = await import("../src/server/settings.ts");

const fail = (message: string): never => { throw new Error(`정적 데모 데이터를 만들지 못했습니다: ${message}`); };
/** 화면과 같은 경로로 서버에 묻는다. 주인 토큰으로 들어간다. */
async function api<T>(path: string, method = "GET"): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${PORT}/api${path}`, { method, headers: { authorization: `Bearer ${settings().token}` } });
  if (!res.ok) fail(`${method} ${path} → ${res.status}`);
  return (await res.json()) as T;
}
/** 에이전트가 부르는 것과 같은 도구를 부른다. */
async function tool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const def = TOOLS.find((t) => t.name === name) ?? fail(`없는 도구 ${name}`);
  return (await def.handler(args, { sessionId: null, engine: "claude", emit: () => {} })) as T;
}
const scalar = (sql: string) => Number(Object.values(readQuery(sql, 1)[0] ?? { n: 0 })[0] ?? 0);
for (let i = 0; ; i++) {
  if (await fetch(`http://127.0.0.1:${PORT}/api/session`).then((r) => r.ok, () => false)) break;
  if (i > 100) fail("데모 서버가 켜지지 않았습니다.");
  await new Promise((done) => setTimeout(done, 50));
}

// ── 1. 거래 분류: 가맹점마다 정해 둔 분류를 에이전트와 같은 도구로 제출한다 ──
const CATEGORY_OF: Record<string, string> = {
  "스타벅스 강남R점": "food.cafe", "메가커피 역삼점": "food.cafe", "배달의민족": "food.delivery", "쿠팡이츠": "food.delivery",
  "GS25 역삼타워점": "food.convenience", "CU 강남대로점": "food.convenience", "이마트 역삼점": "food.grocery",
  "김밥천국 역삼점": "food.dining", "교촌치킨 역삼점": "food.dining", "쿠팡": "shopping.online", "올리브영 강남점": "shopping.fashion",
  "무신사": "shopping.fashion", "다이소 강남본점": "shopping.living", "카카오T택시": "transport.taxi", "티머니 교통카드충전": "transport.public",
  "CGV 강남": "culture.hobby", "역삼연세내과의원": "health", "온누리약국": "health",
  "급여 (주)오픈컴퍼니": "income.salary", "월세 김집주": "housing.rent", "SKT 통신요금": "housing.telecom", "한국전력 전기요금": "housing.utility",
  "넷플릭스": "subscription", "유튜브프리미엄": "subscription", "Claude 구독": "subscription", "삼성화재 보험료": "finance.insurance",
  "모으기": "transfer.saving", "모으기 입금": "transfer.saving", "증권 입금": "transfer.saving", "카드 결제대금": "transfer.card",
};
type Pending = { transactions: { id: string; date: string; amount: number; description: string }[]; candidates: Record<"forOutflow" | "forInflow", { key: string; categoryId: string }[]> };
const pending = ledger.pendingForClassification(5000) as Pending;
const month = ledger.today().slice(0, 7);
const lastDay = get<{ d: string }>("SELECT MAX(substr(occurred_at, 1, 10)) AS d FROM txn")!.d;
const held: Record<string, string> = {};
const decisions: { txnId: string; choices: { key: string; p: number }[] }[] = [];
for (const t of pending.transactions) {
  const categoryId = CATEGORY_OF[t.description] ?? fail(`분류를 정하지 않은 적요 "${t.description}"`);
  // 마지막 날의 식비·쇼핑 거래는 분류 대기로 남긴다. 화면의 "자동 분류"와 직접 분류 바꾸기를 눌러 볼 수 있게.
  if (t.date.startsWith(lastDay) && /^(food|shopping)\./.test(categoryId)) { held[t.id] = categoryId; continue; }
  const key = pending.candidates[t.amount > 0 ? "forInflow" : "forOutflow"].find((c) => c.categoryId === categoryId)?.key ?? fail(`후보에 없는 분류 ${categoryId}`);
  decisions.push({ txnId: t.id, choices: [{ key, p: 0.95 }] });
}
clock = NOW - DAY + 2 * MINUTE; // 전날 수집 직후에 돈 것으로 남긴다
const job = runs.createRun({ kind: "job", job: "classify", trigger: "event", title: "새 거래 자동 분류" });
runs.startRun(job, "claude");
const classified = await tool<{ applied: number; lowConfidence: number; noMatch: number }>("apply_classifications", { decisions });
if (classified.applied !== decisions.length) fail(`분류 ${decisions.length}건 중 ${classified.applied}건만 배정됐습니다.`);
runs.finishRun(job, { status: "completed", summary: `${classified.applied}건 분류, ${classified.lowConfidence + classified.noMatch}건 보류`, toolCalls: 2 });
if (!Object.keys(held).length) fail("분류 대기로 남길 거래가 없습니다.");

// ── 2. 대시보드, 루틴, 알림 ───────────────────────────────────────────────
clock = NOW;
const monthNo = Number(month.slice(5));
const dashboardIds = [
  (await tool<{ id: string }>("save_dashboard", {
    title: `${monthNo}월 소비 한눈에`,
    widgets: [
      { type: "stat", title: "이번 달 쓴 돈", format: "won", sql: `SELECT COALESCE(SUM(spend), 0) AS 금액 FROM v_spending WHERE month = '${month}'` },
      { type: "bar", title: "분류별 소비", format: "won", sql: `SELECT category_group AS 분류, SUM(spend) AS 금액 FROM v_spending WHERE month = '${month}' GROUP BY category_group ORDER BY 금액 DESC` },
      { type: "line", title: "날짜별 소비", format: "won", sql: `SELECT date AS 날짜, SUM(spend) AS 금액 FROM v_spending WHERE month = '${month}' GROUP BY date ORDER BY date` },
      { type: "table", title: "큰 지출", sql: `SELECT substr(date, 6) AS 날짜, description AS 내용, spend AS 금액 FROM v_spending WHERE month = '${month}' ORDER BY spend DESC, occurred_at LIMIT 10` },
    ],
  })).id,
  (await tool<{ id: string }>("save_dashboard", {
    title: "월별 소득과 소비",
    widgets: [
      { type: "bar", title: "월별 소비", format: "won", sql: "SELECT month AS 월, SUM(spend) AS 금액 FROM v_spending GROUP BY month ORDER BY month" },
      { type: "bar", title: "월별 소득", format: "won", sql: "SELECT month AS 월, SUM(income_amount) AS 금액 FROM v_txn WHERE category_kind = 'income' GROUP BY month ORDER BY month" },
      { type: "table", title: "분류별 월평균 소비", note: "지난 세 달 평균", sql: `SELECT category_group AS 분류, CAST(ROUND(SUM(spend) / 3.0) AS INTEGER) AS 월평균 FROM v_spending WHERE month < '${month}' AND month >= '${monthsBefore(month, 3)}' GROUP BY category_group ORDER BY 월평균 DESC` },
    ],
  })).id,
];
await tool("save_routine", { title: "지난주 소비 정리", prompt: "지난주(월~일) 소비를 분류별로 정리하고, 그 전 주와 달라진 점을 알려 줘.", cadence: "weekly", hour: 9, weekday: 1 });

// 지난 월요일에 루틴이 돌아 남긴 알림. 서버가 루틴 결과를 알림으로 남길 때와 같은 함수를 쓴다.
const weekEnd = new RealDate(NOW + 9 * 60 * MINUTE - 7 * DAY); // 한 주 전 일요일(한국 날짜)
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const weekFrom = ymd(new RealDate(weekEnd.getTime() - 6 * DAY)), weekTo = ymd(weekEnd);
const weekSpend = scalar(`SELECT COALESCE(SUM(spend), 0) FROM v_spending WHERE date BETWEEN '${weekFrom}' AND '${weekTo}'`);
const weekTop = readQuery(`SELECT category_group AS name, SUM(spend) AS amount FROM v_spending WHERE date BETWEEN '${weekFrom}' AND '${weekTo}' GROUP BY category_group ORDER BY amount DESC LIMIT 2`) as { name: string; amount: number }[];
clock = Date.parse(`${weekTo}T00:02:00Z`) + DAY; // 그다음 날(월요일) 한국 시각 09:02
boards.notify("지난주 소비 정리", `지난주(${md(weekFrom)}~${md(weekTo)})에는 ${won(weekSpend)}을 썼어요. ${weekTop.map((c) => `${c.name} ${won(c.amount)}`).join(", ")} 순으로 많았어요.`);
await api("/notifications/read", "POST");

// 조건 알림 둘. 하나는 이미 조건을 넘어 알림이 울린 상태, 하나는 아직 한참 남은 상태로 둔다.
clock = NOW + 3 * MINUTE;
await tool("save_alert", {
  name: "입출금 통장 600만원 넘음", op: ">", threshold: 6_000_000, message: "입출금 통장에 {value}원이 쌓였어요. 저축이나 투자로 옮길 때예요.",
  sql: "SELECT COALESCE(SUM(balance), 0) FROM account WHERE kind = 'bank'",
});
await tool("save_alert", {
  name: `${monthNo}월 식비 50만원 넘음`, op: ">", threshold: 500_000, message: "이번 달 식비가 {value}원이 됐어요. 정해 둔 50만원을 넘었습니다.",
  sql: `SELECT COALESCE(SUM(spend), 0) FROM v_spending WHERE month = '${month}' AND category_group = '식비'`,
});
const firedAlerts = all<{ n: number }>("SELECT COUNT(*) AS n FROM notification WHERE read = 0")[0].n;
if (firedAlerts !== 1) fail(`울린 알림이 1개여야 하는데 ${firedAlerts}개입니다. 알림 조건의 기준 금액을 데이터에 맞게 고쳐 주세요.`);
clock = NOW;

// ── 3. 준비된 답변: 숫자는 에이전트와 같은 도구로 계산한다 ────────────────
type Baseline = ReturnType<typeof ledger.financialBaseline>;
type Runway = { months: number | null; assumptions: { liquidAssets: number; monthlyExpense: number; monthlyIncome: number; annualRealReturn: number } };
type Home = {
  feasible: boolean; maxLoan: number; loanLimitedBy: string; equityNeeded: number; projectedEquity: number; equityGap: number;
  requiredMonthlySaving: number; additionalMonthlySavingNeeded: number;
  assumptions: { annualIncome: number; monthlySaving: number; currentAssets: number; ltv: number; dsrLimit: number; loanRate: number; stressRate: number; loanYears: number; annualRealReturn: number; closingCostRate: number };
};
type Goal = { projectedAtDeadline: number; monthsAtCurrentPace: number | null };
const overview = await api<DemoOverview>("/overview");
const base = await tool<Baseline>("get_profile");
const lastMonths = [...base.monthsObserved].sort();
const span = `${Number(lastMonths[0].slice(5))}~${Number(lastMonths.at(-1)!.slice(5))}월`;
const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
const duration = (months: number) => (months >= 12 ? `${Math.floor(months / 12)}년${months % 12 ? ` ${months % 12}개월` : ""}` : `${months}개월`);
const scripts: DemoScript[] = [];
const questions = SUGGESTIONS.map(([, text]) => text);
const script = (index: number, s: Omit<DemoScript, "question">) => scripts.push({ question: questions[index] ?? fail("추천 질문이 모자랍니다."), ...s });
/** 도구 단계 하나. 진행 표시에 쓸 말과 옆에 보여 줄 내용은 실제 서버와 같은 함수로 정한다. */
const step = (name: string, input?: Record<string, unknown>): DemoStep => (TOOLS.some((t) => t.name === name) ? { name, ...toolStep(name, input) } : fail(`없는 도구 ${name}`));
const steps = (...names: string[]) => names.map((name) => step(name));
/** 사용자가 알려 준 것으로 치는 개인 정보 (데모 원장에 들어 있다). */
const profile = {
  creditScore: Number(base.profile.credit_score), annualIncome: Number(base.profile.annual_income),
  employmentType: String(base.profile.employment_type ?? ""), housingStatus: String(base.profile.housing_status ?? ""),
};
if (!(profile.creditScore > 0 && profile.annualIncome > 0 && profile.employmentType && profile.housingStatus)) fail("데모 원장에 신용점수·연소득·고용 형태·주거 형태가 없습니다.");
/** 지금 갚고 있는 대출의 월 상환액. 시뮬레이션 도구는 이만큼을 생활비와 DSR에 더하고 모을 돈에서 뺀다. */
const loanPay = base.monthlyLoanPayments;

// (1) 이번 달 소비
{
  const through = Number(lastDay.slice(8));
  const thisMonth = overview.monthly.find((m) => m.month === month) ?? fail("이번 달 거래가 없습니다.");
  const prevMonth = monthsBefore(month, 1);
  const prevTotal = overview.monthly.find((m) => m.month === prevMonth)?.spend ?? fail("지난달 거래가 없습니다.");
  const prevSame = scalar(`SELECT COALESCE(SUM(spend), 0) FROM v_spending WHERE date BETWEEN '${prevMonth}-01' AND '${prevMonth}-${String(through).padStart(2, "0")}'`);
  const groups = overview.byCategory.filter((c) => c.name !== "분류 대기");
  if (groups.length < 3) fail("이번 달 분류가 셋보다 적습니다.");
  const biggest = readQuery(`SELECT substr(date, 6) AS day, description, spend FROM v_spending WHERE month = '${month}' ORDER BY spend DESC, occurred_at LIMIT 1`)[0] as { day: string; description: string; spend: number };
  const waiting = get<{ n: number; amount: number }>(`SELECT COUNT(*) AS n, COALESCE(SUM(spend), 0) AS amount FROM v_spending WHERE month = ? AND category_source = 'pending'`, month)!;
  const diff = thisMonth.spend - prevSame;
  script(0, {
    id: "spending", keywords: [["소비", "분석"], ["지출", "분석"], ["이번 달", "얼마"]], tools: steps("finance_overview", "query_data"),
    chart: { type: "chart", kind: "column", title: `이달과 지난달 소비 · 1~${through}일`, unit: "원", points: [
      { label: `${Number(prevMonth.slice(5))}월`, value: prevSame }, { label: `${monthNo}월`, value: thisMonth.spend },
    ] },
    summary: `지난달 같은 기간보다 **${won(Math.abs(diff))}** ${diff > 0 ? "더 썼어요" : "덜 썼어요"}. 가장 큰 지출은 ${biggest.description} ${won(biggest.spend)}이에요.`,
    facts: { spend: thisMonth.spend, prevSame, diff: Math.abs(diff), top1: groups[0].amount, top2: groups[1].amount, top3: groups[2].amount, card: overview.cardUsage.total, biggest: biggest.spend, waitingCount: waiting.n, waiting: waiting.amount, prevTotal },
    text: [
      `${monthNo}월은 ${through}일까지 **${won(thisMonth.spend)}**을 썼어요. 지난달 같은 기간(${won(prevSame)})보다 ${won(Math.abs(diff))} ${diff > 0 ? "많아요" : "적어요"}.`,
      "",
      `- 가장 많이 쓴 곳은 **${groups[0].name} ${won(groups[0].amount)}**이에요. 그다음은 ${groups[1].name} ${won(groups[1].amount)}, ${groups[2].name} ${won(groups[2].amount)} 순이에요.`,
      `- 카드로 쓴 돈은 ${won(overview.cardUsage.total)}이에요.`,
      `- 한 번에 가장 크게 쓴 건 ${md(`${month}-${biggest.day.slice(3)}`)} ${biggest.description} ${won(biggest.spend)}이에요.`,
      `- 아직 분류하지 않은 거래가 ${waiting.n}건(${won(waiting.amount)}) 있어요. 홈의 "자동 분류"를 누르면 정리돼요.`,
      "",
      `월세와 보험료, 구독료 같은 고정비는 아직 빠지기 전이라 들어 있지 않아요. 지난달 전체 소비는 ${won(prevTotal)}이었어요.`,
    ].join("\n"),
  });
}

// (2) 퇴사하면 얼마나 버티나
{
  const run = await tool<Runway>("simulate_runway");
  const months = run.months ?? fail("생존 기간이 끝없이 나옵니다.");
  if (run.assumptions.monthlyExpense !== base.avgMonthlySpend + loanPay) fail("생존 기간의 한 달 생활비가 평균 소비와 대출 상환액의 합이 아닙니다. 답변 글을 고쳐 주세요.");
  const cut = 300_000;
  const lean = (await tool<Runway>("simulate_runway", { monthlyExpense: run.assumptions.monthlyExpense - cut })).months ?? fail("줄인 생존 기간이 끝없이 나옵니다.");
  script(1, {
    id: "runway", keywords: [["퇴사"], ["몇 년", "생활"], ["얼마나", "버"]], tools: steps("finance_overview", "simulate_runway"),
    chart: { type: "chart", kind: "runway", months, assets: run.assumptions.liquidAssets, income: run.assumptions.monthlyIncome,
      expense: run.assumptions.monthlyExpense, rate: run.assumptions.annualRealReturn, comparison: { cut, months: lean } },
    summary: `최근 석 달(${span}) 평균 소비에 대출 상환액을 더해 계산했어요.`,
    facts: { months, leanMonths: lean, liquid: run.assumptions.liquidAssets, cash: base.cash, investments: base.investments, spend: base.avgMonthlySpend, loanPayment: loanPay, expense: run.assumptions.monthlyExpense, cut },
    text: [
      `지금 퇴사하면 약 **${duration(months)}** 동안 생활할 수 있어요.`,
      "",
      `- 바로 쓸 수 있는 돈은 ${won(run.assumptions.liquidAssets)}이에요. 현금 ${won(base.cash)}에 투자 ${won(base.investments)}을 더했어요.`,
      `- 한 달 생활비는 ${won(run.assumptions.monthlyExpense)}으로 잡았어요. 최근 세 달(${span}) 평균 소비${loanPay ? ` ${won(base.avgMonthlySpend)}에 대출 상환액 ${won(loanPay)}을 더했어요` : "예요"}.`,
      `- 생활비를 한 달에 ${wonShort(cut)} 줄이면 ${duration(lean)}로 늘어요.`,
      "",
      `가정: 퇴사 뒤 소득은 없고, 남은 돈은 물가를 뺀 수익률 연 ${pct(run.assumptions.annualRealReturn)}로 불어난다고 봤어요. 세금과 건강보험료가 달라지는 것은 넣지 않았어요.`,
    ].join("\n"),
  });
}

// (3) 3년 안에 15억 아파트, (5) 추가 소득
const PRICE = 1_500_000_000, YEARS = 3;
const home = await tool<Home>("simulate_home_purchase", { price: PRICE, years: YEARS });
if (home.feasible) fail("15억 아파트가 바로 살 수 있는 것으로 나옵니다. 답변 글을 고쳐 주세요.");
/** 같은 조건으로 3년 뒤 살 수 있는 가장 비싼 집값 (100만원 단위). 살 수 있는지는 같은 도구로 확인한다. */
async function affordable(extraSaving = 0) {
  let low = 0, high = PRICE;
  while (high - low > 1_000_000) {
    const mid = Math.round((low + high) / 2_000_000) * 1_000_000;
    if ((await tool<Home>("simulate_home_purchase", { price: mid, years: YEARS, monthlySaving: home.assumptions.monthlySaving + extraSaving })).feasible) low = mid; else high = mid;
  }
  return low;
}
const transfers = readQuery(`SELECT description, -amount AS amount FROM v_txn WHERE category_id = 'transfer.saving' AND amount < 0 AND month = '${monthsBefore(month, 1)}' ORDER BY amount DESC`) as { description: string; amount: number }[];
const saving = transfers.find((t) => t.description === "모으기")?.amount ?? fail("모으기 이체가 없습니다.");
const investing = transfers.find((t) => t.description === "증권 입금")?.amount ?? fail("증권 입금이 없습니다.");
const treats = Math.round(scalar(`SELECT COALESCE(SUM(spend), 0) FROM v_spending WHERE category IN ('배달', '카페·간식') AND month IN (${lastMonths.map((m) => `'${m}'`).join(", ")})`) / lastMonths.length);
const treatCut = Math.round((treats * 0.3) / 10_000) * 10_000;
const SIDE = 500_000;
const reachable = await affordable();
let goal: DemoGoal;
{
  const a = home.assumptions;
  const saved = await tool<{ id: string }>("save_goal", {
    title: "3년 안에 15억 아파트", targetAmount: home.equityNeeded, targetDate: `${Number(ledger.today().slice(0, 4)) + YEARS}${ledger.today().slice(4)}`, monthlySaving: a.monthlySaving,
    note: `집값 ${wonShort(PRICE)}, 대출 한도 ${wonShort(home.maxLoan)} 기준의 자기자본 목표`,
    plan: [
      { title: "모으기 자동이체 유지", type: "save", monthlyAmount: saving, status: "doing", detail: "매달 저축 통장으로" },
      { title: "증권 계좌 적립", type: "invest", monthlyAmount: investing, status: "doing", detail: "매달 지수 ETF" },
      { title: "배달·카페 지출 줄이기", type: "spend", monthlyAmount: treatCut, status: "todo", detail: `최근 세 달 평균 ${wonShort(treats)}의 30%` },
      { title: "추가 소득 만들기", type: "income", monthlyAmount: SIDE, status: "todo", detail: "주말 외주나 강의부터" },
      { title: "주택담보대출", type: "loan", status: "todo", detail: `한도 약 ${wonShort(home.maxLoan)} (${home.loanLimitedBy.split("(")[0]} 기준)` },
    ],
  });
  goal = (await api<DemoGoal[]>("/goals")).find((g) => g.id === saved.id) ?? fail("저장한 목표가 조회되지 않습니다.");
  // 목표는 답변을 받은 뒤에 생기는 것으로 보여 주려고, 처음 화면에서는 뺀다.
  await api(`/goals/${saved.id}`, "DELETE");
  script(2, {
    id: "home", keywords: [["아파트"], ["집", "사고"], ["내 집"]], tools: steps("finance_overview", "get_profile", "simulate_home_purchase", "save_goal"), effect: "save_goal",
    chart: { type: "chart", kind: "compare", title: `${YEARS}년 뒤 주택 구입 자금`, unit: "원", points: [
      { label: "필요한 내 돈", value: home.equityNeeded }, { label: "예상 보유액", value: home.projectedEquity },
    ] },
    summary: `지금 속도로는 **${wonShort(home.equityGap)}** 모자라요. 대출 한도는 예시이며 실제 금액은 금융사 심사에 따라 달라져요.`,
    facts: { price: PRICE, gap: home.equityGap, maxLoan: home.maxLoan, equityNeeded: home.equityNeeded, networth: a.currentAssets, monthlySaving: a.monthlySaving, projected: home.projectedEquity, required: home.requiredMonthlySaving, additional: home.additionalMonthlySavingNeeded, reachable, annualIncome: a.annualIncome, loanPayment: loanPay },
    text: [
      `지금 속도로는 ${YEARS}년 안에 ${wonShort(PRICE)} 아파트를 사기 어려워요. 내 돈이 **${wonShort(home.equityGap)}** 모자라요.`,
      "",
      `- 대출은 최대 ${wonShort(home.maxLoan)}까지 나와요. ${home.loanLimitedBy} 기준에 먼저 걸려요.`,
      `- 그래서 내 돈이 ${wonShort(home.equityNeeded)} 필요해요. 집값에 취득세·중개비 ${pct(a.closingCostRate)}를 더하고 대출을 뺀 금액이에요.`,
      `- 지금 순자산 ${wonShort(a.currentAssets)}에 매달 ${wonShort(a.monthlySaving)}씩 모으면 ${YEARS}년 뒤 ${wonShort(home.projectedEquity)}이 돼요.`,
      `- ${YEARS}년 안에 맞추려면 매달 ${wonShort(home.requiredMonthlySaving)}을 모아야 해요.`,
      "",
      `같은 속도로 ${YEARS}년 뒤에 살 수 있는 집값은 약 **${wonShort(reachable)}**이에요. ${wonShort(PRICE)}을 목표로 두려면 기간을 늘리거나 소득을 키워야 해요.`,
      "",
      "목표와 단계별 계획을 저장했어요. 홈에서 진행 상황을 볼 수 있어요.",
      "",
      `가정: 연소득 ${wonShort(a.annualIncome)}(${a.annualIncome === profile.annualIncome ? "알려 주신 세전 연소득" : "최근 세 달 평균 월소득의 12배"}), LTV ${pct(a.ltv)}, DSR ${pct(a.dsrLimit)}, 금리 ${pct(a.loanRate)}(한도 심사는 ${pct(a.stressRate)}), ${a.loanYears}년 원리금균등, 물가를 뺀 수익률 연 ${pct(a.annualRealReturn)}.${loanPay ? ` 지금 갚는 대출(월 ${won(loanPay)})은 모을 돈과 대출 한도에서 먼저 뺐어요.` : ""} 집값이 오르는 것은 넣지 않았고, 실제 한도는 은행 심사에서 달라져요.`,
    ].join("\n"),
  });
}

// (4) 매달 100만원 투자
{
  const TARGET = 1_000_000, MILESTONE = 100_000_000;
  const surplus = base.avgMonthlyIncome - base.avgMonthlySpend;
  const free = surplus - saving - investing;
  const more = TARGET - investing;
  if (more <= 0 || free < more) fail("남는 돈으로 100만원 투자가 되지 않습니다. 답변 글을 고쳐 주세요.");
  const pace = async (monthly: number) => (await tool<Goal>("simulate_goal", { targetAmount: MILESTONE, months: 60, currentAssets: base.investments, monthlySaving: monthly })).monthsAtCurrentPace ?? fail("1억에 닿지 않습니다.");
  const fast = await pace(TARGET), slow = await pace(investing);
  script(3, {
    id: "invest", keywords: [["투자", "100만"], ["매달", "투자"], ["저축", "계획"]], tools: steps("finance_overview", "query_data", "simulate_goal"),
    chart: { type: "chart", kind: "column", title: "매달 투자하는 금액", unit: "원", points: [
      { label: "현재", value: investing }, { label: "목표", value: TARGET },
    ] },
    summary: `지금보다 월 **${wonShort(more)}** 더 투자하면 월 ${won(free - more)}이 남는다는 추정이에요.`,
    facts: { target: TARGET, investing, more, income: base.avgMonthlyIncome, spend: base.avgMonthlySpend, surplus, saving, free, leftover: free - more, investments: base.investments, fastMonths: fast, slowMonths: slow },
    text: [
      `지금 흐름이면 생활비를 줄이지 않아도 매달 ${wonShort(TARGET)} 투자가 돼요. 증권 계좌로 보내는 돈을 ${wonShort(investing)}에서 **${wonShort(TARGET)}**으로 늘리면 돼요.`,
      "",
      `- 최근 세 달(${span}) 평균으로 ${won(base.avgMonthlyIncome)}이 들어오고 ${won(base.avgMonthlySpend)}을 써서, 한 달에 ${won(surplus)}이 남아요.`,
      `- 그중 모으기로 ${wonShort(saving)}, 증권 계좌로 ${wonShort(investing)}이 나가고 ${won(free)}은 입출금 통장에 그대로 쌓여요.`,
      `- 쌓이는 돈에서 ${wonShort(more)}을 더 보내도 통장에는 매달 ${won(free - more)}이 남아요.`,
      `- 매달 ${wonShort(TARGET)}이면 투자 자산이 ${wonShort(MILESTONE)}에 닿기까지 ${duration(fast)}, 지금처럼 ${wonShort(investing)}이면 ${duration(slow)}이 걸려요.`,
      "",
      `가정: 지금 투자 자산 ${won(base.investments)}에서 시작하고, 물가를 뺀 수익률을 연 3%로 봤어요. 수익률은 보장되지 않아요. 월급날 다음 날로 자동이체를 걸어 두면 잊지 않고 이어 갈 수 있어요.`,
    ].join("\n"),
  });
}

// (5) 추가 소득
{
  const withSide = await affordable(SIDE), withDouble = await affordable(SIDE * 2);
  script(4, {
    id: "income", keywords: [["부업"], ["추가", "소득"], ["소득", "늘"]], tools: steps("list_goals", "get_profile", "simulate_home_purchase"),
    chart: { type: "chart", kind: "compare", title: `추가 소득별 ${YEARS}년 뒤 살 수 있는 집값`, unit: "원", points: [
      { label: "현재", value: reachable }, { label: `월 ${wonShort(SIDE)} 추가`, value: withSide }, { label: `월 ${wonShort(SIDE * 2)} 추가`, value: withDouble },
    ] },
    summary: `목표까지 매달 **${wonShort(home.additionalMonthlySavingNeeded)}**이 더 필요해요. 추가 소득을 전액 모으는 경우를 비교했어요.`,
    facts: { additional: home.additionalMonthlySavingNeeded, reachable, side: SIDE, withSide, withDouble },
    text: [
      `${YEARS}년 안에 ${wonShort(PRICE)} 아파트를 사려면 지금보다 매달 **${wonShort(home.additionalMonthlySavingNeeded)}**이 더 필요해요. 부업만으로 채우기는 어려운 금액이라, 부업은 살 수 있는 집값을 올리는 데 쓰는 편이 맞아요.`,
      "",
      "| 추가 소득 | 3년 뒤 살 수 있는 집값 |",
      "| --- | --- |",
      `| 없음 | ${wonShort(reachable)} |`,
      `| 월 ${wonShort(SIDE)} | ${wonShort(withSide)} |`,
      `| 월 ${wonShort(SIDE * 2)} | ${wonShort(withDouble)} |`,
      "",
      "직업과 역량을 아직 몰라서, 직장인이 시작하기 쉬운 것부터 적었어요.",
      "",
      "1. 본업 기술로 하는 외주: 주말 하루를 씁니다. 첫 주에는 한 일을 한 장으로 정리해 외주 플랫폼 한 곳에 올려요.",
      "2. 강의나 멘토링: 주 2회 저녁을 씁니다. 첫 주에는 가르칠 주제 하나를 정하고 소개 글을 써요.",
      "3. 작은 앱이나 서비스 만들기: 돈이 되기까지 오래 걸리지만 시간이 묶이지 않아요. 첫 주에는 내가 겪는 불편 하나를 골라 화면 한 장을 그려요.",
      "",
      "하는 일과 쓸 수 있는 시간을 알려 주시면 더 좁혀 드릴게요. 추가 소득은 세금을 뺀 금액으로 봤고, 수익은 보장되지 않아요.",
    ].join("\n"),
  });
}
// (6) 돈이 필요할 때
// 실제 앱은 웹 조사로 지금 나와 있는 상품과 금리를 찾아 후보로 넘긴다. 정적 데모는 웹을 볼 수 없으므로
// 아래 예시 후보를 쓴다. 실제 상품이나 지금의 시장 금리가 아니며, 출처 칸과 답변 글에 예시라고 적는다.
const NEED = 30_000_000, TERM = 36;
const EXAMPLE = { title: "데모용 예시 금리 (실제 상품 아님)", url: "", asOf: ledger.today() };
const LOAN_EXAMPLES: Candidate[] = [
  { name: "예시 은행 예·적금 담보대출", kind: "deposit_secured", lenderTier: "bank", rateMin: 0.042, rateMax: 0.047, termMonths: TERM, repayment: "interestOnly", collateralRatio: 0.95, source: EXAMPLE },
  { name: "예시 보험사 보험계약대출", kind: "insurance_policy", lenderTier: "insurer", rateMin: 0.048, rateMax: 0.065, termMonths: TERM, repayment: "interestOnly", collateralRatio: 0.8, source: EXAMPLE },
  { name: "예시 은행 직장인 신용대출", kind: "bank_credit", lenderTier: "bank", rateMin: 0.051, rateMax: 0.069, termMonths: TERM, repayment: "amortizing", source: EXAMPLE },
  { name: "예시 은행 마이너스통장", kind: "overdraft", lenderTier: "bank", rateMin: 0.056, rateMax: 0.074, maxAmount: 10_000_000, termMonths: TERM, repayment: "interestOnly", source: EXAMPLE },
  // 비교용: 전부 카드론으로 빌리면 이자가 얼마나 되는지 보여 준다.
  { name: "예시 카드사 카드론", kind: "card_loan", lenderTier: "card", rateMin: 0.125, rateMax: 0.179, termMonths: TERM, repayment: "amortizing", source: EXAMPLE },
];
{
  type Plan = ReturnType<typeof planBorrowing>;
  type Snapshot = { collateral: { deposits: { name: string; balance: number }[]; depositBalance: number | null; insuranceSurrenderValue: number | null }; missing: string[] };
  type Borrowing = Pick<Plan, "debtService" | "dsr" | "route" | "candidates" | "rules"> & { inputs: { annualIncome: number | null; creditScore: number | null } };
  const snapshot = await tool<Snapshot>("borrowing_snapshot");
  if (snapshot.missing.length) fail(`대출 계산에 모자란 값이 있습니다: ${snapshot.missing.join(" / ")}`);
  const plan = await tool<Borrowing>("simulate_borrowing", { amount: NEED, candidates: LOAN_EXAMPLES });
  const { route, debtService: debt } = plan;
  const path = route.steps;
  const deposit = snapshot.collateral.depositBalance ?? fail("담보로 쓸 예·적금이 없습니다."), insurance = snapshot.collateral.insuranceSurrenderValue ?? fail("보험 해지환급금이 없습니다.");
  const example = (kind: Candidate["kind"]) => LOAN_EXAMPLES.find((c) => c.kind === kind) ?? fail(`예시 후보에 ${kind}가 없습니다.`);
  const unused = plan.candidates.filter((c) => !path.some((s) => s.name === c.name));
  const card = unused.find((c) => c.kind === "card_loan") ?? fail("카드론이 경로에 들어갔습니다. 답변 글을 고쳐 주세요.");
  const cap = plan.rules.find((r) => r.key === "dsrCapBank") ?? fail("은행 DSR 한도 규칙이 없습니다.");
  const interestOnly = path.filter((s) => s.repayment === "interestOnly");
  const dsrBefore = debt.dsr ?? fail("연소득을 몰라 DSR이 계산되지 않았습니다."), dsrAfter = route.dsrAfter ?? fail("받은 뒤의 DSR이 계산되지 않았습니다.");
  const cardInterest = card.totalInterest ?? fail("카드론의 이자가 계산되지 않았습니다.");
  // 아래 글은 필요한 금액이 모두 채워지고, 예·적금 담보대출과 보험계약대출이 이자만 내는 방식으로 경로에 들어가는 경우에 맞춰 썼다.
  // 예시나 원장이 바뀌어 달라지면 여기서 멈추므로, 그때 글도 함께 고친다.
  if (route.uncovered || path.length < 2 || !interestOnly.length || route.atMaturity.min !== route.atMaturity.max || card.usableAmount !== NEED
    || plan.inputs.annualIncome !== profile.annualIncome || plan.inputs.creditScore !== profile.creditScore
    || !path.some((s) => s.kind === "deposit_secured") || !path.some((s) => s.kind === "insurance_policy")) {
    fail("대출 경로가 답변 글의 전제와 다릅니다. 답변 글을 고쳐 주세요.");
  }
  const years = duration(TERM);
  const rate = (r: { min: number; max: number }) => `연 ${pct(r.min)}~${pct(r.max)}`;
  const range = (r: { min: number; max: number }) => (r.min === r.max ? won(r.min) : `${won(r.min)}~${won(r.max)}`);
  script(5, {
    id: "borrow", keywords: [["빌리"], ["대출"], ["돈", "필요"]],
    tools: [
      step("borrowing_snapshot"),
      step("web_search", { engine: "naver", query: "직장인 신용대출 금리 비교공시" }),
      // 실제 앱은 검색 결과에 나온 공시 페이지를 읽는다. 데모는 아무 곳도 읽지 않으므로 예시용 주소의 이름을 보여 준다.
      step("web_read", { url: "https://example.com/" }),
      step("simulate_borrowing"),
    ],
    chart: { type: "chart", kind: "bar", title: "대출 경로별 금액 · 예시", unit: "원", points: path.map(s => ({ label: s.kindLabel, value: s.amount })) },
    summary: `예시 금리로 계산한 월 상환액은 **${range(route.monthlyPayment)}**이에요. 만기에 원금 ${wonShort(route.atMaturity.max)}을 갚아야 해요. 실제 금리와 한도는 금융사 심사에 따라 달라져요.`,
    facts: {
      need: NEED, covered: route.covered,
      ...Object.fromEntries(path.flatMap((s) => [[`amount${s.order}`, s.amount], [`payMin${s.order}`, s.monthlyPayment.min], [`payMax${s.order}`, s.monthlyPayment.max]])),
      monthlyMin: route.monthlyPayment.min, monthlyMax: route.monthlyPayment.max, interestMin: route.totalInterest.min, interestMax: route.totalInterest.max, atMaturity: route.atMaturity.max,
      existingPayment: debt.monthlyRepayment, dsrBefore, dsrAfter, dsrCap: plan.dsr.capBank,
      cardInterestMin: cardInterest.min, cardInterestMax: cardInterest.max,
      annualIncome: profile.annualIncome, creditScore: profile.creditScore, deposit, insurance,
    },
    text: [
      `${wonShort(NEED)}은 **${path.map((s) => s.kindLabel).join(" → ")}** 순서로 빌리는 것이 계산상 비용이 가장 낮아요.`,
      "",
      ...path.map((s) => `${s.order}. ${s.kindLabel} **${wonShort(s.amount)}**: ${rate(s.rate)}, ${s.repayment === "amortizing" ? `${years} 원리금균등으로 매달` : "매달 이자만"} ${range(s.monthlyPayment)}`),
      "",
      `- 매달 내는 돈은 모두 ${range(route.monthlyPayment)}, ${years} 동안의 이자는 ${range(route.totalInterest)}이에요.`,
      `- ${interestOnly.map((s) => s.kindLabel).join("과 ")}은 이자만 내다가 ${years} 뒤 원금 ${wonShort(route.atMaturity.max)}을 한꺼번에 갚아야 해요.`,
      `- 지금 갚는 대출(월 ${won(debt.monthlyRepayment)})까지 더한 DSR은 ${pct(dsrBefore)}에서 ${pct(dsrAfter)}로 올라요. 은행 한도는 ${pct(plan.dsr.capBank)}예요(${cap.asOf}에 확인한 값).`,
      `- ${unused.map((c) => `${c.kindLabel}(${rate(c.rate)})`).join("과 ")}은 금리가 더 높아 넣지 않았어요. ${card.kindLabel}으로 전부 빌리면 이자가 ${range(cardInterest)}으로 늘고, 신용점수에도 불리할 수 있어요.`,
      "",
      `가정: 세전 연소득 ${wonShort(profile.annualIncome)}, 신용점수 ${profile.creditScore}점, ${profile.employmentType}(알려 주신 값). ${snapshot.collateral.deposits.map((d) => d.name).join("·")} 통장 ${wonShort(deposit)}의 ${pct(example("deposit_secured").collateralRatio ?? 1)}, 보험 해지환급금 ${wonShort(insurance)}의 ${pct(example("insurance_policy").collateralRatio ?? 1)}까지 빌릴 수 있고 모두 ${years} 동안 쓴다고 봤어요.`,
      "",
      "이 데모는 실제로 웹을 찾아보지 않아요. 위 금리와 담보 비율은 **데모용 예시**이고, 설치한 앱은 지금 금리를 웹에서 찾아 출처와 기준일을 함께 적어요.",
      "",
      "실제 금리와 한도는 각 금융사의 심사로 정해지니, 받기 전에 금융사 앱에서 중도상환수수료와 함께 직접 확인하세요. 이 답은 금융 자문이 아니고, open-toss는 대출을 신청하지 않아요.",
    ].join("\n"),
  });
}
// 영상과 동일하게 부대비용을 제외한 가상 예산을 쓴다. 2026년 11월 다산동 전용 약 60㎡ 거래 사례.
{
  const cash = 185_000_000, loan = 300_000_000, monthly = 1_500_000;
  const budget = cash + loan;
  const trades = [
    { name: "다산한신휴플러스", day: 4, price: 515_000_000 },
    { name: "롯데낙천대", day: 6, price: 594_000_000 },
    { name: "한화꿈에그린", day: 20, price: 725_000_000 },
  ].sort((a, b) => a.price - b.price);
  const nearest = trades[0], gap = nearest.price - budget, months = Math.ceil(gap / monthly);
  const question = APARTMENT_QUESTION[1];
  questions.unshift(question);
  const summary = `**${nearest.name}**가 예시 예산 ${wonShort(budget)}에 가장 가까워요. 매달 ${wonShort(monthly)}씩 모으면 **${duration(months)}** 뒤에 부족한 ${wonShort(gap)}을 채워요.`;
  scripts.unshift({
    id: "namyangju", question, keywords: [["남양주"], ["다산동"]], tools: steps("real_estate_trades", "simulate_home_financing"),
    facts: { cash, loan, monthly, budget, gap, months, price: nearest.price },
    chart: { type: "chart", kind: "line", unit: "원", title: `${nearest.name} · 남은 부족액`,
      points: [0, 6, 12, months].map(m => ({ label: m ? `${m}개월 뒤` : "지금", value: Math.max(0, gap - m * monthly) })) },
    cards: trades.map(({ name, day, price }) => ({
      title: name, subtitle: `매매 ${wonShort(price)}`, site: "자리톡",
      url: "#:~:text=" + encodeURIComponent(name),
      points: ["다산동 · 전용 약 60㎡", `2026년 11월 ${day}일 거래`, `추가 자금 ${wonShort(price - budget)} 필요`],
    })),
    summary,
    text: [
      summary, "",
      `- 부대비용을 뺀 예시 자금 ${wonShort(cash)}에 대출 ${wonShort(loan)}을 더해 예산을 ${wonShort(budget)}으로 잡았어요.`,
      `- 거래가 ${wonShort(nearest.price)}에서 예산을 빼면 ${wonShort(gap)}이 모자라요.`,
      `- 집값과 대출액은 그대로 두고 저축 이자는 제외했어요. 이 대출액은 계산을 위한 가정이고 실제 한도는 심사에 따라 달라져요.`,
      "", "영상 속 가상의 가구를 기준으로 한 계산입니다. 단지 그림은 AI로 만든 예시이고 거래가는 과거 계약 금액입니다.",
    ].join("\n"),
  });
}
if (scripts.length !== questions.length) fail("답변이 준비되지 않은 추천 질문이 있습니다.");
const fallback = [
  "이 화면은 설치 없이 보는 데모라서, 준비된 질문에만 답할 수 있어요.",
  "",
  ...questions.map((q) => `- ${q}`),
  "",
  "설치하면 내 데이터로 무엇이든 물어볼 수 있어요.",
].join("\n");
// 질문 카드 보기: "질문 카드 보여 줘"라고 적으면, 설치한 앱에서 에이전트가 대출 여건을 물을 때와 같은 카드가 나온다.
// 금액 입력, 고르기, 숫자 입력, 여러 개 고르기를 하나씩 담았다. 질문은 실제 도구와 같은 검사(parseAsk)를 거친다.
const ask: DemoFixtures["demo"]["ask"] = {
  keywords: [["질문카드"]],
  ...parseAsk({
    note: "설치한 앱에서는 에이전트가 모르는 것을 이렇게 물어요. 데모라서 답은 저장되지 않아요.",
    questions: [
      { header: "연소득", question: "세전 연소득이 얼마인가요?", input: { kind: "amount", placeholder: "예: 6,200" } },
      { header: "고용 형태", question: "지금 어떻게 일하고 계세요?", options: [{ label: "정규직" }, { label: "계약직" }, { label: "프리랜서·자영업" }, { label: "무직" }] },
      { header: "신용점수", question: "신용점수는 몇 점인가요?", input: { kind: "number", unit: "점", placeholder: "예: 870" } },
      { header: "담보", question: "담보로 쓸 수 있는 것을 모두 골라 주세요.", multiSelect: true, input: false, options: [
        { label: "청약통장", description: "넣어 둔 금액 안에서 빌려요" },
        { label: "보험", description: "해지환급금이 있는 보험" },
        { label: "집", description: "내 이름으로 된 집" },
      ] },
    ],
  }),
  text: "위 질문에 답해 주시면 이어서 계산할게요.",
};

// ── 4. 화면이 부르는 조회 경로를 그대로 모은다 ────────────────────────────
type State = DemoFixtures["state"];
const final = await api<DemoOverview>("/overview");
const state = await api<State & { externalMcp: unknown }>("/state");
// 거래는 계좌와 달마다 나눠 받아 모두 모은다 (한 번에 300건까지만 준다). 어느 계좌 것인지도 붙여 둔다.
const txnMonths = (readQuery("SELECT DISTINCT month FROM v_txn ORDER BY month") as { month: string }[]).map((r) => r.month);
const transactions: DemoTxn[] = [];
for (const account of final.accounts) {
  for (const m of txnMonths) {
    const rows = await api<DemoTxn[]>(`/transactions?account=${account.id}&month=${m}&limit=300`);
    if (rows.length >= 300) fail(`${account.name}의 ${m} 거래가 300건을 넘습니다.`);
    transactions.push(...rows.map((t) => ({ ...t, account_id: account.id, account_kind: account.kind })));
  }
}
transactions.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
if (transactions.length !== final.txnCount) fail(`거래 ${final.txnCount}건 중 ${transactions.length}건만 모았습니다.`);
const cards: Record<string, DemoCardUsage> = {};
for (const m of txnMonths) cards[m] = await api<DemoCardUsage>(`/cards?month=${m}`);
const dashboards = await api<DemoFixtures["dashboards"]>("/dashboards");
// 기본 미니앱은 보드에 한 번씩 더해 그 화면을 받아 두고 다시 지운다. 데모의 "미니앱 추가"는 이것을 복사해 보여 준다.
const apps: Record<string, DemoBoard> = {};
for (const t of APP_CATALOG) {
  const { id } = boards.addFromCatalog(t.template);
  apps[t.template] = await api<DemoBoard>(`/dashboards/${id}`);
  await api(`/dashboards/${id}`, "DELETE");
  if (apps[t.template].widgets.some((w) => w.error)) fail(`기본 미니앱 "${t.title}"의 조회가 실패했습니다.`);
}
const fixtures: DemoFixtures = {
  today: ledger.today(),
  session: { role: "owner", device: null, mode: "demo" },
  state: {
    ...state,
    // 수집 상태는 이 컴퓨터에 인증서가 있는지에 따라 달라지므로 데모의 값으로 고정한다. 외부 AI 주소에는 토큰이 들어 있어 뺀다.
    collect: { state: "idle", configured: false, startedAt: null, finishedAt: null, summary: null, error: null, nextAt: null },
    externalMcp: null,
  },
  overview: final,
  categories: await api("/categories"),
  transactions,
  cards,
  goals: await api("/goals"),
  dashboards,
  boards: Object.fromEntries(await Promise.all(dashboards.map(async (d) => [d.id, await api<DemoBoard>(`/dashboards/${d.id}`)] as const))),
  apps,
  alerts: await api("/alerts"),
  notifications: await api("/notifications"),
  routines: await api("/routines"),
  runs: await api("/runs"),
  sessions: await api("/sessions"),
  // 폰 연결과 자동 실행은 이 컴퓨터의 네트워크·설정을 드러내므로 묻지 않고 꺼진 상태로 둔다.
  phone: { access: false, hostPinned: false, tailscale: false, endpoints: [], devices: [], offer: null },
  autostart: { supported: false, enabled: false, managed: false },
  demo: { classify: held, goal, scripts, profile, borrowing: { amount: NEED, candidates: LOAN_EXAMPLES }, fallback, ask },
};
const session = await api<DemoFixtures["session"]>("/session");
if (session.role !== "owner" || session.mode !== "demo" || state.mode !== "demo") fail("데모 서버가 아닙니다.");
if (dashboardIds.some((id) => !fixtures.boards[id])) fail("만든 대시보드가 조회되지 않습니다.");
if (fixtures.goals.length || fixtures.sessions.length) fail("처음 화면에 목표나 대화가 남아 있습니다.");

// ── 5. 번호를 읽기 쉬운 것으로 바꾸고, 이 컴퓨터에만 맞는 값이 없는지 확인한다 ──
// 원래 번호는 해시나 난수라 만들 때마다 달라지고 긴 숫자열처럼 보인다. 종류별로 1번부터 다시 매긴다.
let json = JSON.stringify(fixtures);
const ids = [...new Set(json.match(/\b[a-z]+_[0-9a-f]{12}\b/g) ?? [])];
const counters = new Map<string, number>();
for (const id of ids) {
  const prefix = id.slice(0, id.indexOf("_"));
  counters.set(prefix, (counters.get(prefix) ?? 0) + 1);
  json = json.replaceAll(id, `${prefix}_${counters.get(prefix)}`);
}
const leaks: [string, boolean][] = [
  ["접속 토큰", json.includes(settings().token)],
  ["데이터 폴더 경로", json.includes(DATA) || json.includes(tmpdir())],
  ["홈 폴더 경로", json.includes(homedir())],
  ["저장소 경로", json.includes(ROOT)],
  ["서버 주소", json.includes("127.0.0.1") || json.includes("localhost")],
];
for (const [what, found] of leaks) if (found) fail(`${what}가 들어 있습니다.`);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(JSON.parse(json), null, 1)}\n`);
process.stdout.write(`정적 데모 데이터: 거래 ${transactions.length}건, 준비된 답변 ${scripts.length}개\n`);
process.exit(0);

function monthsBefore(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  return new RealDate(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7);
}
function md(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}
