// 사용자가 만드는 대시보드·알림·목표·승인의 저장과 평가.
// 대시보드 위젯과 알림은 모두 "읽기 전용 SQL 한 문장 + 표시 방법"으로 정의한다.
import { all, get, run, now, newId, readQuery } from "./db.ts";
import { today } from "./ledger.ts";

export type Widget = {
  type: "stat" | "bar" | "line" | "table" | "progress";
  title: string;
  /** stat: 첫 행 첫 열. bar/line: 1열=라벨, 2열=값. table: 전체. progress: 1열=현재값, 2열=목표값. */
  sql: string;
  format?: "won" | "number" | "percent";
  note?: string;
};

export function validateWidgets(widgets: Widget[]) {
  for (const w of widgets) readQuery(w.sql, 1); // 문법·권한 오류를 저장 전에 잡는다.
}

export function saveDashboard(input: { id?: string; title: string; widgets: Widget[] }) {
  validateWidgets(input.widgets);
  const id = input.id ?? newId("dash");
  run(
    `INSERT INTO dashboard (id, title, widgets, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, widgets = excluded.widgets`,
    id, input.title, JSON.stringify(input.widgets), now(),
  );
  return { id, title: input.title, widgetCount: input.widgets.length };
}

export const listDashboards = () =>
  all<{ id: string; title: string; widgets: string; created_at: string }>("SELECT * FROM dashboard ORDER BY created_at").map((d) => ({
    ...d, widgets: JSON.parse(d.widgets) as Widget[],
  }));

export function dashboardData(id: string) {
  const d = listDashboards().find((x) => x.id === id);
  if (!d) throw new Error("대시보드를 찾을 수 없습니다.");
  return {
    id: d.id, title: d.title,
    widgets: d.widgets.map((w) => {
      try {
        return { ...w, rows: readQuery(w.sql, 200) };
      } catch (e) {
        return { ...w, rows: [], error: (e as Error).message };
      }
    }),
  };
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
