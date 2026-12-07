import { createHash } from "node:crypto";

import type {
  IbkPersonalOpenbankAccount,
  IbkPersonalOpenbankAccountType,
  IbkPersonalOpenbankTransaction,
  IbkTransactionTableRow
} from "./types.ts";

const KOREAN_ACCOUNT_NUMBER = /(?<!\d)(?:\d[\d\s-]{5,}\d)(?!\d)/g;

export function maskSensitiveDigits(value: string): string {
  return compact(value).replace(KOREAN_ACCOUNT_NUMBER, (candidate) => {
    const digits = candidate.replace(/\D/g, "");
    if (digits.length < 7) return candidate;
    return `****${digits.slice(-4)}`;
  });
}

export function accountMask(last4: string): string {
  if (!/^\d{4}$/.test(last4)) throw new Error("IBK account suffix must be exactly four digits.");
  return `****${last4}`;
}

export function inferAccountType(productName: string): IbkPersonalOpenbankAccountType {
  const value = compact(productName);
  if (/마이너스|한도대출/.test(value)) return "CREDIT_LINE";
  if (/대출/.test(value)) return "LOAN";
  if (/정기예금|거치식|예금/.test(value) && !/보통예금|저축예금/.test(value)) return "TIME_DEPOSIT";
  if (/적금|저축/.test(value) && !/저축예금/.test(value)) return "SAVINGS";
  if (/입출금|보통예금|저축예금|통장/.test(value)) return "DEMAND_DEPOSIT";
  return "OTHER";
}

export function parseMoney(value: string): number | null {
  const clean = compact(value)
    .replaceAll(",", "")
    .replace(/[원₩\s]/g, "")
    .replace(/^\((.+)\)$/, "-$1");
  if (!clean || clean === "-" || !/^-?\d+(?:\.\d+)?$/.test(clean)) return null;
  const amount = Number(clean);
  return Number.isFinite(amount) ? amount : null;
}

export function normalizeTransactionRows(input: {
  institution: string;
  identifierLast4: string;
  range: { start: string; end: string };
  rows: IbkTransactionTableRow[];
}): IbkPersonalOpenbankTransaction[] {
  const output: IbkPersonalOpenbankTransaction[] = [];
  for (const row of input.rows) {
    const occurredOn = normalizeDate(row.dateText);
    if (!occurredOn) continue;
    const ymd = occurredOn.replaceAll("-", "");
    if (ymd < input.range.start || ymd > input.range.end) continue;

    const depositAmount = Math.abs(parseMoney(row.depositText) ?? 0);
    const withdrawalAmount = Math.abs(parseMoney(row.withdrawalText) ?? 0);
    if (depositAmount === 0 && withdrawalAmount === 0) continue;
    const direction = depositAmount > 0 ? "DEPOSIT" : "WITHDRAWAL";
    const timeText = normalizeTime(row.timeText);
    const transactionAt = timeText
      ? new Date(`${occurredOn}T${timeText}+09:00`).toISOString()
      : null;
    const description = maskSensitiveDigits(row.descriptionText) || "은행 거래";
    const counterpartyMasked = nullableMasked(row.counterpartyText);
    const branchName = nullableMasked(row.branchText);
    const balanceAfterTransaction = parseMoney(row.balanceText);
    const sourceMaterial = JSON.stringify({
      institution: compact(input.institution),
      identifierLast4: input.identifierLast4,
      transactionAt: transactionAt ?? occurredOn,
      depositAmount,
      withdrawalAmount,
      balanceAfterTransaction,
      description,
      counterpartyMasked,
      branchName
    });
    output.push({
      transactionAt,
      occurredOn,
      timeText,
      direction,
      depositAmount,
      withdrawalAmount,
      balanceAfterTransaction,
      description,
      counterpartyMasked,
      branchName,
      sourceHash: createHash("sha256").update(sourceMaterial).digest("hex")
    });
  }
  return deduplicateTransactions(output);
}

export function assertMaskedCollection(accounts: IbkPersonalOpenbankAccount[]): void {
  for (const account of accounts) {
    if (account.accountNoMasked !== accountMask(account.identifierLast4)) {
      throw new Error("IBK collection contains an unmasked account identifier.");
    }
    assertMaskedText(account.institution);
    assertMaskedText(account.productName);
    assertMaskedText(account.accountName);
    for (const transaction of account.transactions) {
      assertMaskedText(transaction.description);
      assertMaskedText(transaction.counterpartyMasked);
      assertMaskedText(transaction.branchName);
    }
  }
}

function assertMaskedText(value: string | null): void {
  if (!value) return;
  const matches = value.match(KOREAN_ACCOUNT_NUMBER) ?? [];
  if (matches.some((candidate) => candidate.replace(/\D/g, "").length > 4)) {
    throw new Error("IBK collection contains a long numeric identifier.");
  }
}

function deduplicateTransactions(
  transactions: IbkPersonalOpenbankTransaction[]
): IbkPersonalOpenbankTransaction[] {
  const unique = new Map<string, IbkPersonalOpenbankTransaction>();
  for (const transaction of transactions) unique.set(transaction.sourceHash, transaction);
  return [...unique.values()].sort((left, right) =>
    (right.transactionAt ?? right.occurredOn).localeCompare(left.transactionAt ?? left.occurredOn)
  );
}

function normalizeDate(value: string): string | null {
  const digits = compact(value).match(/(20\d{2})\D?(\d{1,2})\D?(\d{1,2})/);
  if (!digits) return null;
  const normalized = `${digits[1]}-${digits[2].padStart(2, "0")}-${digits[3].padStart(2, "0")}`;
  const parsed = new Date(`${normalized}T00:00:00Z`);
  return Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== normalized
    ? null
    : normalized;
}

function normalizeTime(value: string): string | null {
  const digits = compact(value).match(/(?:^|\s)(\d{1,2})[:시](\d{2})(?:[:분](\d{2}))?/);
  if (!digits) return null;
  const hour = Number(digits[1]);
  const minute = Number(digits[2]);
  const second = Number(digits[3] ?? "0");
  if (hour > 23 || minute > 59 || second > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`;
}

function nullableMasked(value: string): string | null {
  const clean = maskSensitiveDigits(value);
  return clean && clean !== "-" ? clean : null;
}

function compact(value: string): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}
