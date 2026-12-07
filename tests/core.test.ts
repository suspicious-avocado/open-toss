import { test } from "node:test";
import assert from "node:assert/strict";
import { SEED_CATEGORIES } from "../src/core/categories.ts";
import { buildCandidates, decide, sanitizeText, inputHash, type PendingTxn } from "../src/core/classify-compute.ts";
import { futureValue, requiredMonthly, loanPayment, principalForPayment, simulateRunway, simulateHomePurchase, simulateRetirement, simulateGoal } from "../src/core/simulate.ts";

const out: PendingTxn = { id: "t1", occurredAt: "2026-11-03 12:10", amount: -5600, description: "스타벅스 강남R점", accountKind: "bank" };
const cands = buildCandidates(out, SEED_CATEGORIES, new Map());
const key = (id: string) => cands.find((c) => c.categoryId === id)!.key;

test("후보: 분류 대기는 빼고, 소득 분류는 입금에만 낸다", () => {
  assert.ok(!cands.some((c) => c.categoryId === "pending"));
  assert.ok(!cands.some((c) => c.categoryId.startsWith("income")));
  const inflow = buildCandidates({ ...out, amount: 5000 }, SEED_CATEGORIES, new Map());
  assert.ok(inflow.some((c) => c.categoryId === "income.salary"));
  // 같은 분류는 입금·출금 후보에서 같은 키를 갖는다.
  assert.equal(inflow.find((c) => c.categoryId === "food.cafe")!.key, key("food.cafe"));
  assert.equal(cands.find((c) => c.categoryId === "food.cafe")!.path, "식비 › 카페·간식");
});

test("판정: 기준 확률 이상이면 그 분류에 배정", () => {
  const d = decide([{ key: key("food.cafe"), p: 0.93 }], cands, SEED_CATEGORIES);
  assert.deepEqual([d.outcome, d.categoryId, d.basis], ["APPLIED", "food.cafe", "DIRECT"]);
});

test("판정: 같은 가지에 확률이 나뉘면 상위 분류로 묶는다", () => {
  const d = decide([{ key: key("food.cafe"), p: 0.5 }, { key: key("food.dining"), p: 0.4 }], cands, SEED_CATEGORIES);
  assert.deepEqual([d.outcome, d.categoryId, d.basis, d.probability], ["APPLIED", "food", "ROLLUP", 0.9]);
});

test("판정: 다른 가지에 나뉘면 보류하고 제안만 남긴다", () => {
  const d = decide([{ key: key("food.cafe"), p: 0.5 }, { key: key("shopping.online"), p: 0.45 }], cands, SEED_CATEGORIES);
  assert.deepEqual([d.outcome, d.categoryId], ["LOW_CONFIDENCE", "food.cafe"]);
});

test("판정: unknown이 가장 유력하거나 답이 없으면 배정하지 않는다", () => {
  assert.equal(decide([{ key: "unknown", p: 0.7 }, { key: key("family"), p: 0.3 }], cands, SEED_CATEGORIES).outcome, "NO_MATCH");
  assert.equal(decide([{ key: "zzz", p: 1 }], cands, SEED_CATEGORIES).outcome, "NO_MATCH");
});

test("판정: 확률 합이 1을 넘으면 정규화해 과신을 막는다", () => {
  const d = decide([{ key: key("food.cafe"), p: 0.9 }, { key: key("shopping.online"), p: 0.9 }], cands, SEED_CATEGORIES);
  assert.equal(d.outcome, "LOW_CONFIDENCE");
});

test("가리기: 긴 숫자열과 마스킹 꼬리를 지운다", () => {
  assert.equal(sanitizeText("홍길동 110-234-567890"), "홍길동 ####");
  assert.equal(sanitizeText("현대카드 ****1234"), "현대카드 ****");
  assert.equal(sanitizeText("GS25 역삼2점"), "GS25 역삼2점");
});

test("입력 해시: 예시가 바뀌면 달라진다", () => {
  const withExample = buildCandidates(out, SEED_CATEGORIES, new Map([["food.cafe", ["스타벅스"]]]));
  assert.notEqual(inputHash(out, cands), inputHash(out, withExample));
  assert.equal(inputHash(out, cands), inputHash(out, buildCandidates(out, SEED_CATEGORIES, new Map())));
});

test("미래가치와 필요 월 저축액은 서로 역이다", () => {
  const need = requiredMonthly(100_000_000, 10_000_000, 0.04, 60);
  assert.ok(Math.abs(futureValue(10_000_000, need, 0.04, 60) - 100_000_000) < 1);
  assert.equal(futureValue(1000, 100, 0, 12), 2200);
});

test("대출 상환액: 3억, 연 4.5%, 30년 → 월 약 152만원", () => {
  const p = loanPayment(300_000_000, 0.045, 30);
  assert.ok(Math.abs(p - 1_520_056) < 50, String(p));
  assert.ok(Math.abs(principalForPayment(p, 0.045, 30) - 300_000_000) < 1);
});

test("생존 기간: 수익 0%면 자산÷지출", () => {
  const r = simulateRunway({ liquidAssets: 24_000_000, monthlyExpense: 2_000_000, annualReturn: 0 });
  assert.equal(r.months, 12);
  assert.equal(simulateRunway({ liquidAssets: 1e9, monthlyExpense: 1_000_000, annualReturn: 0.03 }).sustainable, true);
});

test("주택 구매: DSR이 LTV보다 먼저 한도를 막는 경우", () => {
  const r = simulateHomePurchase({ price: 1_500_000_000, years: 3, currentAssets: 200_000_000, annualIncome: 60_000_000, monthlySaving: 2_000_000 });
  assert.equal(r.loanLimitedBy, "DSR(소득 대비 상환액)");
  assert.ok(r.maxLoan < 1_500_000_000 * 0.7);
  assert.equal(r.feasible, false);
  assert.equal(r.equityGap, r.equityNeeded - r.projectedEquity);
  // 연 6천만 × 40% ÷ 12 = 월 200만원 상환 여력
  assert.ok(Math.abs(principalForPayment(2_000_000, 0.06, 30) - r.maxLoan) < 2);
});

test("은퇴: 필요한 만큼 모으면 궤도에 오른다", () => {
  const base = { currentAge: 35, retireAge: 50, currentAssets: 100_000_000, monthlyExpenseInRetirement: 3_000_000 };
  const r = simulateRetirement(base);
  assert.equal(r.onTrack, false);
  const r2 = simulateRetirement({ ...base, currentMonthlySaving: r.requiredMonthlySaving + 1 });
  assert.equal(r2.onTrack, true);
});

test("목표: 현재 속도로의 달성 시점", () => {
  const r = simulateGoal({ targetAmount: 12_000_000, months: 6, currentAssets: 0, monthlySaving: 1_000_000, annualReturn: 0 });
  assert.equal(r.monthsAtCurrentPace, 12);
  assert.equal(r.requiredMonthlySaving, 2_000_000);
});
