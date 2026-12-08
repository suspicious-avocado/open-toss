// 카드값: 카드별·달별 사용액과 계좌 목록에서의 분리.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.OPEN_TOSS_DATA = mkdtempSync(join(tmpdir(), "open-toss-cards-"));
const { all } = await import("../src/core/db.ts");
const ledger = await import("../src/core/ledger.ts");

const month = ledger.today().slice(0, 7);
const [year, monthNo] = month.split("-").map(Number);
const before = (n: number) => new Date(Date.UTC(year, monthNo - 1 - n, 1)).toISOString().slice(0, 7);

test("카드값은 카드 승인만 카드별로 더하고, 취소는 빼고, 안 쓴 카드는 0원으로 둔다", () => {
  const [bank, a, b, unused] = ledger.upsertAccounts([
    { institution: "시험은행", kind: "bank", name: "통장", numberTail: "1111", balance: 1_000_000 },
    { institution: "시험카드", kind: "card", name: "같은 이름 카드", numberTail: "4242", balance: 0 },
    { institution: "시험카드", kind: "card", name: "같은 이름 카드", numberTail: "9999", balance: 0 },
    { institution: "시험카드", kind: "card", name: "안 쓰는 카드", numberTail: "0001", balance: 0 },
  ]);
  ledger.upsertTransactions(bank.id, [{ occurredAt: `${month}-01 09:00`, amount: -500_000, description: "카드 결제대금" }]);
  ledger.upsertTransactions(a.id, [
    { occurredAt: `${month}-01 12:00`, amount: -30_000, description: "식당" },
    { occurredAt: `${month}-01 13:00`, amount: -12_000, description: "취소될 결제" },
    { occurredAt: `${month}-01 13:30`, amount: 12_000, description: "취소될 결제" },
    { occurredAt: `${before(1)}-15 12:00`, amount: -70_000, description: "지난달 결제" },
    { occurredAt: `${before(9)}-15 12:00`, amount: -1_000, description: "오래전 결제" },
  ]);
  ledger.upsertTransactions(b.id, [{ occurredAt: `${month}-01 18:00`, amount: -8_000, description: "편의점" }]);

  const usage = ledger.cardUsage();
  assert.equal(usage.month, month);
  assert.equal(usage.total, 38_000); // 통장에서 빠진 카드 결제대금은 세지 않는다
  assert.deepEqual(usage.cards.map((c) => [c.id, c.amount, c.count]), [[a.id, 30_000, 3], [b.id, 8_000, 1], [unused.id, 0, 0]]);
  // 여섯 달만 보여 주고, 카드를 쓰기 전의 빈 달은 뺀다.
  assert.deepEqual(usage.monthly, [{ month: before(1), amount: 70_000 }, { month, amount: 38_000 }]);

  const last = ledger.cardUsage(before(1));
  assert.deepEqual([last.month, last.total, last.cards[0].id, last.cards[0].amount], [before(1), 70_000, a.id, 70_000]);
  assert.equal(last.monthly.at(-1)!.month, month); // 달별 흐름은 늘 이번 달에서 끝난다

  assert.equal(ledger.overview().cardUsage.total, 38_000);
  assert.equal(ledger.overview().cash, 1_000_000); // 카드는 현금에 넣지 않는다
});

test("거래를 카드 한 장으로 좁힐 수 있다 (이름이 같은 카드도 섞이지 않는다)", () => {
  const rows = all<{ account_id: string; n: number }>(
    "SELECT account_id, COUNT(*) AS n FROM v_txn WHERE account_kind = 'card' AND month = ? GROUP BY account_id ORDER BY n DESC", month,
  );
  assert.deepEqual(rows.map((r) => r.n), [3, 1]);
});

test("카드가 없으면 카드값은 비어 있다", async () => {
  const { run } = await import("../src/core/db.ts");
  run("DELETE FROM txn"); run("DELETE FROM account");
  assert.deepEqual(ledger.cardUsage(), { month, total: 0, cards: [], monthly: [] });
});
