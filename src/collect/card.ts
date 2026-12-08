// 현대카드 승인 한 번. 기업은행 수집과 같은 잠금 안에서 이어서 호출한다.
import { collectHyundaiCardApprovals } from "../connectors/hyundai-card/collect.ts";
import type { HyundaiCardSecrets } from "../connectors/hyundai-card/types.ts";
import { importHyundaiApprovals } from "./import-hyundai.ts";

export async function collectHyundaiCard(input: {
  check: boolean;
  from?: string;
  to?: string;
  headless: boolean;
  secrets: HyundaiCardSecrets;
}): Promise<{ summary: string; inserted: number }> {
  const result = await collectHyundaiCardApprovals({
    from: input.from,
    to: input.to,
    confirmLockoutRisk: !input.check,
    dryRun: input.check,
    headless: input.headless,
  }, input.secrets);
  if (result.dryRun) {
    const inspection = result.inspection;
    if (!inspection?.certificateLogin || !inspection.certificateNonce) {
      throw new Error("현대카드 로그인 화면 구조를 확인하지 못했습니다.");
    }
    return { summary: "현대카드 로그인 화면 확인", inserted: 0 };
  }
  const imported = importHyundaiApprovals(result.records);
  return {
    summary: `현대카드 · 카드 ${imported.cards} · 신규 ${imported.inserted}건 · 중복 ${imported.duplicates}건`,
    inserted: imported.inserted,
  };
}
