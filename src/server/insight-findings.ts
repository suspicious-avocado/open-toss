// AI 발견의 보관과 조회. 에이전트가 save_findings로 보낸 발견을 검사해 데이터 폴더에 적어 두고,
// 화면이 물을 때마다 값을 SQL로 다시 계산해 문장에 채워 돌려준다. 규칙은 core/findings.ts에 있다.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, get, readQuery } from "../core/db.ts";
import { FindingError, parseFindings, renderFinding, type Finding } from "../core/findings.ts";
import type { Insight, InsightReport } from "../core/insights.ts";
import { insightReport } from "../core/ledger.ts";

const FILE = join(DATA_DIR, "insights-ai.json");
type Stored = {
  /** 마지막으로 저장한 발견과 그때. */
  findings: Finding[]; at: string | null; engine: string | null;
  /** 그때의 거래 수. 내역이 늘었는지 볼 때 쓴다. */
  txnCount: number;
  /** 마지막으로 찾으려던 것이 실패했으면 그 이유. 다시 저장하면 지워진다. */
  error: string | null;
};
const EMPTY: Stored = { findings: [], at: null, engine: null, txnCount: 0, error: null };
export const storedFindings = (): Stored => { try { return { ...EMPTY, ...(JSON.parse(readFileSync(FILE, "utf8")) as Partial<Stored>) }; } catch { return { ...EMPTY }; } };
const write = (next: Stored) => writeFileSync(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
const txnCount = () => get<{ n: number }>("SELECT COUNT(*) AS n FROM txn")!.n;

/**
 * 에이전트가 보낸 발견을 저장한다. 저장 전에 모든 SQL을 실제로 돌려 본다: 값이 숫자로 나오지 않거나 근거·그림이 읽히지 않으면
 * 무엇을 고칠지 알려 주고 저장하지 않는다. 앞서 저장한 발견은 새것으로 바뀐다.
 */
export function saveFindings(raw: unknown, engine: string) {
  const findings = parseFindings(raw);
  const shown = findings.map((f, i) => renderFinding(f, i, readQuery, true));
  write({ findings, at: new Date().toISOString(), engine, txnCount: txnCount(), error: null });
  return { saved: shown.length, titles: shown.map((i) => i.title) };
}

/** 백그라운드 작업이 올린 발견에, 그 작업을 돌린 엔진의 이름을 적어 둔다. */
export const setFindingsEngine = (engine: string) => write({ ...storedFindings(), engine });
/** 찾으려던 일이 실패했다고 적어 둔다 (앞서 저장한 발견은 그대로 둔다). */
export const failFindings = (error: string) => write({ ...storedFindings(), error: error.slice(0, 300) });

/** 저장해 둔 발견을 지금의 원장으로 다시 계산한 것. 이제 계산되지 않는 발견은 뺀다. */
export function aiInsights(): Insight[] {
  const out: Insight[] = [];
  storedFindings().findings.forEach((f, i) => {
    try { out.push(renderFinding(f, i, readQuery)); } catch (e) { if (!(e instanceof FindingError)) throw e; }
  });
  return out;
}

export type AiState = { state: "running" | "ready" | "failed" | "idle"; at: string | null; engine: string | null; error: string | null };
/**
 * 화면이 받는 발견. AI가 찾은 것이 있으면 그것을, 없으면 규칙으로 계산한 것을 보여 준다.
 * 내역이 모자라 볼 수 없는 것(locked)은 어느 쪽이든 규칙의 것을 그대로 싣는다.
 */
export function insightReportFor(running: boolean): InsightReport & { source: "ai" | "rules"; ai: AiState } {
  const base = insightReport(), stored = storedFindings(), found = aiInsights();
  return {
    ...base, source: found.length ? "ai" : "rules", insights: found.length ? found : base.insights,
    ai: { state: running ? "running" : found.length ? "ready" : stored.error ? "failed" : "idle", at: stored.at, engine: stored.engine, error: running ? null : stored.error },
  };
}

/** 자동으로 다시 찾을 때가 됐는지: 거래가 있고, 아직 찾은 적이 없거나, 일주일이 지났고 그동안 내역이 늘었을 때. */
export function findingsDue(now = Date.now()): boolean {
  const count = txnCount();
  if (!count) return false;
  const stored = storedFindings();
  if (!stored.at) return true;
  return now - Date.parse(stored.at) >= 7 * 86_400_000 && count > stored.txnCount;
}
