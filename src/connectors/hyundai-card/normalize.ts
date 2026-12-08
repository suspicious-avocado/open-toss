import { createHash } from "node:crypto";

import type { HyundaiApprovalSourceRow } from "./client.ts";
import type { HyundaiApprovalNormalized, HyundaiApprovalRecord } from "./types.ts";

export const HYUNDAI_CARD_CONNECTOR_ID = "card-hyundai";
export const HYUNDAI_CARD_OUTPUT = "card_approval";

export interface HyundaiNormalizeContext {
  range: { start: string; end: string };
  collectedAt: string;
}

export interface HyundaiNormalizationResult {
  records: HyundaiApprovalRecord[];
  dateFilteredCount: number;
  rejectedCount: number;
}

export function normalizeHyundaiApprovalRows(
  rows: HyundaiApprovalSourceRow[],
  context: HyundaiNormalizeContext
): HyundaiApprovalRecord[] {
  return normalizeHyundaiApprovalRowsWithDiagnostics(rows, context).records;
}

export function normalizeHyundaiApprovalRowsWithDiagnostics(
  rows: HyundaiApprovalSourceRow[],
  context: HyundaiNormalizeContext
): HyundaiNormalizationResult {
  const records: HyundaiApprovalRecord[] = [];
  let dateFilteredCount = 0;
  let rejectedCount = 0;

  rows.forEach((source, index) => {
    const row = allowlistedRow(source);
    const normalized = normalizeRow(row);
    if (!normalized) {
      rejectedCount += 1;
      return;
    }
    const approvedYmd = normalized.approvedAt.slice(0, 10).replace(/\D/g, "");
    if (approvedYmd < context.range.start || approvedYmd > context.range.end) {
      dateFilteredCount += 1;
      return;
    }
    records.push({
      connectorId: HYUNDAI_CARD_CONNECTOR_ID,
      output: HYUNDAI_CARD_OUTPUT,
      schemaVersion: 1,
      collectedAt: context.collectedAt,
      dedupKey: normalized.sourceHash,
      raw: {
        row,
        range: context.range,
        sourceRowNumber: index + 1
      },
      normalized
    });
  });

  return { records, dateFilteredCount, rejectedCount };
}

function normalizeRow(row: HyundaiApprovalSourceRow): HyundaiApprovalNormalized | null {
  const approvedAt = approvedAtKst(row.avDttm || `${row.avDt}${row.avHmsc}`);
  const amount = Math.abs(number(row.avAmt) ?? 0);
  const taxAmount = Math.abs(number(row.avAmtTax) ?? 0);
  const serviceChargeAmount = Math.abs(number(row.avAmtSrfe) ?? 0);
  const sourceSupplyAmount = Math.abs(number(row.avAmtPrcp) ?? 0);
  const supplyAmount = sourceSupplyAmount > 0
    ? sourceSupplyAmount
    : Math.max(amount - taxAmount - serviceChargeAmount, 0);
  const merchantName = text(row.useMrchNm || row.mrchNm);
  const cardNoLast4 = digits(row.cardNoLast4).slice(-4);
  if (!approvedAt || amount <= 0 || !merchantName || !/^\d{4}$/.test(cardNoLast4)) {
    return null;
  }

  const approvalNo = nullableText(row.avNo);
  const canceled = row.avClsf === "1" || row.avClsf === "3";
  const sourceHash = makeSourceHash({
    cardNoLast4,
    approvedAt,
    approvalNo: approvalNo ?? "",
    merchantName,
    amount,
    canceled
  });

  return {
    approvedAt,
    amount,
    supplyAmount,
    taxAmount,
    serviceChargeAmount,
    cardNoMasked: `****-****-****-${cardNoLast4}`,
    merchantName,
    approvalNo,
    installmentMonth: installmentMonth(row.isMth),
    paymentType: paymentType(row.useClsf),
    cancelStatus: canceled ? "취소" : null,
    currency: "KRW",
    sourceHash,
    detail: {
      cardProductName: text(row.cardNm),
      cardMemberType: memberType(row.cardClsf),
      domesticOverseasType: domesticOverseasType(row.dmfrClsf),
      merchantNo: text(row.dmfrMcno),
      merchantCategoryCode: text(row.mccbCd || row.mrchClsf),
      originalCurrencyCode: text(row.acplCrncCd),
      originalCurrencyAmount: number(row.acplCrncAmt),
      canceledAt: nullableApprovedAtKst(row.cancDttm),
      approvalTypeCode: text(row.avClsf),
      approvalStatusCode: text(row.cdapStatCd),
      entryTypeCode: text(row.enptTpCd),
      timePrecision: "second"
    }
  };
}

