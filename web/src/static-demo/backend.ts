import type { CardsPart } from "../../../src/core/cards.ts";
import type { ChartPart } from "../../../src/core/chat-chart.ts";
import { demoCodexModels } from "../../../src/demo/codex-models.ts";
// 정적 데모의 가짜 서버.
// 설치 없이 보는 데모에는 서버가 없어서, 화면이 보내는 /api 요청을 브라우저 안에서 대신 받는다.
//  - 읽는 요청은 미리 만들어 둔 가짜 데이터(scripts/make-static-demo.ts)로 답한다.
//  - 이 화면 안에서 끝나는 변경(분류 바꾸기, 자산 추가, 설정, 알림 읽음 등)은 기억해 두었다가 다음 요청에 반영한다.
//    저장하지는 않으므로 새로 고치면 처음으로 돌아간다.
//  - 서버가 있어야 하는 일(수집, 폰 연결, 자동 실행, 파일 올리기, 끊긴 답 이어 가기)은 안내 문구로 거절한다.
//  - 채팅은 준비된 답변을 실제 서버와 같은 이벤트 순서(도구 단계 → 글)로 흘려보낸다.
//  - 질문 카드는 실제 서버와 같은 규칙(src/core/ask.ts)으로 답을 검사하고 상태를 바꾼다. "질문 카드 보여 줘"라고 적으면 카드를 띄워 볼 수 있다.
// DOM을 쓰지 않는다. Node에서 그대로 불러 테스트한다(tests/static-demo.test.ts).

import { AskError, asksIn, closeOpenAsks, markAnswered, prepareAnswer, type AskAnswer, type AskPart, type AskQuestion, type AskStatus } from "../../../src/core/ask.ts";
import { findInsights } from "../../../src/core/insights.ts";
import { APP_CATALOG } from "../../../src/core/app-catalog.ts";
import { cleanInput, type AppInput } from "../../../src/core/apps.ts";
import { DEMO_UNAVAILABLE } from "./labels.ts";

export { DEMO_UNAVAILABLE };

/** 가짜 서버가 요청을 거절할 때 던진다. status는 실제 서버가 돌려줬을 HTTP 상태다. */
export class DemoError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Row = Record<string, unknown>;
export type DemoTxn = {
  id: string; occurred_at: string; amount: number; description: string; account: string;
  category_id: string; category: string; category_group: string; category_kind: string; category_source: string;
  /** 실제 서버는 계좌로 거른 뒤 내려 주지만, 여기서는 직접 걸러야 해서 함께 둔다. */
  account_id: string; account_kind: string;
};
export type DemoCategory = { id: string; parentId: string | null; name: string; kind: string; description?: string | null };
export type DemoAsset = { id: string; kind: "real_estate" | "car" | "other"; name: string; value: number; tenure: "own" | "jeonse" | "monthly" | null; memo: string | null; updated_at: string };
export type DemoCardUsage = {
  month: string; total: number;
  cards: { id: string; institution: string; name: string; number_tail: string | null; amount: number; count: number }[];
  monthly: { month: string; amount: number }[];
};
export type DemoOverview = {
  networth: number; cash: number; investments: number; liabilities: number; property: number;
  accounts: { id: string; institution: string; kind: string; name: string; number_tail: string | null; balance: number; updated_at: string }[];
  holdings: Row[]; loans: Row[]; assets: DemoAsset[];
  month: string; monthly: { month: string; spend: number; income: number }[]; byCategory: { name: string; amount: number }[];
  cardUsage: DemoCardUsage; txnCount: number; pendingCount: number; lastSync: { finished_at: string; summary: string } | null;
};
export type DemoSettings = {
  engine: "claude" | "codex"; claudeModel: string; codexModel: string; externalMcpWrite: boolean; engineFailover: boolean; autoClassify: boolean;
  /** 웹에서 찾아보기. 데모에서는 스위치만 움직이고, 준비된 답변은 그대로다. */
  webResearch: boolean; webResearchLocked: boolean;
};
export type DemoState = {
  mode: "demo"; role: "owner";
  collect: { state: "idle"; configured: boolean; startedAt: string | null; finishedAt: string | null; summary: string | null; error: string | null; nextAt: string | null };
  settings: DemoSettings; unreadChats: number; externalMcp: null; unread: number;
};
export type DemoGoal = {
  id: string; title: string; target_amount: number; target_date: string; monthly_saving: number | null; status: string;
  plan: { title: string; type: string; monthlyAmount?: number; status?: string; detail?: string }[];
  note: string | null; created_at: string; currentNetworth: number; progress: number; monthsLeft: number;
  checkins: { month: string; networth: number; saved: number }[];
};
type DemoBoardInput = Omit<AppInput, "value"> & { value: number | null; default: number | null; set: boolean };
/** /dashboards/:id의 답. 미니앱이면 입력과 원장 값이 함께 있다 (옛 대시보드에는 없다). */
export type DemoBoard = { id: string; title: string; widgets: Row[]; about?: string | null; icon?: string | null; tone?: string | null; values?: Record<string, number | null>; inputs?: DemoBoardInput[] };
export type DemoAlert = { id: string; name: string; op: string; threshold: number; message: string; enabled: number; last_value: number | null; last_state: number; last_checked_at: string | null };
export type DemoNotification = { id: string; alert_id: string | null; title: string; body: string; created_at: string; read: number };
export type DemoRoutine = {
  id: string; title: string; prompt: string; cadence: "daily" | "weekly" | "monthly"; hour: number;
  weekday: number | null; month_day: number | null; enabled: number; next_run_at: string; last_run_at: string | null; created_at: string;
};
export type DemoRun = {
  id: string; kind: "chat" | "job"; job: string | null; trigger: string; engine: string | null; status: string; title: string;
  summary: string | null; error: string | null; errorCode: string | null; toolCalls: number;
  createdAt: string; startedAt: string | null; finishedAt: string | null;
};
export type DemoPhone = { access: boolean; hostPinned: boolean; tailscale: boolean; endpoints: Row[]; devices: { id: string; name: string }[]; offer: null };

