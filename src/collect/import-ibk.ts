// 기업은행 수집 결과를 로컬 원장에 넣는다. 계좌번호는 끝 4자리만 저장한다.
import { get } from "../core/db.ts";
import {
  accountKey, upsertAccounts, upsertLoans, upsertTransactions,
  type AccountInput,
} from "../core/ledger.ts";
import { assertMaskedCollection } from "../connectors/ibk-openbank/normalize.ts";
import type {
  IbkPersonalOpenbankAccount, IbkPersonalOpenbankCollection, IbkPersonalOpenbankTransaction,
} from "../connectors/ibk-openbank/types.ts";

export type IbkImportResult = { accounts: number; loans: number; inserted: number; duplicates: number };

function kindOf(account: IbkPersonalOpenbankAccount): AccountInput["kind"] {
  if (account.accountType === "SAVINGS" || account.accountType === "TIME_DEPOSIT") return "savings";
  if (account.accountType === "LOAN" || account.accountType === "CREDIT_LINE") return "loan";
  if (account.accountType === "DEMAND_DEPOSIT") return "bank";
  return "other";
}

function occurredAt(txn: IbkPersonalOpenbankTransaction): string {
  if (txn.transactionAt) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(txn.transactionAt));
    const pick = (type: string) => parts.find((part) => part.type === type)?.value;
    const year = pick("year"), month = pick("month"), day = pick("day"), hour = pick("hour"), minute = pick("minute");
    if (year && month && day && hour && minute) return `${year}-${month}-${day} ${hour}:${minute}`;
  }
  return `${txn.occurredOn} 00:00`;
}

/** 마스킹 검증을 통과한 수집분만 적재한다. 같은 금융기관의 끝자리가 겹치면 합치지 않고 실패한다. */
export function importIbkCollection(collection: IbkPersonalOpenbankCollection): IbkImportResult {
  assertMaskedCollection(collection.accounts);
  const suffixes = collection.accounts.map((account) => `${account.institution}|${account.identifierLast4}`);
  if (new Set(suffixes).size !== suffixes.length) throw new Error("끝자리가 같은 계좌가 둘 이상이라 적재하지 않습니다.");

  let inserted = 0, duplicates = 0, loans = 0;
  for (const account of collection.accounts) {
    const institution = account.institution;
    const name = account.accountName || account.productName;
    const kind = kindOf(account);
    const id = accountKey(institution, name, account.identifierLast4);
    const previous = get<{ balance: number }>("SELECT balance FROM account WHERE id = ?", id);
    const balance = kind === "loan" ? 0 : (account.balance ?? previous?.balance ?? 0);
    const [saved] = upsertAccounts([{
      institution, kind, name, numberTail: account.identifierLast4, balance,
    }]);
    if (kind === "loan" && account.balance != null) {
      upsertLoans([{ institution, name: `${name} ${account.identifierLast4}`, balance: Math.abs(account.balance) }]);
      loans += 1;
    }
    if (!account.transactions.length) continue;
    const counts = upsertTransactions(saved.id, account.transactions.map((txn) => ({
      occurredAt: occurredAt(txn),
      amount: txn.depositAmount - txn.withdrawalAmount,
      description: txn.description,
      counterparty: txn.counterpartyMasked ?? undefined,
      balanceAfter: txn.balanceAfterTransaction ?? undefined,
    })));
    inserted += counts.inserted;
    duplicates += counts.duplicates;
  }
  return { accounts: collection.accounts.length, loans, inserted, duplicates };
}
