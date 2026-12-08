// 현대카드 승인 내역을 로컬 원장에 넣는다. 카드번호는 끝 4자리만 저장하고, 잔액은 현금에 넣지 않는다.
import { tx } from "../core/db.ts";
import { upsertAccounts, upsertTransactions } from "../core/ledger.ts";
import type { HyundaiApprovalRecord } from "../connectors/hyundai-card/types.ts";

export type HyundaiImportResult = { cards: number; inserted: number; duplicates: number };

const LONG_NUMBER = /(?<!\d)(?:\d[\d\s-]{5,}\d)(?!\d)/;

type ReadyCard = {
  last4: string;
  name: string;
  txns: { occurredAt: string; amount: number; description: string }[];
};

/** 끝자리가 같은 카드의 상품명이 다르면 합치지 않고 실패한다. 검증이 끝난 뒤에만 적재한다. */
export function importHyundaiApprovals(records: HyundaiApprovalRecord[]): HyundaiImportResult {
  const groups = new Map<string, { name: string; txns: ReadyCard["txns"] }>();
  for (const record of records) {
    const item = record.normalized;
    const last4 = item.cardNoMasked.slice(-4);
    if (!/^\d{4}$/.test(last4) || item.cardNoMasked !== `****-****-****-${last4}`) {
      throw new Error("카드번호는 끝 4자리만 적재할 수 있습니다.");
    }
    const product = item.detail.cardProductName.trim();
    const txn = {
      occurredAt: item.approvedAt,
      amount: item.cancelStatus === "취소" ? item.amount : -item.amount,
      description: maskText(item.merchantName),
    };
    const existing = groups.get(last4);
    if (!existing) {
      groups.set(last4, { name: product, txns: [txn] });
      continue;
    }
    if (product && existing.name && product !== existing.name) {
      throw new Error("끝자리가 같은 카드의 상품명이 달라 적재하지 않습니다.");
    }
    if (!existing.name && product) existing.name = product;
    existing.txns.push(txn);
  }

  const ready: ReadyCard[] = [...groups].map(([last4, group]) => ({
    last4,
    name: maskText(group.name || "현대카드"),
    txns: group.txns,
  }));
  return tx(() => {
    let inserted = 0;
    let duplicates = 0;
    for (const card of ready) {
      const [saved] = upsertAccounts([{
        institution: "현대카드", kind: "card", name: card.name, numberTail: card.last4, balance: 0,
      }]);
      const counts = upsertTransactions(saved.id, card.txns);
      inserted += counts.inserted;
      duplicates += counts.duplicates;
    }
    return { cards: ready.length, inserted, duplicates };
  });
}

function maskText(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim();
  const masked = compact.replace(new RegExp(LONG_NUMBER.source, "g"), (candidate) => {
    const digits = candidate.replace(/\D/g, "");
    if (digits.length < 7) return candidate;
    return `****${digits.slice(-4)}`;
  });
  if (LONG_NUMBER.test(masked)) throw new Error("카드 적요에 긴 번호가 남아 적재하지 않습니다.");
  return masked;
}