/** 답하기 전에 보여 줄 도구 단계 하나. label·detail은 실제 서버가 붙여 주는 것과 같다(진행 표시에 쓸 말, 검색어나 읽는 사이트). */
export type DemoStep = { name: string; label?: string; detail?: string };
/** "돈이 필요할 때" 답변에 쓴 대출 후보. 데모는 웹을 찾아볼 수 없어서 예시 값을 쓴다 (src/core/borrow.ts의 Candidate와 같은 모양). */
export type DemoLoanCandidate = {
  name: string; kind: string; lenderTier: string; rateMin: number; rateMax: number; maxAmount?: number; termMonths: number; repayment: string;
  collateralRatio?: number; source: { title: string; url: string; asOf: string };
};

/** 준비된 답변 하나. 숫자는 만들 때 가짜 원장에서 계산해 글에 넣고, 무엇을 넣었는지 facts에 남긴다. */
export type DemoScript = {
  id: string;
  /** 채팅 첫 화면의 추천 질문과 같은 글. */
  question: string;
  /** 비슷하게 물어도 알아듣게 한다. 한 묶음의 낱말이 모두 들어 있으면 이 답을 쓴다. */
  keywords: string[][];
  /** 답하기 전에 차례로 보여 줄 도구 단계. */
  tools: DemoStep[];
  chart?: ChartPart;
  cards?: CardsPart["cards"];
  summary?: string;
  text: string;
  /** 답하면서 데이터에 생기는 변화. save_goal은 demo.goal을 목표 목록에 더한다. */
  effect?: "save_goal";
  facts: Record<string, number>;
};

export type DemoFixtures = {
  /** 가짜 데이터의 "오늘"(한국 날짜). 금액과 시각이 모두 이 날에 맞춰 고정돼 있다. */
  today: string;
  session: { role: "owner"; device: null; mode: "demo" };
  state: DemoState;
  overview: DemoOverview;
  categories: DemoCategory[];
  /** 모든 거래. 최근 것부터. /transactions 요청은 여기서 걸러 답한다. */
  transactions: DemoTxn[];
  /** 달('YYYY-MM')마다의 /cards 답. */
  cards: Record<string, DemoCardUsage>;
  goals: DemoGoal[];
  dashboards: { id: string; title: string; widgetCount: number; about?: string | null; icon?: string | null; tone?: string | null; template?: string | null; interactive?: boolean }[];
  /** 대시보드 id마다의 /dashboards/:id 답. */
  boards: Record<string, DemoBoard>;
  /** 기본 미니앱마다, 보드에 더했을 때의 /dashboards/:id 답. "미니앱 추가"는 이것을 보드에 복사한다. */
  apps?: Record<string, DemoBoard>;
  alerts: DemoAlert[];
  notifications: DemoNotification[];
  routines: DemoRoutine[];
  runs: DemoRun[];
  sessions: Row[];
  phone: DemoPhone;
  autostart: { supported: boolean; enabled: boolean; managed: boolean };
  demo: {
    /** 분류 대기로 남겨 둔 거래 → "자동 분류"를 누르면 붙을 분류. */
    classify: Record<string, string>;
    /** 주택 구매 계획 답변이 저장하는 목표. */
    goal: DemoGoal;
    scripts: DemoScript[];
    /** 사용자가 알려 준 것으로 치는 개인 정보. 주택 계획과 "돈이 필요할 때" 답변이 전제로 쓴다. */
    profile: { creditScore: number; annualIncome: number; employmentType: string; housingStatus: string };
    /** "돈이 필요할 때" 답변의 전제: 필요한 금액과, 웹 조사 대신 쓴 예시 후보. */
    borrowing: { amount: number; candidates: DemoLoanCandidate[] };
    /** 준비되지 않은 질문에 하는 답. */
    fallback: string;
    /**
     * 질문 카드 보기. 준비된 답변이 없는 글에 이 낱말 묶음이 들어 있으면, 실제 에이전트가 ask_user를 부를 때처럼 카드를 띄우고 text 한 줄로 답을 끝낸다.
     * 카드에 답하면 그 답은 여느 메시지처럼 가고, 데모는 준비되지 않은 질문에 하는 답(fallback)으로 답한다.
     */
    ask?: { keywords: string[][]; questions: AskQuestion[]; note?: string; text: string };
  };
};

