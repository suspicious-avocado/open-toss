import { loadHyundaiCardConfig } from "./config.ts";
import { HyundaiCardClient, type HyundaiPreSubmitInspection } from "./client.ts";
import { normalizeHyundaiApprovalRowsWithDiagnostics } from "./normalize.ts";
import type { HyundaiApprovalRecord, HyundaiCardCollectParams, HyundaiCardSecrets } from "./types.ts";

export interface HyundaiCardCollectionResult {
  dryRun: boolean;
  range: { start: string; end: string };
  records: HyundaiApprovalRecord[];
  inspection: HyundaiPreSubmitInspection | null;
  totalCount: number | null;
  dateFilteredCount: number;
}

/** 인증서 로그인 한 번과 승인 조회 한 번. 구조 점검은 인증서를 읽지 않고 로그인하지 않는다. */
export async function collectHyundaiCardApprovals(
  params: HyundaiCardCollectParams,
  secrets: HyundaiCardSecrets
): Promise<HyundaiCardCollectionResult> {
  const config = loadHyundaiCardConfig(params, secrets);
  const client = new HyundaiCardClient(config);
  const range = { start: config.startDate, end: config.endDate };
  try {
    await client.open();
    if (config.dryRun) {
      return {
        dryRun: true,
        range,
        records: [],
        inspection: await client.inspectPreSubmit(),
        totalCount: null,
        dateFilteredCount: 0,
      };
    }
    await client.login();
    const result = await client.fetchApprovalHistory();
    const normalized = normalizeHyundaiApprovalRowsWithDiagnostics(result.rows, {
      range,
      collectedAt: new Date().toISOString(),
    });
    if (normalized.rejectedCount > 0) {
      throw new Error(`현대카드 승인 내역 ${normalized.rejectedCount}건을 해석하지 못해 적재하지 않습니다.`);
    }
    return {
      dryRun: false,
      range,
      inspection: null,
      records: normalized.records,
      totalCount: result.totalCount,
      dateFilteredCount: normalized.dateFilteredCount,
    };
  } finally {
    await client.close();
  }
}
