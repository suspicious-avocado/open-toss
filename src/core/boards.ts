// 사용자가 만드는 미니앱(대시보드)·알림·목표·승인의 저장과 평가.
// 대시보드 위젯과 알림은 모두 "읽기 전용 SQL 한 문장 + 표시 방법"으로 정의한다.
// 미니앱은 여기에 사용자가 바꾸는 입력값과 계산식을 더한 것이다(규칙은 core/apps.ts).
import { all, get, run, now, newId, readQuery } from "./db.ts";
import { today } from "./ledger.ts";
import { APP_CATALOG } from "./app-catalog.ts";
import { AppError, cleanInput, defaultOf, isCalcBlock, parseApp, sqlOf, type AppBlock, type AppSpec, type SqlBlock } from "./apps.ts";

/** 대시보드 때의 위젯. 지금은 미니앱 조각(AppBlock)의 한 종류다. */
export type Widget = SqlBlock;

/** 대시보드 줄에 함께 적어 두는 미니앱 정보. 옛 대시보드에는 없다. */
type AppMeta = Pick<AppSpec, "about" | "icon" | "tone" | "inputs" | "values"> & { template?: string };
type DashboardRow = { id: string; title: string; widgets: string; created_at: string; meta: string | null; state: string | null };
const parseJson = <T>(text: string | null, fallback: T): T => { try { return text ? (JSON.parse(text) as T) : fallback; } catch { return fallback; } };
const metaOf = (d: DashboardRow): AppMeta => ({ inputs: [], values: [], ...parseJson<Partial<AppMeta>>(d.meta, {}) });

export type DashboardInput = {
  id?: string; title: string; about?: string; icon?: string; tone?: string;
  inputs?: unknown[]; values?: unknown[];
  /** 화면에 놓일 조각. 대시보드 때의 이름(widgets)으로 보내도 된다. */
  blocks?: unknown[]; widgets?: unknown[];
  /** 기본 미니앱에서 복사했으면 그 이름. */
  template?: string;
};

/**
 * 미니앱(대시보드)을 만들거나 고친다. 정의를 검사하고(parseApp), SQL은 저장 전에 한 번씩 돌려 문법·권한 오류를 잡는다.
 * 고칠 때는 사용자가 정해 둔 입력값 가운데 아직 남아 있는 입력의 것만 지킨다.
 */
export function saveDashboard(input: DashboardInput) {
  const spec = parseApp(input);
  for (const sql of sqlOf(spec)) readQuery(sql, 1);
  const id = input.id ?? newId("dash");
  const prev = get<DashboardRow>("SELECT * FROM dashboard WHERE id = ?", id);
  const kept = Object.fromEntries(Object.entries(parseJson<Record<string, number>>(prev?.state ?? null, {})).filter(([key]) => spec.inputs.some((i) => i.key === key)));
  const meta: AppMeta = { about: spec.about, icon: spec.icon, tone: spec.tone, inputs: spec.inputs, values: spec.values, template: input.template ?? metaOf(prev ?? ({ meta: null } as DashboardRow)).template };
  run(
    `INSERT INTO dashboard (id, title, widgets, created_at, meta, state) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, widgets = excluded.widgets, meta = excluded.meta, state = excluded.state`,
    id, spec.title, JSON.stringify(spec.blocks), now(), JSON.stringify(meta), JSON.stringify(kept),
  );
  return { id, title: spec.title, widgetCount: spec.blocks.length };
}

export const listDashboards = () =>
  all<DashboardRow>("SELECT * FROM dashboard ORDER BY created_at").map((d) => {
    const meta = metaOf(d);
    return { id: d.id, title: d.title, created_at: d.created_at, ...meta, widgets: parseJson<AppBlock[]>(d.widgets, []) };
  });

/** 보드 목록에 보일 한 줄. */
export const dashboardCards = () => listDashboards().map((d) => ({
  id: d.id, title: d.title, widgetCount: d.widgets.length, about: d.about ?? null, icon: d.icon ?? null, tone: d.tone ?? null, template: d.template ?? null,
  /** 사용자가 값을 바꿔 볼 수 있는 미니앱인지. */
  interactive: d.inputs.length > 0,
}));

/** 숫자 하나를 읽는 SQL의 결과. 줄이 없거나 숫자가 아니면 null(모르는 값)이다. */
function scalar(sql: string): number | null {
  try {
    const row = readQuery(sql, 1)[0];
    const v = row ? Object.values(row)[0] : null;
    return typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null;
  } catch { return null; }
}

/**
 * 미니앱 화면에 필요한 것 전부: 조각(SQL 조각은 결과 줄과 함께), 원장에서 읽은 값, 입력과 지금 값.
 * 계산 조각(result·meter)은 화면이 입력이 바뀔 때마다 직접 계산한다(core/apps.ts). 여기서는 식만 건넨다.
 */