export type DemoPart =
  | CardsPart
  | ChartPart
  | { type: "text"; text: string; summary?: string }
  | { type: "tool"; id: string; name: string; status: "start" | "done" | "error"; label?: string; detail?: string }
  | AskPart
  | { type: "error"; text: string };
export type DemoMessage = { id: string; role: "user" | "assistant"; parts: DemoPart[]; created_at: string };
export type DemoQueueItem = { id: string; text: string; files: number };
/** 실제 서버가 대화마다 흘려보내는 이벤트(src/server/chat.ts의 StreamEvent)와 같은 모양. */
export type DemoEvent =
  | { type: "snapshot"; running: boolean; parts: DemoPart[]; queue: DemoQueueItem[]; startedAt: number | null }
  | { type: "parts"; parts: DemoPart[]; startedAt: number }
  | { type: "queue"; queue: DemoQueueItem[] }
  | { type: "ask"; askId: string; status: AskStatus; answers?: AskAnswer[] }
  | { type: "data_changed" }
  | { type: "done" };

export type DemoOptions = {
  /** 기다림. 테스트에서는 바로 끝나는 것으로 바꾼다. */
  sleep?: (ms: number) => Promise<void>;
  /** 답변 글을 조금씩 흘려보낼지. 움직임 줄이기를 켠 기기에서는 한 번에 보낸다. */
  streamed?: () => boolean;
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const isSpend = (t: DemoTxn) => t.amount < 0 && (t.category_kind === "expense" || t.category_kind === "pending");

/** 그 달의 분류별 소비. 서버의 overview().byCategory와 같은 계산이다. */
export function spendByCategory(txns: DemoTxn[], month: string): { name: string; amount: number }[] {
  const sums = new Map<string, number>();
  for (const t of txns) if (isSpend(t) && t.occurred_at.startsWith(month)) sums.set(t.category_group, (sums.get(t.category_group) ?? 0) - t.amount);
  return [...sums].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount);
}

/** 최근 여섯 달의 소비와 소득. 서버의 overview().monthly와 같은 계산이다. */
export function monthlyTotals(txns: DemoTxn[]): { month: string; spend: number; income: number }[] {
  const months = new Map<string, { month: string; spend: number; income: number }>();
  for (const t of txns) {
    const month = t.occurred_at.slice(0, 7);
    const m = months.get(month) ?? { month, spend: 0, income: 0 };
    if (isSpend(t)) m.spend -= t.amount;
    if (t.category_kind === "income") m.income += t.amount;
    months.set(month, m);
  }
  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month)).slice(-6);
}

/** 루틴의 다음 실행 시각. src/core/routines.ts의 nextRunAt과 같은 규칙이다(그쪽은 DB를 물고 있어 브라우저에서 쓸 수 없다). */
export function nextRoutineRun(r: Pick<DemoRoutine, "cadence" | "hour" | "weekday" | "month_day">, after: Date): Date {
  const at = new Date(after);
  at.setHours(r.hour, 0, 0, 0);
  if (r.cadence === "daily") {
    if (at <= after) at.setDate(at.getDate() + 1);
  } else if (r.cadence === "weekly") {
    at.setDate(at.getDate() + (((r.weekday ?? 1) - at.getDay() + 7) % 7));
    if (at <= after) at.setDate(at.getDate() + 7);
  } else {
    const place = (base: Date) => {
      const days = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
      const d = new Date(base.getFullYear(), base.getMonth(), Math.min(r.month_day ?? 1, days));
      d.setHours(r.hour, 0, 0, 0);
      return d;
    };
    const candidate = place(at);
    return candidate > after ? candidate : place(new Date(at.getFullYear(), at.getMonth() + 1, 1));
  }
  return at;
}