function allowlistedRow(source: HyundaiApprovalSourceRow): HyundaiApprovalSourceRow {
  return {
    acplCrncAmt: text(source.acplCrncAmt),
    acplCrncCd: text(source.acplCrncCd),
    avAmt: text(source.avAmt),
    avAmtPrcp: text(source.avAmtPrcp),
    avAmtSrfe: text(source.avAmtSrfe),
    avAmtTax: text(source.avAmtTax),
    avClsf: text(source.avClsf),
    avDt: text(source.avDt),
    avDttm: text(source.avDttm),
    avHmsc: text(source.avHmsc),
    avNo: text(source.avNo),
    avTrxTpCd: text(source.avTrxTpCd),
    avUseClsfCd: text(source.avUseClsfCd),
    cancDttm: text(source.cancDttm),
    cardCd: text(source.cardCd),
    cardClsf: text(source.cardClsf),
    cardNm: text(source.cardNm),
    cardNoLast4: digits(source.cardNoLast4).slice(-4),
    cdapStatCd: text(source.cdapStatCd),
    dmfrClsf: text(source.dmfrClsf),
    dmfrMcno: text(source.dmfrMcno),
    enptTpCd: text(source.enptTpCd),
    isMth: text(source.isMth),
    mccbCd: text(source.mccbCd),
    mrchClsf: text(source.mrchClsf),
    mrchNm: text(source.mrchNm),
    useClsf: text(source.useClsf),
    useMrchNm: text(source.useMrchNm)
  };
}

function approvedAtKst(value: string): string | null {
  const clean = digits(value);
  if (!/^\d{14}$/.test(clean)) return null;
  const year = Number(clean.slice(0, 4));
  const month = Number(clean.slice(4, 6));
  const day = Number(clean.slice(6, 8));
  const hour = Number(clean.slice(8, 10));
  const minute = Number(clean.slice(10, 12));
  const second = Number(clean.slice(12, 14));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null;
  return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}` +
    `T${clean.slice(8, 10)}:${clean.slice(10, 12)}:${clean.slice(12, 14)}+09:00`;
}

function nullableApprovedAtKst(value: string): string | null {
  return value ? approvedAtKst(value) : null;
}

function paymentType(code: string): string | null {
  return ({
    "0": "일시불",
    "1": "할부",
    "2": "증여",
    "3": "대체",
    "4": "이관",
    "5": "이관중",
    "6": "단기카드대출",
    "11": "일시불"
  } as Record<string, string>)[text(code)] ?? null;
}

function memberType(code: string): string {
  return ({ "0": "본인", "1": "가족" } as Record<string, string>)[text(code)] ?? text(code);
}

function domesticOverseasType(code: string): string {
  return ({ "0": "국내", "1": "해외" } as Record<string, string>)[text(code)] ?? text(code);
}

function installmentMonth(value: string): number | null {
  const clean = digits(value);
  if (!clean) return null;
  const parsed = Number(clean);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function makeSourceHash(input: {
  cardNoLast4: string;
  approvedAt: string;
  approvalNo: string;
  merchantName: string;
  amount: number;
  canceled: boolean;
}): string {
  const seed = [
    "HYUNDAI_CARD",
    input.cardNoLast4,
    input.approvedAt,
    input.approvalNo,
    input.merchantName,
    input.amount,
    input.canceled ? "cancel" : "approve"
  ].join("|");
  return `HYUNDAI_CARD:${createHash("sha256")
    .update(seed)
    .digest("hex")
    .slice(0, 48)}`;
}

function number(value: string): number | null {
  const clean = text(value).replace(/[^0-9.-]/g, "");
  if (!clean) return null;
  const parsed = Number(clean);
  return Number.isFinite(parsed) ? parsed : null;
}

function nullableText(value: unknown): string | null {
  return text(value) || null;
}

function text(value: unknown): string {
  if (value === null || value === undefined || typeof value === "object") return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function digits(value: unknown): string {
  return String(value ?? "").replace(/\D/g, "");
}
