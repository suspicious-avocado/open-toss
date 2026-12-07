// 서버가 켜져 있는 동안 최근 3일을 겹쳐 수집한다. 실패한 로그인은 그 실행 안에서 다시 시도하지 않는다.
import { COLLECT_INTERVAL_MS, collectStatus, runIbkCollect } from "./run.ts";

export function startIbkSchedule() {
  const wait = () => {
    const status = collectStatus();
    if (!status.finishedAt) return 5_000;
    const elapsed = Date.now() - Date.parse(status.finishedAt);
    return Math.max(60_000, COLLECT_INTERVAL_MS - elapsed);
  };
  const tick = () => {
    void runIbkCollect({ trigger: "schedule" }).finally(() => { setTimeout(tick, wait()).unref(); });
  };
  setTimeout(tick, wait()).unref();
}