const squeeze = (s: string) => s.toLowerCase().replace(/[\s.,?!~"'“”‘’·]/g, "");

/** 낱말 묶음 가운데 하나라도, 그 묶음의 낱말이 모두 글에 들어 있는지. */
const mentions = (keywords: string[][], asked: string) => keywords.some((group) => group.every((word) => asked.includes(squeeze(word))));

/** 질문에 맞는 준비된 답변. 추천 질문과 같은 글이 먼저고, 아니면 낱말로 찾는다. 없으면 null. */
export function pickScript(scripts: DemoScript[], text: string): DemoScript | null {
  const asked = squeeze(text);
  return scripts.find((s) => squeeze(s.question) === asked)
    ?? scripts.find((s) => mentions(s.keywords, asked))
    ?? null;
}

type Chat = {
  id: string; title: string; engine: string; updated_at: string; unread: number;
  messages: DemoMessage[];
  queue: DemoQueueItem[];
  live: { parts: DemoPart[]; startedAt: number; stopped: boolean; wake: () => void; halted: Promise<void> } | null;
  listeners: Set<(e: DemoEvent) => void>;
};
type Ctx = { params: string[]; query: URLSearchParams; body: Row };
type Handler = (ctx: Ctx) => unknown;

const ASSET_KINDS = ["real_estate", "car", "other"];
const TENURES = ["own", "jeonse", "monthly"];

export function createDemoBackend(fixtures: DemoFixtures, options: DemoOptions = {}) {
  const db = clone(fixtures);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const streamed = options.streamed ?? (() => true);
  const chats = new Map<string, Chat>();
  let seq = 0;
  const newId = (prefix: string) => `${prefix}_demo${++seq}`;
  const iso = () => new Date().toISOString();
  const unavailable = (): never => { throw new DemoError(400, DEMO_UNAVAILABLE); };

  // ── 바뀐 내용을 요약 값에 다시 반영한다 ─────────────────────────────────
  function refreshSpending() {
    db.overview.pendingCount = db.transactions.filter((t) => t.category_source === "pending").length;
    db.overview.byCategory = spendByCategory(db.transactions, db.overview.month);
    db.overview.monthly = monthlyTotals(db.transactions);
  }
  function refreshWorth() {
    const o = db.overview;
    o.assets.sort((a, b) => a.kind.localeCompare(b.kind) || b.value - a.value);
    o.property = o.assets.reduce((sum, a) => sum + a.value, 0);
    o.networth = o.cash + o.investments + o.property - o.liabilities;
    for (const g of db.goals) {
      g.currentNetworth = o.networth;
      g.progress = g.target_amount > 0 ? Math.max(0, Math.min(1, o.networth / g.target_amount)) : 0;
    }
  }
  function setCategory(txn: DemoTxn, categoryId: string, source: "user" | "agent") {
    const category = db.categories.find((c) => c.id === categoryId);
    if (!category) throw new DemoError(400, `분류를 찾을 수 없습니다: ${categoryId}`);
    const parent = db.categories.find((c) => c.id === category.parentId);
    Object.assign(txn, { category_id: category.id, category: category.name, category_group: parent?.name ?? category.name, category_kind: category.kind, category_source: source });
  }
  function addRun(run: Pick<DemoRun, "kind" | "job" | "trigger" | "engine" | "status" | "title"> & Partial<DemoRun>): DemoRun {
    const at = iso();
    const row: DemoRun = { id: newId("run"), summary: null, error: null, errorCode: null, toolCalls: 0, createdAt: at, startedAt: at, finishedAt: null, ...run };
    db.runs.unshift(row);
    return row;
  }
  const find = <T extends { id: string }>(list: T[], id: string, missing: string): T => {
    const item = list.find((x) => x.id === id);
    if (!item) throw new DemoError(404, missing);
    return item;
  };
  const remove = <T extends { id: string }>(list: T[], id: string) => {
    const at = list.findIndex((x) => x.id === id);
    if (at >= 0) list.splice(at, 1);
    return at >= 0;
  };

  // ── 채팅: 준비된 답변을 흘려보낸다 ──────────────────────────────────────
  const chatOf = (id: string): Chat => {
    const chat = chats.get(id);
    if (!chat) throw new DemoError(404, "대화를 찾을 수 없습니다.");
    return chat;
  };
  const broadcast = (chat: Chat, e: DemoEvent) => [...chat.listeners].forEach((fn) => fn(clone(e)));

  // 질문 카드: 실제 서버와 같다. 열린 카드는 하나뿐이고, 글로 적어 보내면 닫히며, 상태가 바뀌면 보고 있는 화면에 알린다.
  const asksOf = (chat: Chat) => asksIn([...chat.messages.flatMap((m) => m.parts), ...(chat.live?.parts ?? [])]);
  function closeAsks(chat: Chat, to: "replaced" | "dismissed") {
    for (const ask of closeOpenAsks(asksOf(chat), to)) broadcast(chat, { type: "ask", askId: ask.askId, status: to });
  }

  function send(chat: Chat, text: string, trigger: "user" | "queue", keepAsk = false) {
    if (!keepAsk) closeAsks(chat, "dismissed");
    if (chat.live) {
      chat.queue.push({ id: newId("q"), text, files: 0 });
      broadcast(chat, { type: "queue", queue: chat.queue });
      return { status: "queued" };
    }
    void turn(chat, text, trigger);
    return { status: "started" };
  }
  function drain(chat: Chat) {
    const next = chat.live ? undefined : chat.queue.shift();
    if (!next) return;
    broadcast(chat, { type: "queue", queue: chat.queue });
    void turn(chat, next.text, "queue");
  }
  /** 답변을 두 낱말씩 끊는다. 실제 답이 조금씩 도착하는 모습과 비슷하게 보인다. */
  const pieces = (text: string) => text.match(/(?:\S+\s*){1,2}/g) ?? [text];

  async function turn(chat: Chat, text: string, trigger: "user" | "queue") {
    if (chat.title === "새 대화") chat.title = text.slice(0, 40);
    chat.updated_at = iso();
    chat.messages.push({ id: newId("msg"), role: "user", parts: [{ type: "text", text }], created_at: iso() });
    let wake = () => {};
    const halted = new Promise<void>((done) => { wake = done; });
    const live = { parts: [] as DemoPart[], startedAt: Date.now(), stopped: false, wake, halted };
    chat.live = live;
    const run = addRun({ kind: "chat", job: null, trigger, engine: chat.engine, status: "running", title: text });
    const push = () => broadcast(chat, { type: "parts", parts: live.parts, startedAt: live.startedAt });
    /** 기다린 뒤 계속해도 되는지. 멈춤을 누르면 기다림을 끊고 false를 준다. */
    const wait = async (ms: number) => { await Promise.race([sleep(ms), live.halted]); return !live.stopped; };
    const script = pickScript(db.demo.scripts, text);
    // 준비된 답변이 없는 글 가운데 질문 카드를 보여 달라는 글.
    const asking = !script && db.demo.ask && mentions(db.demo.ask.keywords, squeeze(text)) ? db.demo.ask : null;
    push();

    play: {
      for (const { name, label, detail } of script?.tools ?? (asking ? [{ name: "ask_user", label: "물어볼 내용 정리" } as DemoStep] : [])) {
        if (!(await wait(420))) break play;
        const step: DemoPart = { type: "tool", id: newId("tool"), name, status: "start", ...(label ? { label } : {}), ...(detail ? { detail } : {}) };
        live.parts.push(step);
        push();
        if (!(await wait(640))) break play;
        if (name === "ask_user" && asking) {
          closeAsks(chat, "replaced");
          live.parts.push({ type: "ask", askId: newId("ask"), questions: clone(asking.questions), ...(asking.note ? { note: asking.note } : {}), status: "open" });
        }
        step.status = "done";
        if (name === "save_goal" && script?.effect === "save_goal") {
          if (!db.goals.some((g) => g.id === db.demo.goal.id)) db.goals.push(clone(db.demo.goal));
          refreshWorth();
          broadcast(chat, { type: "data_changed" });
        }
        push();
      }
      if (!(await wait(420))) break play;
      if (script?.chart) {
        live.parts.push(script.chart);
        push();
        if (streamed() && !(await wait(700))) break play;
      }
      const answer = script?.text ?? asking?.text ?? db.demo.fallback;
      const said: DemoPart = { type: "text", text: "", ...(script?.summary ? { summary: script.summary } : {}) };
      live.parts.push(said);
      if (streamed()) {
        for (const piece of pieces(answer)) {
          said.text += piece;
          push();
          if (!(await wait(28))) break play;
        }
      } else {
        said.text = answer;
        push();
      }
      if (script?.cards) {
        live.parts.push({ type: "cards", cards: script.cards });
        push();
      }
    }

    // 실제 서버와 같은 마무리: 끝나지 않은 도구 단계를 닫고, 멈췄으면 그 사실을 적는다.
    const parts = live.parts.filter((p) => p.type !== "text" || p.text);
    for (const p of parts) if (p.type === "tool" && p.status === "start") p.status = live.stopped ? "error" : "done";
    if (live.stopped) parts.push({ type: "error", text: "사용자가 중단했습니다." });
    chat.messages.push({ id: newId("msg"), role: "assistant", parts: clone(parts), created_at: iso() });
    Object.assign(run, {
      status: live.stopped ? "stopped" : "completed", finishedAt: iso(), toolCalls: parts.filter((p) => p.type === "tool").length,
      error: live.stopped ? "사용자가 중단" : null, errorCode: live.stopped ? "stopped" : null,
      summary: parts.map((p) => (p.type === "text" ? p.text : "")).join("").slice(0, 300),
    });
    chat.updated_at = iso();
    chat.unread = chat.listeners.size ? 0 : 1;
    chat.live = null;
    broadcast(chat, { type: "done" });
    drain(chat);
  }

  // ── 경로 ────────────────────────────────────────────────────────────────
  const routes: { method: string; pattern: RegExp; handler: Handler }[] = [];
  const route = (method: string, path: string, handler: Handler) =>
    routes.push({ method, pattern: new RegExp(`^${path.replace(/:\w+/g, "([^/]+)")}$`), handler });

  // 상태·설정
  route("GET", "/session", () => db.session);
  route("POST", "/session/leave", unavailable);
  route("GET", "/codex-models", () => demoCodexModels);
  route("GET", "/state", () => ({
    ...db.state,
    unreadChats: [...chats.values()].filter((c) => c.unread).length,
    unread: db.notifications.filter((n) => !n.read).length,
  }));
  route("PATCH", "/settings", ({ body }) => {
    const s = db.state.settings;
    if (body.engine === "claude" || body.engine === "codex") s.engine = body.engine;
    if (typeof body.claudeModel === "string") s.claudeModel = body.claudeModel.trim();
    if (typeof body.codexModel === "string") s.codexModel = body.codexModel.trim();
    for (const key of ["externalMcpWrite", "engineFailover", "autoClassify", "webResearch"] as const) if (typeof body[key] === "boolean") s[key] = body[key];
    return s;
  });
  route("GET", "/collect", () => db.state.collect);
  route("POST", "/collect", unavailable);
  route("GET", "/autostart", () => db.autostart);
  route("PATCH", "/autostart", unavailable);

  // 폰 연결: 데모에는 연결할 컴퓨터가 없다.
  route("GET", "/phone", () => db.phone);
  route("POST", "/phone/offer", unavailable);
  route("DELETE", "/phone/offer", unavailable);
  route("PATCH", "/phone", unavailable);
  route("POST", "/pair/claim", unavailable);
  route("PATCH", "/devices/:id", ({ params, body }) => {
    const name = String(body.name ?? "").trim().slice(0, 40);
    if (name) find(db.phone.devices, params[0], "없는 기기입니다.").name = name;
    return db.phone;
  });
  route("DELETE", "/devices/:id", ({ params }) => {
    if (!remove(db.phone.devices, params[0])) throw new DemoError(404, "없는 기기입니다.");
    return db.phone;
  });

  // 데이터
  route("GET", "/overview", () => db.overview);
  // 발견: 서버와 같은 계산(core/insights.ts)을 이 화면의 가짜 거래로 돌린다.
  route("GET", "/insights", () => findInsights({ txns: db.transactions, cash: db.overview.cash, investments: db.overview.investments, property: db.overview.property, liabilities: db.overview.liabilities }));
  route("POST", "/insights/refresh", unavailable);
  route("GET", "/categories", () => db.categories);
  route("GET", "/transactions", ({ query }) => {
    const text = query.get("q")?.toLowerCase();
    const limit = Math.min(300, Number(query.get("limit") ?? 100));
    return db.transactions.filter((t) =>
      (!query.get("month") || t.occurred_at.startsWith(query.get("month")!))
      && (!query.get("group") || t.category_group === query.get("group"))
      && (!query.get("kind") || t.account_kind === query.get("kind"))
      && (!query.get("account") || t.account_id === query.get("account"))
      && (query.get("pending") !== "1" || t.category_source === "pending")
      && (!text || t.description.toLowerCase().includes(text)),
    ).slice(0, limit);
  });
  route("GET", "/cards", ({ query }) => {
    const month = query.get("month") ?? "";
    const known = db.cards[month] ?? db.cards[db.overview.month];
    // 가짜 데이터에 없는 달은 쓴 돈이 없는 달이다.
    return db.cards[month] || !/^\d{4}-\d{2}$/.test(month) ? known
      : { ...known, month, total: 0, cards: known.cards.map((c) => ({ ...c, amount: 0, count: 0 })) };
  });
  route("PATCH", "/transactions/:id", ({ params, body }) => {
    const txn = db.transactions.find((t) => t.id === params[0]);
    if (!txn) throw new DemoError(400, `거래를 찾을 수 없습니다: ${params[0]}`);
    setCategory(txn, String(body.categoryId), "user");
    refreshSpending();
    return { ok: true };
  });

  // 직접 적는 자산. 검사는 src/core/assets.ts의 saveAsset과 같다.
  route("POST", "/assets", ({ body }) => {
    const kind = String(body.kind);
    if (!ASSET_KINDS.includes(kind)) throw new DemoError(400, "자산 종류가 올바르지 않습니다.");
    const name = String(body.name ?? "").trim().slice(0, 40);
    if (!name) throw new DemoError(400, "자산 이름을 적어 주세요.");
    const value = Math.round(Number(body.value));
    if (!Number.isFinite(value) || value < 0) throw new DemoError(400, "금액은 0 이상의 숫자로 적어 주세요.");
    const tenure = kind === "real_estate" ? (TENURES.includes(String(body.tenure)) ? String(body.tenure) : "own") : null;
    const memo = body.memo ? String(body.memo).trim().slice(0, 200) || null : null;
    const id = typeof body.id === "string" ? body.id : newId("asset");
    if (typeof body.id === "string" && !db.overview.assets.some((a) => a.id === id)) throw new DemoError(400, "없는 자산입니다.");
    const saved = { id, kind, name, value, tenure, memo, updated_at: iso() } as DemoAsset;
    remove(db.overview.assets, id);
    db.overview.assets.push(saved);
    refreshWorth();
    return saved;
  });
  route("DELETE", "/assets/:id", ({ params }) => {
    if (!remove(db.overview.assets, params[0])) throw new DemoError(404, "없는 자산입니다.");
    refreshWorth();
    return { ok: true };
  });

  // 목표·대시보드·알림
  route("GET", "/goals", () => db.goals);
  route("DELETE", "/goals/:id", ({ params }) => (remove(db.goals, params[0]), { ok: true }));
  route("GET", "/dashboards", () => db.dashboards);
  route("GET", "/dashboards/:id", ({ params }) => {
    const board = db.dashboards.some((d) => d.id === params[0]) ? db.boards[params[0]] : undefined;
    if (!board) throw new DemoError(400, "대시보드를 찾을 수 없습니다.");
    return board;
  });
  route("DELETE", "/dashboards/:id", ({ params }) => (remove(db.dashboards, params[0]), { ok: true }));
  // 미니앱: 기본 목록은 서버와 같은 정의(core/app-catalog.ts)이고, 더하면 미리 계산해 둔 화면을 보드에 복사한다.
  // 입력값은 이 화면 안에서만 기억한다. 계산 조각은 화면이 서버와 같은 규칙(core/apps.ts)으로 직접 계산한다.
  route("GET", "/apps/catalog", () => APP_CATALOG.map((t) => ({ template: t.template, title: t.title, about: t.about ?? null, icon: t.icon ?? null, tone: t.tone ?? null })));
  route("POST", "/dashboards", ({ body }) => {
    const found = APP_CATALOG.find((t) => t.template === body.template);
    const ready = found && db.apps?.[found.template];
    if (!found || !ready) throw new DemoError(400, "그런 기본 미니앱은 없습니다.");
    const id = `dash_demo_${found.template}_${db.dashboards.length + 1}`;
    db.boards[id] = { ...clone(ready), id };
    db.dashboards.push({ id, title: found.title, widgetCount: found.blocks.length, about: found.about ?? null, icon: found.icon ?? null, tone: found.tone ?? null, template: found.template, interactive: found.inputs.length > 0 });
    return { id, title: found.title, widgetCount: found.blocks.length };
  });
  route("PATCH", "/dashboards/:id/inputs", ({ params, body }) => {
    const board = db.dashboards.some((d) => d.id === params[0]) ? db.boards[params[0]] : undefined;
    if (!board) throw new DemoError(400, "대시보드를 찾을 수 없습니다.");
    for (const [key, raw] of Object.entries(body)) {
      const input = board.inputs?.find((i) => i.key === key);
      if (!input) throw new DemoError(400, `"${key}"라는 입력은 이 미니앱에 없습니다.`);
      try {
        // null은 기본값으로 되돌리기다.
        if (raw === null) { input.value = input.default; input.set = false; }
        else { input.value = cleanInput({ ...input, value: 0 }, raw); input.set = true; }
      } catch (e) { throw new DemoError(400, (e as Error).message); }
    }
    return board;
  });
  route("GET", "/alerts", () => db.alerts);
  route("PATCH", "/alerts/:id", ({ params, body }) => {
    const alert = db.alerts.find((a) => a.id === params[0]);
    if (alert) alert.enabled = body.enabled ? 1 : 0;
    return { ok: true };
  });
  route("DELETE", "/alerts/:id", ({ params }) => (remove(db.alerts, params[0]), { ok: true }));
  route("GET", "/notifications", () => db.notifications);
  route("POST", "/notifications/read", () => {
    for (const n of db.notifications) n.read = 1;
    return { ok: true };
  });

  // 채팅
  route("GET", "/sessions", () =>
    [...chats.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map((c) => ({ id: c.id, title: c.title, engine: c.engine, updated_at: c.updated_at, unread: c.unread })));
  route("POST", "/sessions", ({ body }) => {
    const id = newId("chat");
    const engine = body.engine === "claude" || body.engine === "codex" ? body.engine : db.state.settings.engine;
    chats.set(id, { id, title: "새 대화", engine, updated_at: iso(), unread: 0, messages: [], queue: [], live: null, listeners: new Set() });
    return { id };
  });
  route("GET", "/sessions/:id", ({ params }) => ({ messages: chatOf(params[0]).messages, running: !!chatOf(params[0]).live }));
  route("DELETE", "/sessions/:id", ({ params }) => {
    const chat = chats.get(params[0]);
    if (chat?.live) { chat.queue = []; chat.live.stopped = true; chat.live.wake(); }
    chats.delete(params[0]);
    return { ok: true };
  });
  const stop = (chat: Chat) => { if (chat.live) { chat.live.stopped = true; chat.live.wake(); } };
  route("POST", "/sessions/:id/stop", ({ params }) => (stop(chatOf(params[0])), { ok: true }));
  route("POST", "/sessions/:id/messages", ({ params, body }) => {
    const text = String(body.text ?? "").trim();
    if (!text) throw new DemoError(400, "메시지가 비어 있습니다.");
    if (Array.isArray(body.attachments) && body.attachments.length) unavailable();
    return send(chatOf(params[0]), text, "user");
  });
  // 질문 카드에 답한다. 답은 실제 서버와 같은 규칙으로 검사하고, 질문마다 한 줄로 적어 여느 메시지처럼 보낸다.
  route("POST", "/sessions/:id/asks/:askId", ({ params, body }) => {
    const chat = chatOf(params[0]);
    try {
      const { ask, answers, text } = prepareAnswer(asksOf(chat), params[1], body.answers);
      markAnswered(ask, answers);
      broadcast(chat, { type: "ask", askId: ask.askId, status: "answered", answers });
      return { ...send(chat, text, "user", true), text, answers };
    } catch (e) {
      if (e instanceof AskError) throw new DemoError(e.status, e.message);
      throw e;
    }
  });
  route("POST", "/sessions/:id/queue/:qid/now", ({ params }) => {
    const chat = chatOf(params[0]);
    const at = chat.queue.findIndex((q) => q.id === params[1]);
    if (at > 0) chat.queue.unshift(...chat.queue.splice(at, 1));
    broadcast(chat, { type: "queue", queue: chat.queue });
    if (chat.live) stop(chat); else drain(chat);
    return { ok: true };
  });
  route("DELETE", "/sessions/:id/queue/:qid", ({ params }) => {
    const chat = chatOf(params[0]);
    remove(chat.queue, params[1]);
    broadcast(chat, { type: "queue", queue: chat.queue });
    return { ok: true };
  });
  route("POST", "/sessions/:id/resume", unavailable);
  route("GET", "/uploads/:id", () => { throw new DemoError(404, "없는 파일입니다."); });
  route("POST", "/uploads", unavailable);
  // 거래 파일 가져오기는 서버가 파일을 읽어야 해서 데모에서는 할 수 없다.
  route("POST", "/import/preview", unavailable);
  route("POST", "/import/remap", unavailable);
  route("POST", "/import/commit", unavailable);

  // 에이전트 활동
  route("GET", "/runs", () => db.runs.slice(0, 40));
  route("POST", "/jobs/classify", () => {
    const todo = db.transactions.filter((t) => t.category_source === "pending" && db.demo.classify[t.id]);
    const run = addRun({ kind: "job", job: "classify", trigger: "manual", engine: db.state.settings.engine, status: todo.length ? "running" : "skipped", title: "새 거래 자동 분류" });
    if (!todo.length) return (Object.assign(run, { summary: "분류할 새 거래가 없습니다.", finishedAt: iso() }), { runId: run.id, folded: false });
    void sleep(1600).then(() => {
      // 그 사이 직접 분류를 정한 거래는 건드리지 않는다.
      const left = todo.filter((t) => t.category_source === "pending");
      for (const t of left) setCategory(t, db.demo.classify[t.id], "agent");
      refreshSpending();
      Object.assign(run, { status: "completed", summary: `${left.length}건 분류, 0건 보류`, toolCalls: 2, finishedAt: iso() });
    });
    return { runId: run.id, folded: false };
  });
  route("GET", "/routines", () => {
    const now = new Date();
    // 가짜 데이터의 날짜는 고정돼 있으므로, 지나간 예정 시각은 지금 기준으로 다시 잡아 보여 준다.
    return db.routines.map((r) => (new Date(r.next_run_at) > now ? r : { ...r, next_run_at: nextRoutineRun(r, now).toISOString() }));
  });
  route("PATCH", "/routines/:id", ({ params, body }) => {
    const routine = find(db.routines, params[0], "없는 루틴입니다.");
    routine.enabled = body.enabled ? 1 : 0;
    routine.next_run_at = nextRoutineRun(routine, new Date()).toISOString();
    return { ok: true };
  });
  route("DELETE", "/routines/:id", ({ params }) => (remove(db.routines, params[0]), { ok: true }));
  route("POST", "/routines/:id/run", ({ params }) => {
    const routine = find(db.routines, params[0], "없는 루틴입니다.");
    // 실제로는 에이전트가 돌아 결과를 알림과 새 대화로 남긴다. 여기서는 지난번에 남긴 결과를 같은 길로 다시 보여 준다.
    const last = db.notifications.find((n) => !n.alert_id && n.title === routine.title);
    if (!last) return unavailable();
    const engine = db.state.settings.engine;
    const run = addRun({ kind: "job", job: `routine:${routine.id}`, trigger: "manual", engine, status: "running", title: routine.title });
    void sleep(2400).then(() => {
      const at = iso();
      routine.last_run_at = at;
      db.notifications.unshift({ id: newId("ntf"), alert_id: null, title: routine.title, body: last.body, created_at: at, read: 0 });
      const id = newId("chat");
      const result: DemoMessage = { id: newId("msg"), role: "assistant", parts: [{ type: "text", text: last.body }], created_at: at };
      chats.set(id, { id, title: `루틴 · ${routine.title}`.slice(0, 40), engine, updated_at: at, unread: 1, messages: [result], queue: [], live: null, listeners: new Set() });
      Object.assign(run, { status: "completed", summary: last.body, toolCalls: 2, finishedAt: at });
    });
    return { runId: run.id, folded: false };
  });

  return {
    /** 화면의 api() 호출 하나에 답한다. path는 "/api" 뒤의 부분이다(예: "/transactions?limit=120"). */
    async request(method: string, path: string, body?: unknown): Promise<unknown> {
      const url = new URL(path, "http://demo.invalid");
      for (const r of routes) {
        const m = r.method === method.toUpperCase() ? url.pathname.match(r.pattern) : null;
        if (!m) continue;
        const out = r.handler({ params: m.slice(1).map(decodeURIComponent), query: url.searchParams, body: (body ?? {}) as Row });
        // 받은 쪽이 고쳐도 여기 기억해 둔 값이 바뀌지 않게 사본을 준다(실제 서버의 JSON 응답과 같다).
        return clone(out ?? { ok: true });
      }
      throw new DemoError(404, "없는 경로입니다.");
    },
    /** 대화의 실시간 이벤트를 받는다. 실제 서버처럼 붙자마자 지금 상태를 먼저 준다. 돌려준 함수로 끊는다. */
    subscribe(sessionId: string, fn: (e: DemoEvent) => void): () => void {
      const chat = chats.get(sessionId);
      if (!chat) {
        fn({ type: "snapshot", running: false, parts: [], queue: [], startedAt: null });
        return () => {};
      }
      chat.listeners.add(fn);
      chat.unread = 0;
      fn(clone<DemoEvent>({ type: "snapshot", running: !!chat.live, parts: chat.live?.parts ?? [], queue: chat.queue, startedAt: chat.live?.startedAt ?? null }));
      return () => { chat.listeners.delete(fn); };
    },
  };
}

export type DemoBackend = ReturnType<typeof createDemoBackend>;