export function dashboardData(id: string) {
  const d = listDashboards().find((x) => x.id === id);
  if (!d) throw new Error("대시보드를 찾을 수 없습니다.");
  const state = parseJson<Record<string, number>>(get<{ state: string | null }>("SELECT state FROM dashboard WHERE id = ?", id)?.state ?? null, {});
  const values = Object.fromEntries(d.values.map((v) => [v.key, scalar(v.sql)]));
  return {
    id: d.id, title: d.title, about: d.about ?? null, icon: d.icon ?? null, tone: d.tone ?? null,
    values,
    /** value는 지금 값(사용자가 정한 값, 없으면 기본값), default는 기본값(계산할 수 없으면 null), set은 사용자가 정했는지. */
    inputs: d.inputs.map((i) => {
      const fallback = defaultOf(i, values);
      return { ...i, set: i.key in state, value: state[i.key] ?? fallback, default: fallback };
    }),
    widgets: d.widgets.map((w) => {
      if (isCalcBlock(w)) return w;
      try {
        return { ...w, rows: readQuery(w.sql, 200) };
      } catch (e) {
        return { ...w, rows: [], error: (e as Error).message };
      }
    }),
  };
}

/** 사용자가 화면에서 바꾼 입력값을 적어 둔다. null은 "기본값으로 되돌리기"다. */
export function setDashboardInputs(id: string, patch: Record<string, unknown>) {
  const d = listDashboards().find((x) => x.id === id);
  if (!d) throw new Error("대시보드를 찾을 수 없습니다.");
  const state = parseJson<Record<string, number>>(get<{ state: string | null }>("SELECT state FROM dashboard WHERE id = ?", id)?.state ?? null, {});
  for (const [key, raw] of Object.entries(patch ?? {})) {
    const input = d.inputs.find((i) => i.key === key);
    if (!input) throw new AppError(`"${key}"라는 입력은 이 미니앱에 없습니다.`);
    if (raw === null) delete state[key];
    else state[key] = cleanInput(input, raw);
  }
  run("UPDATE dashboard SET state = ? WHERE id = ?", JSON.stringify(state), id);
  return dashboardData(id);
}

/** 기본 미니앱 하나를 내 보드에 복사한다. */
export function addFromCatalog(template: string) {
  const found = APP_CATALOG.find((t) => t.template === template);
  if (!found) throw new AppError("그런 기본 미니앱은 없습니다.");
  return saveDashboard({ ...found });
}

export const OPS = { ">": (a: number, b: number) => a > b, ">=": (a: number, b: number) => a >= b, "<": (a: number, b: number) => a < b, "<=": (a: number, b: number) => a <= b } as const;
export type AlertInput = { name: string; sql: string; op: keyof typeof OPS; threshold: number; message: string };

