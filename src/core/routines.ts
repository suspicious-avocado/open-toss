// 루틴: 사용자가 정해 둔 주기로 에이전트가 알아서 하는 일 (예: 매주 월요일 지난주 소비 요약).
// 여기에는 저장과 다음 실행 시각 계산만 둔다. 실제 실행은 src/agent/jobs.ts가 한다.
import { all, get, newId, now, run } from "./db.ts";

export type Cadence = "daily" | "weekly" | "monthly";
export type RoutineInput = { id?: string; title: string; prompt: string; cadence: Cadence; hour: number; weekday?: number; monthDay?: number };
export type RoutineRow = { id: string; title: string; prompt: string; cadence: Cadence; hour: number; weekday: number | null; month_day: number | null; enabled: number; next_run_at: string; last_run_at: string | null };

/** 예정 시각을 놓친 지 이보다 오래됐으면 그 회차는 건너뛴다 (컴퓨터가 며칠 꺼져 있다 켜졌을 때 밀린 회차를 몰아 돌리지 않는다). */
export const MISSED_GRACE_MS = 12 * 60 * 60_000;

/** `after` 다음에 오는 실행 시각. 시각은 이 컴퓨터의 현지 시간 기준이다. */
export function nextRunAt(r: { cadence: Cadence; hour: number; weekday?: number | null; monthDay?: number | null }, after: Date): Date {
  const at = new Date(after);
  at.setHours(r.hour, 0, 0, 0);
  if (r.cadence === "daily") {
    if (at <= after) at.setDate(at.getDate() + 1);
  } else if (r.cadence === "weekly") {
    const want = r.weekday ?? 1;
    at.setDate(at.getDate() + ((want - at.getDay() + 7) % 7));
    if (at <= after) at.setDate(at.getDate() + 7);
  } else {
    // 31일처럼 없는 날짜는 그 달의 마지막 날로 당긴다.
    const place = (base: Date) => {
      const days = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
      const d = new Date(base.getFullYear(), base.getMonth(), Math.min(r.monthDay ?? 1, days));
      d.setHours(r.hour, 0, 0, 0);
      return d;
    };
    const candidate = place(at);
    return candidate > after ? candidate : place(new Date(at.getFullYear(), at.getMonth() + 1, 1));
  }
  return at;
}

export function saveRoutine(input: RoutineInput) {
  const hour = Math.min(23, Math.max(0, Math.round(input.hour)));
  const weekday = input.cadence === "weekly" ? Math.min(6, Math.max(0, Math.round(input.weekday ?? 1))) : null;
  const monthDay = input.cadence === "monthly" ? Math.min(31, Math.max(1, Math.round(input.monthDay ?? 1))) : null;
  const next = nextRunAt({ cadence: input.cadence, hour, weekday, monthDay }, new Date()).toISOString();
  const id = input.id ?? newId("rtn");
  if (input.id && !get("SELECT 1 FROM routine WHERE id = ?", input.id)) throw new Error(`루틴을 찾을 수 없습니다: ${input.id}`);
  run(
    `INSERT INTO routine (id, title, prompt, cadence, hour, weekday, month_day, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, prompt = excluded.prompt, cadence = excluded.cadence, hour = excluded.hour,
       weekday = excluded.weekday, month_day = excluded.month_day, next_run_at = excluded.next_run_at`,
    id, input.title.slice(0, 60), input.prompt, input.cadence, hour, weekday, monthDay, next, now(),
  );
  return { id, title: input.title, nextRunAt: next };
}
export const listRoutines = () => all<RoutineRow>("SELECT * FROM routine ORDER BY created_at");
export const deleteRoutine = (id: string) => run("DELETE FROM routine WHERE id = ?", id);
export function setRoutineEnabled(id: string, enabled: boolean) {
  const r = get<RoutineRow>("SELECT * FROM routine WHERE id = ?", id);
  if (!r) throw new Error("없는 루틴입니다.");
  // 다시 켤 때는 지나간 회차를 돌리지 않고 다음 회차부터 시작한다.
  const next = nextRunAt({ cadence: r.cadence, hour: r.hour, weekday: r.weekday, monthDay: r.month_day }, new Date()).toISOString();
  run("UPDATE routine SET enabled = ?, next_run_at = ? WHERE id = ?", enabled ? 1 : 0, next, id);
}
