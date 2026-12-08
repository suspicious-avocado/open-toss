import type { HyundaiApprovalSourceRow } from "./client.ts";

export interface HyundaiCardCollectParams {
  from?: string;
  to?: string;
  dryRun?: boolean | string;
  confirmLockoutRisk?: boolean | string;
  headless?: boolean | string;
  slowMoMs?: number | string;
  chromePath?: string;
}

/** 기업은행 수집과 같은 공동인증서다. 값 이름도 같다. */
export interface HyundaiCardSecrets {
  OPEN_TOSS_IBK_SIGN_CERT_DER?: string;
  OPEN_TOSS_IBK_SIGN_PRI_KEY?: string;
  OPEN_TOSS_IBK_CERT_PASSWORD?: string;
}

export interface HyundaiApprovalNormalized {
  approvedAt: string;
  amount: number;
  supplyAmount: number;
  taxAmount: number;
  serviceChargeAmount: number;
  cardNoMasked: string;
  merchantName: string;
  approvalNo: string | null;
  installmentMonth: number | null;
  paymentType: string | null;
  cancelStatus: string | null;
  currency: "KRW";
  sourceHash: string;
  detail: {
    cardProductName: string;
    cardMemberType: string;
    domesticOverseasType: string;
    merchantNo: string;
    merchantCategoryCode: string;
    originalCurrencyCode: string;
    originalCurrencyAmount: number | null;
    canceledAt: string | null;
    approvalTypeCode: string;
    approvalStatusCode: string;
    entryTypeCode: string;
    timePrecision: "second";
  };
}

export interface HyundaiApprovalRecord {
  connectorId: "card-hyundai";
  output: "card_approval";
  schemaVersion: 1;
  collectedAt: string;
  dedupKey: string;
  raw: {
    row: HyundaiApprovalSourceRow;
    range: { start: string; end: string };
    sourceRowNumber: number;
  };
  normalized: HyundaiApprovalNormalized;
}
