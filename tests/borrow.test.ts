// "돈이 필요할 때" 계산: 상환액, DSR, 후보별 한도, 경로, 규칙 표.
import { test } from "node:test";
import assert from "node:assert/strict";
import { debtService, LOAN_KINDS, planBorrowing, repaymentOf, type Candidate } from "../src/core/borrow.ts";
import { LOAN_RULES, loanRulesUsed } from "../src/core/loan-rules.ts";

const source = { title: "시험용 공시", url: "https://example.com/rates", asOf: "2026-12-01" };
const candidate = (over: Partial<Candidate> & Pick<Candidate, "name" | "kind">): Candidate => ({
  lenderTier: "bank", rateMin: 0.05, rateMax: 0.06, termMonths: 12, repayment: "interestOnly", source, ...over,
});
const round = (r: { monthlyPayment: number; totalInterest: number; atMaturity: number }) => [Math.round(r.monthlyPayment), Math.round(r.totalInterest), Math.round(r.atMaturity)];

test("규칙 표: 모든 항목에 값, 공식 출처 주소, 확인한 날짜가 있다", () => {
  const entries = Object.entries(LOAN_RULES);
  assert.ok(entries.length >= 8);
  for (const [key, rule] of entries) {
    assert.ok(rule.value !== undefined && rule.value !== null, `${key}: 값`);
    assert.ok(rule.label.length > 3, `${key}: 설명`);
    assert.ok(rule.source.title.length > 5, `${key}: 출처 이름`);
    assert.match(rule.source.url, /^https:\/\/([\w-]+\.)*(go\.kr|or\.kr|korea\.kr)\//, `${key}: 공공기관 주소`);
    assert.match(rule.asOf, /^\d{4}-\d{2}-\d{2}$/, `${key}: 확인한 날짜`);
    assert.ok(!Number.isNaN(Date.parse(rule.asOf)), `${key}: 날짜 형식`);
  }
  // 도구 결과에는 항목마다 출처와 확인한 날짜가 함께 실린다.
  assert.deepEqual(loanRulesUsed().map((r) => [r.key, r.asOf, r.source.url]), entries.map(([key, rule]) => [key, rule.asOf, rule.source.url]));
  // DSR 예외로 계산하는 종류는 규칙 표의 목록과 같다.
  assert.deepEqual(Object.entries(LOAN_KINDS).filter(([, k]) => k.dsr === "exempt").map(([kind]) => kind).sort(), [...LOAN_RULES.dsrExemptKinds.value].sort());
  assert.equal(LOAN_RULES.maxLegalRate.value, 0.2);
});

test("상환액: 원리금균등, 이자만 내기, 만기일시를 손으로 계산한 값과 맞춘다", () => {
  // 1,200만원, 연 6%, 12개월 원리금균등: 월 12,000,000×0.005÷(1−1.005⁻¹²) = 1,032,797원, 이자 합 393,566원.
  assert.deepEqual(round(repaymentOf(12_000_000, 0.06, 12, "amortizing")), [1_032_797, 393_566, 0]);
  assert.deepEqual(round(repaymentOf(12_000_000, 0, 12, "amortizing")), [1_000_000, 0, 0]);
  // 1,000만원, 연 6%, 24개월 이자만: 월 50,000원, 이자 합 120만원, 만기에 원금 1,000만원.
  assert.deepEqual(round(repaymentOf(10_000_000, 0.06, 24, "interestOnly")), [50_000, 1_200_000, 10_000_000]);
  // 1,000만원, 연 12%, 12개월 만기일시(월 복리): 이자 10,000,000×(1.01¹²−1) = 1,268,250원.
  assert.deepEqual(round(repaymentOf(10_000_000, 0.12, 12, "bullet")), [0, 1_268_250, 11_268_250]);
});

test("DSR: 월 상환액을 아는 대출은 그대로 쓰고, 모르면 5년에 나눠 갚는다고 어림해 가정에 적는다", () => {
  const loans = [
    { name: "전세대출", balance: 20_000_000, rate: 0.04, monthlyPayment: 500_000 },   // 500,000×12 = 600만원
    { name: "신용대출", balance: 10_000_000, rate: 0.05 },                              // 1,000만÷5 + 50만 = 250만원
    { name: "가족에게 빌린 돈", balance: 5_000_000 },                                   // 500만÷5 = 100만원 (이자 모름)
    { name: "다 갚은 대출", balance: 0, monthlyPayment: 300_000 },
  ];
  const d = debtService({ annualIncome: 50_000_000, loans });
  assert.deepEqual(d.loans.map((l) => [l.annualRepayment, l.basis]), [[6_000_000, "monthlyPayment"], [2_500_000, "estimated"], [1_000_000, "estimatedWithoutRate"]]);
  assert.deepEqual([d.totalBalance, d.annualRepayment, d.monthlyRepayment], [35_000_000, 9_500_000, 791_667]);
  assert.equal(d.dsr, 0.19);              // 950만 ÷ 5,000만
  assert.equal(d.annualRoom, 10_500_000); // 5,000만 × 40% − 950만
  assert.equal(d.assumptions.length, 2);
  // 한도를 주면 그 한도로 여력을 본다. 이미 넘었으면 0.
  assert.equal(debtService({ annualIncome: 50_000_000, loans, dsrCap: 0.5 }).annualRoom, 15_500_000);
  assert.equal(debtService({ annualIncome: 10_000_000, loans }).annualRoom, 0);
});

test("연소득을 모르면 DSR을 짐작하지 않고 모름으로 돌려준다", () => {
  const loans = [{ name: "신용대출", balance: 90_000_000, monthlyPayment: 500_000 }];
  for (const annualIncome of [undefined, null, 0, -1, Number.NaN]) {
    const d = debtService({ loans, annualIncome });
    assert.deepEqual([d.annualIncome, d.dsr, d.annualRoom], [null, null, null]);
    assert.equal(d.annualRepayment, 6_000_000);
  }
  const plan = planBorrowing({ amount: 50_000_000, loans, candidates: [candidate({ name: "신용대출 A", kind: "bank_credit" })] });
  assert.equal(plan.dsr.enforced, false);
  assert.deepEqual([plan.candidates[0].usableAmount, plan.candidates[0].limits.dsr, plan.candidates[0].dsrAfter, plan.route.dsrAfter], [50_000_000, null, null, null]);
  assert.ok(plan.assumptions.some((a) => a.includes("연소득을 몰라")));
});

test("후보: 필요 금액, 상품 한도, 담보 한도, DSR 여력 가운데 가장 작은 값까지만 쓴다", () => {
  // 연소득 6,000만원, 기존 대출 연 600만원(DSR 10%). 은행 한도 40%까지 남은 여력은 연 1,800만원.
  const base = { annualIncome: 60_000_000, loans: [{ name: "기존 대출", balance: 90_000_000, monthlyPayment: 500_000 }] };
  const credit = candidate({ name: "신용대출", kind: "bank_credit" });
  // 신용대출은 DSR에서 원금을 5년에 나눠 갚는 것으로 본다: 1원당 1/5 + 6% = 0.26 → 1,800만 ÷ 0.26 = 69,230,769원.
  const within = planBorrowing({ ...base, amount: 50_000_000, candidates: [credit] }).candidates[0];
  assert.deepEqual([within.usableAmount, within.limitedBy, within.limits.dsr], [50_000_000, "need", 69_230_769]);
  assert.equal(within.dsrAfter, 0.3167); // (600만 + 5,000만×0.26) ÷ 6,000만
  assert.deepEqual([within.monthlyPayment, within.totalInterest], [{ min: 208_333, max: 250_000 }, { min: 2_500_000, max: 3_000_000 }]);
  const byDsr = planBorrowing({ ...base, amount: 80_000_000, candidates: [credit] }).candidates[0];
  assert.deepEqual([byDsr.usableAmount, byDsr.limitedBy], [69_230_769, "dsr"]);
  assert.equal(byDsr.dsrAfter, 0.4);
  const byProduct = planBorrowing({ ...base, amount: 50_000_000, candidates: [{ ...credit, maxAmount: 30_000_000 }] }).candidates[0];
  assert.deepEqual([byProduct.usableAmount, byProduct.limitedBy], [30_000_000, "candidateLimit"]);

  // 예·적금 담보대출: 잔액 2,000만원 × 95% = 1,900만원. DSR 한도를 따지지 않는다.
  const deposit = planBorrowing({
    ...base, amount: 50_000_000, collateral: { depositBalance: 20_000_000 },
    candidates: [candidate({ name: "예금담보", kind: "deposit_secured", collateralRatio: 0.95, rateMin: 0.04, rateMax: 0.04 })],
  }).candidates[0];
  assert.deepEqual([deposit.usableAmount, deposit.limitedBy, deposit.countsTowardDsr, deposit.dsrAfter], [19_000_000, "collateral", false, 0.1]);
  // 비율을 모르면 담보 가액 전체를 상한으로만 보고, 그 사실과 확인할 것을 알려 준다.
  const unknownRatio = planBorrowing({ ...base, amount: 50_000_000, collateral: { depositBalance: 20_000_000 }, candidates: [candidate({ name: "예금담보", kind: "deposit_secured" })] }).candidates[0];
  assert.equal(unknownRatio.usableAmount, 20_000_000);
  assert.ok(unknownRatio.flags.some((f) => f.includes("담보 가액 전체를 상한")) && unknownRatio.missing.some((m) => m.includes("담보인정비율")));
  // 담보 가액을 모르면 계산에서 빼고 물어볼 것으로 남긴다.
  const insurance = planBorrowing({ ...base, amount: 50_000_000, candidates: [candidate({ name: "보험계약대출", kind: "insurance_policy", lenderTier: "insurer" })] });
  assert.deepEqual([insurance.candidates[0].feasible, insurance.route.steps.length, insurance.missing], [false, 0, ["보험 해지환급금"]]);

  // 주택담보: 시세 5억, 기존 주담대 1.5억. 규제지역 여부를 모르면 40%로 낮게 잡는다: 5억×40% − 1.5억 = 5,000만원.
  const home = { homeValue: 500_000_000, existingMortgage: 150_000_000 };
  const mortgage = candidate({ name: "주택담보대출", kind: "mortgage_backed", repayment: "amortizing", termMonths: 120 });
  const strict = planBorrowing({ annualIncome: 200_000_000, amount: 300_000_000, collateral: home, candidates: [mortgage] }).candidates[0];
  assert.deepEqual([strict.limits.collateral, strict.usableAmount, strict.limitedBy], [50_000_000, 50_000_000, "collateral"]);
  assert.ok(strict.missing.includes("집이 규제지역에 있는지"));
  const loose = planBorrowing({ annualIncome: 200_000_000, amount: 300_000_000, collateral: home, homeInRegulatedArea: false, candidates: [mortgage] }).candidates[0];
  assert.equal(loose.limits.collateral, 200_000_000); // 5억×70% − 1.5억
});

const ROUTE: Candidate[] = [
  candidate({ name: "카드론", kind: "card_loan", lenderTier: "card", rateMin: 0.12, rateMax: 0.16, termMonths: 24, repayment: "amortizing" }),
  candidate({ name: "은행 신용대출", kind: "bank_credit", rateMin: 0.05, rateMax: 0.06, termMonths: 36, repayment: "amortizing", maxAmount: 15_000_000 }),
  candidate({ name: "예금담보대출", kind: "deposit_secured", rateMin: 0.035, rateMax: 0.035, collateralRatio: 0.9 }),
];
const ROUTE_BASE = { amount: 30_000_000, loans: [{ name: "기존 대출", balance: 80_000_000, monthlyPayment: 400_000 }], collateral: { depositBalance: 10_000_000 } };

test("경로: 싼 후보부터 한도 안에서 채우고, 월 상환액과 총이자를 범위로 더한다", () => {
  const plan = planBorrowing({ ...ROUTE_BASE, annualIncome: 50_000_000, candidates: ROUTE });
  assert.equal(plan.dsr.enforced, true); // 8,000만 + 3,000만 > 1억
  assert.deepEqual(plan.route.steps.map((s) => [s.order, s.name, s.amount, s.limitedBy]), [
    [1, "예금담보대출", 9_000_000, "collateral"], [2, "은행 신용대출", 15_000_000, "candidateLimit"], [3, "카드론", 6_000_000, "need"],
  ]);
  assert.deepEqual([plan.route.covered, plan.route.uncovered, plan.route.note], [30_000_000, 0, null]);
  // 예금담보: 900만×3.5%÷12 = 26,250원. 신용 1,500만 36개월: 449,563~456,329원. 카드론 600만 24개월: 282,441~293,779원.
  assert.deepEqual(plan.route.steps.map((s) => s.monthlyPayment), [{ min: 26_250, max: 26_250 }, { min: 449_563, max: 456_329 }, { min: 282_441, max: 293_779 }]);
  assert.deepEqual(plan.route.monthlyPayment, { min: 758_254, max: 776_358 });
  assert.deepEqual(plan.route.totalInterest, { min: 315_000 + 1_184_284 + 778_580, max: 315_000 + 1_427_846 + 1_050_688 });
  assert.deepEqual(plan.route.atMaturity, { min: 9_000_000, max: 9_000_000 });
  // 받은 뒤 DSR: 예금담보는 빼고, 신용대출과 카드론의 연 납입액(최고 금리)을 더한다.
  assert.deepEqual(plan.route.steps.map((s) => s.dsrAfter), [0.096, 0.2055, 0.276]);
  assert.equal(plan.route.dsrAfter, 0.276);
  assert.ok(plan.candidates[0].flags.includes("2금융·카드 대출은 신용점수에 불리하게 작용할 수 있습니다."));
  assert.ok(plan.rules.every((r) => r.asOf && r.source.url));
});

test("경로: DSR 여력이 모자라면 그만큼만 쓰고 남은 금액을 알려 준다", () => {
  // 연소득 2,000만원: 은행 한도 40%까지 연 320만원, 카드사 한도 50%까지 그 뒤로 연 200만원이 남는다.
  const plan = planBorrowing({ ...ROUTE_BASE, annualIncome: 20_000_000, candidates: ROUTE });
  assert.deepEqual(plan.route.steps.map((s) => [s.name, s.amount, s.limitedBy]), [
    ["예금담보대출", 9_000_000, "collateral"], ["은행 신용대출", 8_765_604, "dsr"], ["카드론", 3_403_923, "dsr"],
  ]);
  assert.equal(plan.route.uncovered, 8_830_473);
  assert.ok(plan.route.note?.includes("8,830,473원이 모자랍니다"));
  assert.equal(plan.route.steps[1].dsrAfter, 0.4);
  assert.equal(plan.route.dsrAfter, 0.5);
  // 한도를 직접 주면 모든 후보에 그 값을 쓴다.
  const tight = planBorrowing({ ...ROUTE_BASE, annualIncome: 20_000_000, candidates: ROUTE, dsrCap: 0.3 });
  assert.deepEqual(tight.route.steps.map((s) => s.name), ["예금담보대출", "은행 신용대출"]);
  assert.equal(tight.route.dsrAfter, 0.3);
});

test("경로: 총대출이 1억원 이하면 DSR로 줄이지 않고, 300만원 이하 소액 신용대출은 DSR을 따지지 않는다", () => {
  const credit = candidate({ name: "신용대출", kind: "bank_credit" });
  const small = planBorrowing({ amount: 20_000_000, annualIncome: 10_000_000, loans: [{ name: "기존", balance: 30_000_000, monthlyPayment: 600_000 }], candidates: [credit] });
  assert.deepEqual([small.dsr.enforced, small.route.steps[0].amount, small.route.uncovered], [false, 20_000_000, 0]);
  assert.ok(small.assumptions.some((a) => a.includes("차주단위 DSR 규제 대상이 아닌")));
  // 이미 DSR이 한도를 넘었어도 300만원까지는 잡힌다.
  const over = planBorrowing({ amount: 2_000_000, annualIncome: 10_000_000, loans: [{ name: "기존", balance: 120_000_000, monthlyPayment: 900_000 }], candidates: [credit] });
  assert.deepEqual([over.dsr.enforced, over.candidates[0].usableAmount, over.candidates[0].dsrBasis, over.candidates[0].countsTowardDsr], [true, 2_000_000, "smallCredit", false]);
  const big = planBorrowing({ amount: 20_000_000, annualIncome: 10_000_000, loans: [{ name: "기존", balance: 120_000_000, monthlyPayment: 900_000 }], candidates: [credit] });
  assert.deepEqual([big.route.steps[0].amount, big.route.uncovered], [3_000_000, 17_000_000]);
});

test("경로: 비용이 같으면 정해진 기준으로 가르고, 후보 순서를 바꿔도 결과가 같다", () => {
  const same = { rateMin: 0.07, rateMax: 0.09, maxAmount: 5_000_000 };
  const list = [
    candidate({ name: "나 캐피탈", kind: "savings_bank_capital", lenderTier: "savings_bank_capital", ...same }),
    candidate({ name: "나 은행", kind: "bank_credit", ...same }),
    candidate({ name: "가 은행", kind: "bank_credit", ...same }),
    candidate({ name: "다 은행", kind: "bank_credit", rateMin: 0.06, rateMax: 0.1, maxAmount: 5_000_000 }), // 가운데 값은 같고 최고 금리가 높다
    candidate({ name: "수수료 있는 은행", kind: "bank_credit", ...same, fees: { rate: 0.01 } }),
  ];
  const input = { amount: 22_000_000, annualIncome: 80_000_000 };
  const names = (candidates: Candidate[]) => planBorrowing({ ...input, candidates }).route.steps.map((s) => s.name);
  const expected = ["가 은행", "나 은행", "나 캐피탈", "다 은행", "수수료 있는 은행"];
  assert.deepEqual(names(list), expected);
  assert.deepEqual(names([...list].reverse()), expected);
  assert.deepEqual(names([list[3], list[0], list[4], list[2], list[1]]), expected);
  // 같은 입력이면 결과 전체가 같다.
  assert.deepEqual(planBorrowing({ ...input, candidates: list }), planBorrowing({ ...input, candidates: list }));
  const plan = planBorrowing({ ...input, candidates: list });
  assert.deepEqual([plan.route.steps.at(-1)!.amount, plan.route.steps.at(-1)!.fees, plan.route.fees], [2_000_000, 20_000, 20_000]);
});

test("말이 안 되는 입력: 법정 최고금리를 넘는 금리는 표시하고 경로에서 빼고, 잘못된 금액은 거절한다", () => {
  const plan = planBorrowing({
    amount: 10_000_000,
    candidates: [
      candidate({ name: "퍼센트로 잘못 넣음", kind: "bank_credit", rateMin: 5.5, rateMax: 6.5 }),
      candidate({ name: "최고금리 초과", kind: "savings_bank_capital", lenderTier: "savings_bank_capital", rateMin: 0.15, rateMax: 0.24 }),
      candidate({ name: "딱 20%", kind: "card_loan", lenderTier: "card", rateMin: 0.2, rateMax: 0.2 }),
      candidate({ name: "금리 뒤집힘", kind: "bank_credit", rateMin: 0.08, rateMax: 0.05 }),
      candidate({ name: "음수 금리", kind: "bank_credit", rateMin: -0.01, rateMax: 0.05 }),
      candidate({ name: "기간 0", kind: "bank_credit", termMonths: 0 }),
      candidate({ name: "음수 한도", kind: "bank_credit", maxAmount: -1 }),
      { ...candidate({ name: "없는 종류", kind: "bank_credit" }), kind: "pawn" as never },
    ],
  });
  assert.deepEqual(plan.candidates.map((c) => [c.feasible, c.overLegalMaxRate]), [[false, true], [false, true], [true, false], [false, false], [false, false], [false, false], [false, false], [false, false]]);
  assert.ok(plan.candidates[1].problems[0].includes("법정 최고금리(연 20%)"));
  assert.deepEqual(plan.route.steps.map((s) => s.name), ["딱 20%"]);
  for (const amount of [0, -5_000_000, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => planBorrowing({ amount, candidates: [] }), /0보다 큰 숫자/);
  assert.throws(() => planBorrowing({ amount: 1_000_000, candidates: [], dsrCap: 40 }), /DSR 한도/);
  // 후보가 없으면 전부 모자란 것으로 돌려준다.
  const empty = planBorrowing({ amount: 1_000_000, candidates: [] });
  assert.deepEqual([empty.route.steps.length, empty.route.uncovered], [0, 1_000_000]);
});
