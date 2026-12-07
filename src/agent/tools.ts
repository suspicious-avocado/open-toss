// open-toss의 도구 전체. 이 목록 하나가 MCP 서버로 노출되어
// 앱 안의 Claude·Codex 에이전트와 외부 AI(ChatGPT, Claude 앱 등)가 같은 도구를 쓴다.
import { z } from "zod";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readQuery, SCHEMA_DOC, run, now, newId, all } from "../core/db.ts";
import * as ledger from "../core/ledger.ts";
import * as boards from "../core/boards.ts";
import * as sim from "../core/simulate.ts";
import { device } from "../device/index.ts";
import { checkTap, checkType, isAuthScreen } from "../device/guard.ts";
import { center, renderScreen, type Screen } from "../device/types.ts";
import { sleep } from "../device/adb.ts";
import { settings } from "../server/settings.ts";

export type UiEvent =
  | { type: "approval"; approvalId: string }
  | { type: "dashboard"; dashboardId: string; title: string }
  | { type: "data_changed" };

export type ToolContext = { sessionId: string | null; engine: string; emit: (e: UiEvent) => void };
type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export type ToolDef = {
  name: string;
  description: string;
  schema: z.ZodRawShape;
  readOnly: boolean;
  handler: (args: any, ctx: ToolContext) => Promise<unknown | { content: Content[] }>;
};

const tools: ToolDef[] = [];
const tool = <S extends z.ZodRawShape>(
  name: string, description: string, schema: S, readOnly: boolean,
  handler: (args: z.infer<z.ZodObject<S>>, ctx: ToolContext) => Promise<unknown>,
) => tools.push({ name, description, schema, readOnly, handler });

// ── 데이터 조회 ───────────────────────────────────────────────────────────
tool("finance_overview", "현재 재무 요약: 순자산, 계좌 잔액, 보유종목, 대출, 최근 6개월 소비·소득, 이번 달 분류별 소비, 마지막 수집 시각. 재무 질문에는 먼저 이것을 본다.", {}, true,
  async () => ledger.overview());

tool("describe_data", "저장된 데이터의 구조(테이블·뷰·관계)와 분류 트리를 돌려준다. query_data로 SQL을 쓰기 전에 본다.", {}, true,
  async () => ({ schema: SCHEMA_DOC, categories: ledger.categories().map((c) => ({ id: c.id, parent: c.parentId, name: c.name, kind: c.kind })) }));

tool("query_data", "읽기 전용 SQL(SELECT/WITH 한 문장)로 금융 데이터를 조회한다. 소비 분석은 v_spending, 전체 거래는 v_txn 뷰를 쓴다. 최대 500행.",
  { sql: z.string().describe("SQLite SELECT 문") }, true,
  async ({ sql }) => {
    const rows = readQuery(sql);
    return { rowCount: rows.length, rows };
  });

tool("get_profile", "사용자가 알려 준 개인 정보(나이, 직업, 월소득, 역량 등)와 실제 데이터에서 계산한 평균 월소비·월소득을 돌려준다. 시뮬레이션 입력의 기본값으로 쓴다.", {}, true,
  async () => ledger.financialBaseline());

