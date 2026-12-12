// 새 발견 알림. 전에 알린 적 없는 발견이 생기면 알림을 하나 만든다.
// 숫자만 조금 달라진 같은 발견으로는 다시 알리지 않고(insightTopic), 일주일에 한 번까지만 알린다.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { notify } from "../core/boards.ts";
import { DATA_DIR } from "../core/db.ts";
import { insightTopic } from "../core/insights.ts";
import { insightReportFor } from "./insight-findings.ts";

const FILE = join(DATA_DIR, "insights-state.json");
const WEEK_MS = 7 * 86_400_000;
type State = { /** 이미 알린 발견들. */ known: string[]; notifiedAt: string | null };
const load = (): State => {
  try { return { known: [], notifiedAt: null, ...(JSON.parse(readFileSync(FILE, "utf8")) as Partial<State>) }; } catch { return { known: [], notifiedAt: null }; }
};

/** 새 발견이 있으면 알림을 만들고 그 제목을 돌려준다. 알릴 것이 없거나 지난 알림에서 일주일이 안 됐으면 null. */
export function announceInsights(at = new Date()): string | null {
  const state = load();
  if (state.notifiedAt && at.getTime() - Date.parse(state.notifiedAt) < WEEK_MS) return null;
  const report = insightReportFor(false);
  const fresh = report.insights.filter((i) => !state.known.includes(insightTopic(i)));
  if (!fresh.length) return null;
  const title = state.known.length ? "새로 발견한 것이 있어요" : `내 돈에 대해 ${report.insights.length}가지를 발견했어요`;
  notify(title, `${fresh[0].title}${fresh.length > 1 ? ` 외 ${fresh.length - 1}가지` : ""}. 홈의 발견에서 볼 수 있어요.`);
  const known = [...new Set([...state.known, ...report.insights.map(insightTopic)])];
  writeFileSync(FILE, JSON.stringify({ known, notifiedAt: at.toISOString() } satisfies State, null, 2), { mode: 0o600 });
  return title;
}