export function saveAlert(a: AlertInput) {
  readQuery(a.sql, 1);
  const id = newId("alert");
  run("INSERT INTO alert (id, name, sql, op, threshold, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id, a.name, a.sql, a.op, a.threshold, a.message, now());
  return { id, name: a.name };
}

export function notify(title: string, body: string, alertId: string | null = null) {
  run("INSERT INTO notification (id, alert_id, title, body, created_at) VALUES (?, ?, ?, ?, ?)", newId("ntf"), alertId, title, body, now());
}

/**
 * 모든 알림 조건을 평가한다. 조건이 거짓→참으로 바뀔 때만 알림을 만든다
 * (참인 동안 수집할 때마다 반복해서 울리지 않도록).
 */
export function evaluateAlerts() {
  const fired: string[] = [];
  for (const a of all<{ id: string; name: string; sql: string; op: keyof typeof OPS; threshold: number; message: string; last_state: number }>(
    "SELECT * FROM alert WHERE enabled = 1",
  )) {
    try {
      const row = readQuery(a.sql, 1)[0];
      const value = Number(row ? Object.values(row)[0] : NaN);
      const state = Number.isFinite(value) && OPS[a.op](value, a.threshold) ? 1 : 0;
      if (state && !a.last_state) {
        notify(a.name, a.message.replaceAll("{value}", Math.round(value).toLocaleString("ko-KR")), a.id);
        fired.push(a.name);
      }
      run("UPDATE alert SET last_value = ?, last_state = ?, last_checked_at = ? WHERE id = ?",
        Number.isFinite(value) ? value : null, state, now(), a.id);
    } catch {
      run("UPDATE alert SET last_checked_at = ? WHERE id = ?", now(), a.id);
    }
  }
  return fired;
}

export type PlanStep = { title: string; type: "save" | "invest" | "loan" | "income" | "spend" | "other"; monthlyAmount?: number; status?: "todo" | "doing" | "done"; detail?: string };

export function saveGoal(g: { id?: string; title: string; targetAmount: number; targetDate: string; monthlySaving?: number; plan?: PlanStep[]; note?: string; status?: string }) {
  const id = g.id ?? newId("goal");
  const prev = g.id ? get<{ plan: string; created_at: string }>("SELECT plan, created_at FROM goal WHERE id = ?", g.id) : undefined;
  if (g.id && !prev) throw new Error(`목표를 찾을 수 없습니다: ${g.id}`);
  run(
    `INSERT INTO goal (id, title, target_amount, target_date, monthly_saving, status, plan, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, target_amount = excluded.target_amount, target_date = excluded.target_date,
       monthly_saving = excluded.monthly_saving, status = excluded.status, plan = excluded.plan, note = excluded.note`,
    id, g.title, Math.round(g.targetAmount), g.targetDate, g.monthlySaving == null ? null : Math.round(g.monthlySaving),
    g.status ?? "active", JSON.stringify(g.plan ?? (prev ? JSON.parse(prev.plan) : [])), g.note ?? null, prev?.created_at ?? now(),
  );
  checkinGoals();
  return { id, title: g.title };
}

/** 이번 달 목표 진행 기록을 갱신한다. saved는 지난달 기록 대비 순자산 증가분이다. */
export function checkinGoals() {
  const n = get<{ cash: number; investments: number; liabilities: number; property: number }>("SELECT * FROM v_networth")!;
  const networth = n.cash + n.investments + n.property - n.liabilities;
  const month = today().slice(0, 7);
  for (const g of all<{ id: string }>("SELECT id FROM goal WHERE status = 'active'")) {
    const prev = get<{ networth: number }>("SELECT networth FROM goal_checkin WHERE goal_id = ? AND month < ? ORDER BY month DESC LIMIT 1", g.id, month);
    run(
      `INSERT INTO goal_checkin (goal_id, month, networth, saved) VALUES (?, ?, ?, ?)
       ON CONFLICT(goal_id, month) DO UPDATE SET networth = excluded.networth, saved = excluded.saved`,
      g.id, month, networth, prev ? networth - prev.networth : 0,
    );
  }
}

export function listGoals() {
  const n = get<{ cash: number; investments: number; liabilities: number; property: number }>("SELECT * FROM v_networth")!;
  const networth = n.cash + n.investments + n.property - n.liabilities;
  return all<{ id: string; title: string; target_amount: number; target_date: string; monthly_saving: number | null; status: string; plan: string; note: string | null; created_at: string }>(
    "SELECT * FROM goal ORDER BY created_at",
  ).map((g) => {
    const checkins = all<{ month: string; networth: number; saved: number }>("SELECT month, networth, saved FROM goal_checkin WHERE goal_id = ? ORDER BY month", g.id);
    const monthsLeft = Math.max(0, monthsBetween(today(), g.target_date));
    return {
      ...g, plan: JSON.parse(g.plan) as PlanStep[], currentNetworth: networth,
      progress: g.target_amount > 0 ? Math.max(0, Math.min(1, networth / g.target_amount)) : 0,
      monthsLeft, checkins,
    };
  });
}

export function monthsBetween(from: string, to: string) {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

// ── 실행 승인 ─────────────────────────────────────────────────────────────
export const APPROVAL_WINDOW_MS = 10 * 60_000;
export type Approval = {
  id: string; session_id: string | null; kind: string; title: string; details: string; amount: number | null;
  status: "pending" | "approved" | "rejected" | "done" | "expired"; created_at: string; decided_at: string | null;
  expires_at: string | null; finished_at: string | null; result: string | null;
};

export function createApproval(a: { sessionId: string | null; kind: string; title: string; details: Record<string, string>; amount?: number }) {
  const id = newId("apv");
  run("INSERT INTO approval (id, session_id, kind, title, details, amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id, a.sessionId, a.kind, a.title, JSON.stringify(a.details), a.amount == null ? null : Math.round(a.amount), now());
  return getApproval(id)!;
}

export function getApproval(id: string) {
  expireApprovals();
  return get<Approval>("SELECT * FROM approval WHERE id = ?", id);
}

function expireApprovals() {
  run("UPDATE approval SET status = 'expired' WHERE status = 'approved' AND expires_at < ?", now());
}

export function decideApproval(id: string, approve: boolean) {
  const a = getApproval(id);
  if (!a) throw new Error("승인 요청을 찾을 수 없습니다.");
  if (a.status !== "pending") throw new Error(`이미 처리된 요청입니다 (${a.status}).`);
  run("UPDATE approval SET status = ?, decided_at = ?, expires_at = ? WHERE id = ?",
    approve ? "approved" : "rejected", now(), approve ? new Date(Date.now() + APPROVAL_WINDOW_MS).toISOString() : null, id);
  return getApproval(id)!;
}

/** 지금 실행 조작을 허용하는 승인: 사용자가 승인했고, 만료 전이며, 아직 끝나지 않은 것. */
export function activeApproval(sessionId: string | null) {
  expireApprovals();
  return get<Approval>(
    "SELECT * FROM approval WHERE status = 'approved' AND (session_id IS ? OR session_id = ?) ORDER BY decided_at DESC LIMIT 1",
    sessionId, sessionId,
  );
}

export function finishApproval(id: string, result: string) {
  run("UPDATE approval SET status = 'done', finished_at = ?, result = ? WHERE id = ? AND status = 'approved'", now(), result, id);
}

export const listApprovals = (limit = 30) => {
  expireApprovals();
  return all<Approval>("SELECT * FROM approval ORDER BY created_at DESC LIMIT ?", limit);
};