tool("set_profile", "사용자가 말해 준 개인 정보를 기억한다. 예: age=34, job=백엔드 개발자, annual_income=62000000, skills=React·데이터분석, pension_monthly=1200000. 추정값은 저장하지 않는다.",
  { facts: z.array(z.object({ key: z.string(), value: z.string() })).min(1) }, false,
  async ({ facts }) => {
    for (const f of facts) {
      run(`INSERT INTO profile_fact (key, value, source, updated_at) VALUES (?, ?, 'user', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, f.key, f.value, now());
    }
    return { saved: facts.length };
  });

// ── 수집 (폰에서 읽은 내용을 온톨로지에 적재) ────────────────────────────
tool("save_accounts", "토스 화면에서 읽은 계좌 목록과 잔액을 저장한다. 돌려주는 id를 save_transactions·save_holdings에 쓴다.",
  { accounts: z.array(z.object({
      institution: z.string().optional().describe("기본값 '토스'"), kind: z.enum(["bank", "savings", "securities"]),
      name: z.string(), numberTail: z.string().optional().describe("계좌번호 끝 4자리만"),
      balance: z.number().describe("원 단위 잔액. 증권 계좌는 주문가능 예수금"),
    })).min(1) }, false,
  async ({ accounts }, ctx) => {
    const saved = ledger.upsertAccounts(accounts);
    ctx.emit({ type: "data_changed" });
    return { saved };
  });

tool("save_transactions", "토스 화면에서 읽은 거래내역을 저장한다. 같은 거래는 중복 저장되지 않으므로 겹치는 구간을 다시 보내도 된다. 화면에 보이는 그대로 옮기고 지어내지 않는다.",
  { accountId: z.string(), transactions: z.array(z.object({
      occurredAt: z.string().describe("YYYY-MM-DD HH:MM (한국 시각)"), amount: z.number().describe("출금은 음수, 입금은 양수 (원)"),
      description: z.string().describe("적요/가맹점명 원문"), counterparty: z.string().optional(), balanceAfter: z.number().optional(),
    })).min(1) }, false,
  async ({ accountId, transactions }, ctx) => {
    const res = ledger.upsertTransactions(accountId, transactions);
    ctx.emit({ type: "data_changed" });
    return res;
  });

tool("save_holdings", "증권 계좌의 보유종목 전체를 저장한다 (그 계좌의 기존 보유종목을 교체).",
  { accountId: z.string(), holdings: z.array(z.object({
      symbol: z.string().optional(), name: z.string(), quantity: z.number(), avgPrice: z.number().optional(),
      currentPrice: z.number().optional(), value: z.number().describe("평가금액 (원)"), currency: z.string().optional(),
    })) }, false,
  async ({ accountId, holdings }, ctx) => {
    const res = ledger.replaceHoldings(accountId, holdings);
    ctx.emit({ type: "data_changed" });
    return res;
  });

tool("save_loans", "대출 잔액·금리·월 상환액을 저장한다.",
  { loans: z.array(z.object({ institution: z.string().optional(), name: z.string(), balance: z.number(), rate: z.number().optional().describe("연이율, 0.045 = 4.5%"), monthlyPayment: z.number().optional() })).min(1) }, false,
  async ({ loans }, ctx) => {
    const res = ledger.upsertLoans(loans);
    ctx.emit({ type: "data_changed" });
    return res;
  });

tool("finish_sync", "수집을 마칠 때 한 번 호출한다. 순자산 스냅샷을 남기고, 목표 진행 기록과 알림 조건을 다시 평가한다.",
  { summary: z.string().describe("무엇을 몇 건 가져왔는지 한 줄 요약") }, false,
  async ({ summary }, ctx) => {
    const networth = ledger.snapshotNetworth();
    boards.checkinGoals();
    const fired = boards.evaluateAlerts();
    run("INSERT INTO sync_run (id, finished_at, summary) VALUES (?, ?, ?)", newId("sync"), now(), summary);
    ctx.emit({ type: "data_changed" });
    return { networth, alertsFired: fired, pendingClassification: ledger.overview().pendingCount };
  });

// ── 자동 분류 ─────────────────────────────────────────────────────────────
tool("get_pending_classifications", "분류 대기 거래와 후보 분류(키, 경로, 확정 예시)를 돌려준다. 각 거래에 대해 후보별 확률을 판단해 apply_classifications로 보낸다.",
  { limit: z.number().int().min(1).max(60).optional() }, true,
  async ({ limit }) => ({
    ...ledger.pendingForClassification(limit ?? 40),
    instructions: "거래마다 후보 키별 확률을 매긴다(합 1 이하). 출금은 forOutflow, 입금은 forInflow 후보만 쓴다. 근거가 부족하면 key 'unknown'에 확률을 준다. 개인 이름으로 된 이체처럼 용도를 알 수 없는 거래는 unknown이 맞다. 예시에 같은 적요가 있으면 그 분류를 강하게 따른다.",
  }));

tool("apply_classifications", "거래별 후보 확률을 제출한다. 서버가 기준 확률(0.8)·상위 분류 묶음·보류 규칙을 적용해 배정 여부를 정한다. 사용자가 직접 정한 분류는 덮어쓰지 않는다.",
  { decisions: z.array(z.object({
      txnId: z.string(), choices: z.array(z.object({ key: z.string().describe("후보 키(a12 등) 또는 'unknown'"), p: z.number().min(0).max(1) })).min(1),
    })).min(1) }, false,
  async ({ decisions }, ctx) => {
    const res = ledger.applyClassifications(decisions, ctx.engine);
    ctx.emit({ type: "data_changed" });
    return res;
  });

tool("set_transaction_category", "사용자가 지시한 대로 거래의 분류를 확정한다. 확정된 분류는 이후 같은 적요의 거래와 분류 예시에 반영된다. 사용자가 명시적으로 말했을 때만 쓴다.",
  { txnId: z.string(), categoryId: z.string() }, false,
  async ({ txnId, categoryId }, ctx) => {
    ledger.setCategoryByUser(txnId, categoryId);
    ctx.emit({ type: "data_changed" });
    return { ok: true };
  });

tool("add_category", "새 분류를 만든다. parentId를 주면 그 하위 분류가 된다.",
  { name: z.string(), parentId: z.string().optional(), kind: z.enum(["expense", "income", "transfer"]).optional(), description: z.string().optional() }, false,
  async (a) => ledger.addCategory(a));

// ── 시뮬레이션 ────────────────────────────────────────────────────────────
tool("simulate_runway", "지금 소득이 끊기면(퇴사 등) 몇 년 버틸 수 있는지 계산한다. 입력을 생략하면 실제 데이터의 현금+투자자산과 평균 월소비를 쓴다.",
  { liquidAssets: z.number().optional(), monthlyExpense: z.number().optional(), monthlyIncome: z.number().optional().describe("퇴사 후에도 들어오는 월소득"), annualReturn: z.number().optional().describe("실질 연수익률, 기본 0.02") }, true,
  async (a) => {
    const b = ledger.financialBaseline();
    const monthlyExpense = a.monthlyExpense ?? b.avgMonthlySpend + b.monthlyLoanPayments;
    if (monthlyExpense <= 0) throw new Error("월 지출을 알 수 없습니다. 먼저 거래내역을 수집하거나 monthlyExpense를 주세요.");
    return sim.simulateRunway({ ...a, liquidAssets: a.liquidAssets ?? b.cash + b.investments, monthlyExpense });
  });

tool("simulate_retirement", "목표 은퇴 나이에 필요한 자산과 지금부터 필요한 월 저축액을 계산한다. 나이는 반드시 사용자에게 확인된 값을 쓴다.",
  { currentAge: z.number(), retireAge: z.number(), monthlyExpenseInRetirement: z.number().optional().describe("현재 가치 기준 은퇴 후 월 생활비. 생략 시 현재 평균 월소비"),
    currentAssets: z.number().optional(), currentMonthlySaving: z.number().optional(), monthlyPension: z.number().optional(), pensionStartAge: z.number().optional(),
    lifeExpectancy: z.number().optional(), annualReturn: z.number().optional().describe("실질 연수익률, 기본 0.03") }, true,
  async (a) => {
    const b = ledger.financialBaseline();
    const expense = a.monthlyExpenseInRetirement ?? b.avgMonthlySpend;
    if (expense <= 0) throw new Error("은퇴 후 월 생활비를 알 수 없습니다. monthlyExpenseInRetirement를 주세요.");
    return sim.simulateRetirement({
      ...a, monthlyExpenseInRetirement: expense, currentAssets: a.currentAssets ?? b.networth,
      currentMonthlySaving: a.currentMonthlySaving ?? Math.max(0, b.avgMonthlyIncome - b.avgMonthlySpend - b.monthlyLoanPayments),
    });
  });

tool("simulate_home_purchase", "N년 안에 특정 가격의 집을 살 수 있는지 계산한다: LTV·DSR 기준 대출 한도, 필요한 자기자본, 부족분, 필요한 월 저축액, 대출 월 상환액.",
  { price: z.number(), years: z.number(), annualIncome: z.number().optional().describe("세전 연소득. 생략 시 실제 평균 월소득×12"),
    currentAssets: z.number().optional(), monthlySaving: z.number().optional(), existingAnnualDebtPayment: z.number().optional(),
    ltv: z.number().optional(), dsrLimit: z.number().optional(), loanRate: z.number().optional(), loanYears: z.number().optional(), annualReturn: z.number().optional() }, true,
  async (a) => {
    const b = ledger.financialBaseline();
    const annualIncome = a.annualIncome ?? (Number(b.profile.annual_income) || b.avgMonthlyIncome * 12);
    if (annualIncome <= 0) throw new Error("연소득을 알 수 없습니다. annualIncome을 주세요.");
    return sim.simulateHomePurchase({
      ...a, annualIncome, currentAssets: a.currentAssets ?? b.networth,
      monthlySaving: a.monthlySaving ?? Math.max(0, b.avgMonthlyIncome - b.avgMonthlySpend - b.monthlyLoanPayments),
      existingAnnualDebtPayment: a.existingAnnualDebtPayment ?? b.monthlyLoanPayments * 12,
    });
  });

tool("simulate_goal", "목표 금액을 기한 안에 모으려면 매달 얼마가 필요한지, 현재 속도로는 언제 달성하는지 계산한다.",
  { targetAmount: z.number(), months: z.number(), currentAssets: z.number().optional(), monthlySaving: z.number().optional(), annualReturn: z.number().optional() }, true,
  async (a) => {
    const b = ledger.financialBaseline();
    return sim.simulateGoal({
      ...a, currentAssets: a.currentAssets ?? b.networth,
      monthlySaving: a.monthlySaving ?? Math.max(0, b.avgMonthlyIncome - b.avgMonthlySpend - b.monthlyLoanPayments),
    });
  });

// ── 목표와 액션플랜 ───────────────────────────────────────────────────────
const planStep = z.object({
  title: z.string(), type: z.enum(["save", "invest", "loan", "income", "spend", "other"]),
  monthlyAmount: z.number().optional(), status: z.enum(["todo", "doing", "done"]).optional(), detail: z.string().optional(),
});
tool("save_goal", "재무 목표와 액션플랜을 저장하거나 고친다 (id를 주면 수정). 플랜 단계는 저축·투자·대출·추가소득·지출절감으로 나눠 구체적으로 쓴다.",
  { id: z.string().optional(), title: z.string(), targetAmount: z.number(), targetDate: z.string().describe("YYYY-MM-DD"),
    monthlySaving: z.number().optional().describe("이 목표를 위해 매달 모을 금액"), plan: z.array(planStep).optional(), note: z.string().optional(),
    status: z.enum(["active", "paused", "done"]).optional() }, false,
  async (a, ctx) => {
    const res = boards.saveGoal(a);
    ctx.emit({ type: "data_changed" });
    return res;
  });

tool("list_goals", "저장된 목표, 액션플랜, 달성률, 남은 개월, 월별 진행 기록을 돌려준다. 계획을 재조정할 때 본다.", {}, true, async () => boards.listGoals());

// ── 대시보드와 알림 ───────────────────────────────────────────────────────
const widget = z.object({
  type: z.enum(["stat", "bar", "line", "table", "progress"]).describe("stat: 숫자 하나 / bar·line: 1열 라벨, 2열 값 / table: 표 / progress: 1열 현재값, 2열 목표값"),
  title: z.string(), sql: z.string().describe("읽기 전용 SELECT. 볼 때마다 다시 실행되므로 날짜는 date('now','localtime') 등 상대식으로 쓴다"),
  format: z.enum(["won", "number", "percent"]).optional(), note: z.string().optional(),
});
tool("save_dashboard", "사용자 맞춤 대시보드를 만들거나 고친다 (id를 주면 교체). 위젯은 SQL로 정의되어 데이터가 바뀌면 자동으로 갱신된다. 저장 전에 query_data로 SQL 결과를 확인한다.",
  { id: z.string().optional(), title: z.string(), widgets: z.array(widget).min(1).max(12) }, false,
  async (a, ctx) => {
    const res = boards.saveDashboard(a);
    ctx.emit({ type: "dashboard", dashboardId: res.id, title: res.title });
    return res;
  });

tool("list_dashboards", "만들어 둔 대시보드와 위젯 정의를 돌려준다.", {}, true, async () => boards.listDashboards());

tool("delete_dashboard", "대시보드를 지운다. 사용자가 명시적으로 요청했을 때만.", { id: z.string() }, false,
  async ({ id }, ctx) => {
    run("DELETE FROM dashboard WHERE id = ?", id);
    ctx.emit({ type: "data_changed" });
    return { ok: true };
  });

tool("save_alert", "조건 알림을 만든다. SQL의 첫 행 첫 열 숫자가 조건(op, threshold)을 만족하게 되는 순간 알림이 생긴다. 수집이 끝날 때마다와 주기적으로 평가된다. 예: 이번 달 식비가 50만원 초과.",
  { name: z.string(), sql: z.string(), op: z.enum([">", ">=", "<", "<="]), threshold: z.number(),
    message: z.string().describe("알림 본문. {value}는 현재 값으로 바뀐다") }, false,
  async (a, ctx) => {
    const res = boards.saveAlert(a);
    boards.evaluateAlerts();
    ctx.emit({ type: "data_changed" });
    return res;
  });

tool("list_alerts", "만들어 둔 알림 조건과 마지막 평가 값을 돌려준다.", {}, true,
  async () => all("SELECT id, name, sql, op, threshold, message, enabled, last_value, last_checked_at FROM alert ORDER BY created_at"));

tool("delete_alert", "알림 조건을 지운다. 사용자가 명시적으로 요청했을 때만.", { id: z.string() }, false,
  async ({ id }, ctx) => {
    run("DELETE FROM alert WHERE id = ?", id);
    ctx.emit({ type: "data_changed" });
    return { ok: true };
  });

// ── 실행 승인 ─────────────────────────────────────────────────────────────
tool("request_approval", "송금·주식 주문·상품 가입처럼 돈이 움직이거나 계약이 생기는 실행 전에 반드시 호출한다. 사용자 앱에 승인 카드가 뜬다. 호출 후에는 무엇을 승인해 달라는지 한두 문장으로 알리고 턴을 끝낸다. 사용자가 승인하면 '승인됨' 메시지가 온다.",
  { kind: z.enum(["transfer", "buy", "sell", "savings", "loan", "other"]), title: z.string().describe("예: 박지민님에게 50,000원 송금"),
    amount: z.number().optional().describe("원 단위 금액"),
    details: z.array(z.object({ label: z.string(), value: z.string() })).describe("출금 계좌, 받는 분, 종목, 수량 등 사용자가 확인할 항목") }, false,
  async (a, ctx) => {
    const approval = boards.createApproval({
      sessionId: ctx.sessionId, kind: a.kind, title: a.title, amount: a.amount,
      details: Object.fromEntries(a.details.map((d) => [d.label, d.value])),
    });
    ctx.emit({ type: "approval", approvalId: approval.id });
    return { approvalId: approval.id, status: "pending", next: "사용자의 승인을 기다립니다. 지금은 실행 버튼을 누를 수 없습니다. 사용자에게 승인 카드를 확인해 달라고 말하고 턴을 끝내세요." };
  });

tool("finish_execution", "승인된 실행이 끝났을 때(성공이든 실패든) 호출해 승인을 닫는다. 이후 다른 실행에는 새 승인이 필요하다.",
  { approvalId: z.string(), result: z.string().describe("완료 화면에서 확인한 결과 그대로") }, false,
  async ({ approvalId, result }, ctx) => {
    boards.finishApproval(approvalId, result);
    ctx.emit({ type: "data_changed" });
    return { ok: true };
  });

// ── 폰 조작 ───────────────────────────────────────────────────────────────
let lastShotScale = 1; // 스크린샷을 줄여 보냈을 때의 배율 (스크린샷 좌표 → 기기 좌표)

async function shrinkPng(png: Buffer): Promise<{ data: Buffer; scale: number; width: number }> {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const long = Math.max(width, height);
  if (long <= 1100 || process.platform !== "darwin") return { data: png, scale: 1, width };
  const dir = mkdtempSync(join(tmpdir(), "open-toss-"));
  const src = join(dir, "s.png"), out = join(dir, "o.png");
  writeFileSync(src, png);
  try {
    await new Promise<void>((res, rej) => execFile("/usr/bin/sips", ["-Z", "1000", src, "--out", out], (e) => (e ? rej(e) : res())));
    return { data: readFileSync(out), scale: long / 1000, width: Math.round(width / (long / 1000)) };
  } catch {
    return { data: png, scale: 1, width };
  }
}

async function observation(screenshot: boolean, note?: string): Promise<{ content: Content[] }> {
  const screen = await device.observe();
  const auth = isAuthScreen(screen);
  const header = [
    note, `앱: ${screen.app} · 화면 ${screen.width}x${screen.height}`,
    auth ? "⚠️ 본인 인증 화면입니다. 사용자가 폰에서 직접 인증해야 합니다 → phone_wait_for_user" : "",
  ].filter(Boolean).join("\n");
  const content: Content[] = [{ type: "text", text: `${header}\n\n${renderScreen(screen)}` }];
  if (screenshot || !screen.nodes.length) {
    const png = await device.screenshot().catch(() => null);
    if (png) {
      const s = await shrinkPng(png);
      lastShotScale = s.scale;
      content.push({ type: "image", data: s.data.toString("base64"), mimeType: "image/png" });
      content.push({ type: "text", text: `스크린샷 너비 ${s.width}px. 스크린샷에서 읽은 좌표로 누를 때는 phone_tap에 fromScreenshot: true를 주세요.` });
    } else if (screenshot) {
      content.push({ type: "text", text: "(이 화면은 스크린샷을 찍을 수 없습니다.)" });
    }
  }
  return { content };
}

tool("phone_status", "폰 연결 상태와 토스 설치 여부를 확인한다.", {}, true, async () => device.status());

tool("phone_open_toss", "폰에서 토스 앱을 열고 첫 화면을 관찰한다.", {}, false,
  async () => {
    await device.openToss();
    return observation(false, "토스를 열었습니다.");
  });

tool("phone_observe", "현재 폰 화면을 읽는다. 요소마다 [번호] 라벨 <종류> @좌표 로 나온다. 화면 구조가 비어 있거나 그림·차트를 봐야 하면 screenshot: true.",
  { screenshot: z.boolean().optional() }, true,
  async ({ screenshot }) => observation(!!screenshot));

tool("phone_tap", "화면 요소를 누른다. 직전 phone_observe의 요소 번호(node)나 좌표(x, y)를 준다. 누른 뒤의 화면을 돌려준다. 실행 버튼(보내기·구매 등)은 승인 없이는 거부된다.",
  { node: z.number().int().optional(), x: z.number().optional(), y: z.number().optional(), fromScreenshot: z.boolean().optional() }, false,
  async ({ node, x, y, fromScreenshot }, ctx) => {
    const screen = await device.observe();
    let px: number, py: number;
    if (node != null) {
      const n = screen.nodes.find((c) => c.id === node);
      if (!n) throw new Error(`요소 [${node}]가 지금 화면에 없습니다. phone_observe로 다시 확인하세요.`);
      [px, py] = center(n);
    } else if (x != null && y != null) {
      const k = fromScreenshot ? lastShotScale : 1;
      [px, py] = [x * k, y * k];
    } else throw new Error("node 또는 x, y를 주세요.");

    const verdict = checkTap(screen, px, py, !!boards.activeApproval(ctx.sessionId), settings().allowBlindTaps);
    if (!verdict.allow) return { blocked: true, reason: verdict.reason, message: verdict.message };
    await device.tap(px, py);
    await sleep(device.kind === "mock" ? 0 : 900);
    return observation(false, `눌렀습니다: ${verdict.target?.label ?? `(${Math.round(px)}, ${Math.round(py)})`}`);
  });

tool("phone_type", "선택된 입력칸에 글자를 넣는다 (금액, 계좌번호, 검색어). 먼저 phone_tap으로 입력칸을 누른다. 비밀번호·인증번호는 절대 입력하지 않는다.",
  { text: z.string() }, false,
  async ({ text }) => {
    const verdict = checkType(await device.observe());
    if (!verdict.allow) return { blocked: true, reason: verdict.reason, message: verdict.message };
    await device.type(text);
    await sleep(device.kind === "mock" ? 0 : 500);
    return observation(false, `입력했습니다: ${text}`);
  });

tool("phone_swipe", "화면을 민다. 목록을 더 보려면 'up'(아래 내용이 올라옴).", { direction: z.enum(["up", "down", "left", "right"]) }, false,
  async ({ direction }) => {
    const screen = await device.observe();
    if (isAuthScreen(screen)) return { blocked: true, message: "본인 인증 화면에서는 조작하지 않습니다." };
    await device.swipe(direction);
    await sleep(device.kind === "mock" ? 0 : 700);
    return observation(false);
  });

tool("phone_back", "뒤로 가기.", {}, false,
  async () => {
    await device.back();
    await sleep(device.kind === "mock" ? 0 : 600);
    return observation(false, "뒤로 갔습니다.");
  });

tool("phone_wait_for_user", "사용자가 폰에서 직접 해야 하는 일(비밀번호·생체 인증, 잠금 해제)을 마칠 때까지 최대 45초 기다린다. 화면이 바뀌면 바로 돌아온다. 아직이면 사용자에게 알리고 다시 호출한다.",
  { reason: z.string().describe("사용자에게 부탁할 일") }, true,
  async ({ reason }) => {
    const fingerprint = (s: Screen) => `${s.app}|${s.nodes.map((n) => n.label).join("|")}`;
    const before = fingerprint(await device.observe());
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      await sleep(1500);
      const s = await device.observe();
      if (fingerprint(s) !== before && !isAuthScreen(s)) return observation(false, "화면이 바뀌었습니다.");
    }
    return { waiting: true, message: `아직 사용자가 완료하지 않았습니다 (${reason}). 사용자에게 폰을 확인해 달라고 말하고, 필요하면 다시 호출하세요.` };
  });

export const TOOLS: readonly ToolDef[] = tools;

/** 도구 결과를 MCP content로 바꾼다. */
export function toContent(result: unknown): { content: Content[] } {
  if (result && typeof result === "object" && Array.isArray((result as { content?: unknown }).content)) return result as { content: Content[] };
  return { content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result, null, 1) }] };
}
