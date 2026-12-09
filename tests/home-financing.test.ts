// "집을 살 때" 자금 계획: 살 때 드는 비용, 쓸 수 있는 내 돈, 대출 한도(LTV·DSR·금액 한도)와 모자란 금액, 규칙 표.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Candidate } from "../src/core/borrow.ts";
import { acquisitionTaxRate, brokerageFeeCap, collectOwnFunds, planHomeFinancing, purchaseCosts, type FundSource } from "../src/core/home-financing.ts";
import { HOME_RULES, homeRulesUsed } from "../src/core/home-rules.ts";
import { LOAN_RULES } from "../src/core/loan-rules.ts";

const source = { title: "시험용 공시", url: "https://example.com/mortgage", asOf: "2026-12-01" };
const mortgage = (over: Partial<Candidate> = {}): Candidate => ({ name: "은행 주택담보대출", kind: "mortgage_backed", lenderTier: "bank", rateMin: 0.04, rateMax: 0.05, termMonths: 360, repayment: "amortizing", source, ...over });
const cash = (amount: number): FundSource[] => [{ label: "입출금 통장", amount, category: "cash", counted: true }];
const amounts = (price: number, area?: number) => Object.fromEntries(purchaseCosts(price, area).items.map((i) => [i.key, i.amount]));

test("집 살 때의 규칙 표: 모든 항목에 값, 법령 출처 주소, 확인한 날짜가 있다", () => {
  const entries = Object.entries(HOME_RULES);
  assert.ok(entries.length >= 5);
  for (const [key, rule] of entries) {
    assert.ok(rule.value !== undefined && rule.value !== null, `${key}: 값`);
    assert.ok(rule.label.length > 3, `${key}: 설명`);
    assert.ok(rule.source.title.length > 5 && /제\d+조/.test(rule.source.title), `${key}: 출처 조문`);
    assert.match(rule.source.url, /^https:\/\/([\w-]+\.)*(go\.kr|or\.kr|korea\.kr)\//, `${key}: 공공기관 주소`);
    assert.match(rule.asOf, /^\d{4}-\d{2}-\d{2}$/, `${key}: 확인한 날짜`);
    assert.ok(!Number.isNaN(Date.parse(rule.asOf)), `${key}: 날짜 형식`);
  }
  assert.deepEqual(homeRulesUsed().map((r) => [r.key, r.asOf, r.source.url]), entries.map(([key, rule]) => [key, rule.asOf, rule.source.url]));
  // 중개보수 구간은 금액이 커지는 순서이고 마지막 구간은 위가 열려 있다.
  const brackets = HOME_RULES.brokerageFeeCaps.value;
  assert.deepEqual(brackets.map((b) => b.below), [50_000_000, 200_000_000, 900_000_000, 1_200_000_000, 1_500_000_000, null]);
  assert.deepEqual(brackets.map((b) => [b.rate, b.max ?? null]), [[0.006, 250_000], [0.005, 800_000], [0.004, null], [0.005, null], [0.006, null], [0.007, null]]);
});

test("취득세율: 6억 이하 1%, 9억 초과 3%, 그 사이는 (취득가액 × 2/3억 − 3)%를 소수점 넷째 자리까지", () => {
  assert.equal(acquisitionTaxRate(500_000_000), 0.01);
  assert.equal(acquisitionTaxRate(600_000_000), 0.01);
  assert.equal(acquisitionTaxRate(700_000_000), 0.0167);   // 7 × 2/3 − 3 = 1.6667%
  assert.equal(acquisitionTaxRate(750_000_000), 0.02);     // 7.5 × 2/3 − 3 = 2%
  assert.equal(acquisitionTaxRate(800_000_000), 0.0233);   // 8 × 2/3 − 3 = 2.3333%
  assert.equal(acquisitionTaxRate(900_000_000), 0.03);
  assert.equal(acquisitionTaxRate(900_000_001), 0.03);
  assert.equal(acquisitionTaxRate(1_500_000_000), 0.03);
});

test("살 때 드는 비용: 집값 구간마다 취득세, 지방교육세, 농어촌특별세, 중개보수 상한을 손으로 계산한 값과 맞춘다", () => {
  // 5억, 전용 84㎡: 취득세 1% 500만, 지방교육세 그 10% 50만, 농특세 비과세, 중개보수 0.4% 200만 → 750만원.
  assert.deepEqual(amounts(500_000_000, 84), { acquisitionTax: 5_000_000, localEducationTax: 500_000, ruralSpecialTax: 0, brokerageFee: 2_000_000 });
  assert.equal(purchaseCosts(500_000_000, 84).total, 7_500_000);
  // 7억, 전용 84.9㎡: 취득세 1.67% 1,169만, 지방교육세 116만 9천, 중개보수 0.4% 280만.
  assert.deepEqual(amounts(700_000_000, 84.9), { acquisitionTax: 11_690_000, localEducationTax: 1_169_000, ruralSpecialTax: 0, brokerageFee: 2_800_000 });
  // 10억, 전용 114㎡: 취득세 3% 3,000만, 지방교육세 300만, 농특세 0.2% 200만, 중개보수 0.5% 500만 → 4,000만원.
  assert.deepEqual(amounts(1_000_000_000, 114), { acquisitionTax: 30_000_000, localEducationTax: 3_000_000, ruralSpecialTax: 2_000_000, brokerageFee: 5_000_000 });
  assert.equal(purchaseCosts(1_000_000_000, 114).total, 40_000_000);
  // 전용 85㎡는 비과세, 85.01㎡부터 과세.
  assert.equal(amounts(1_000_000_000, 85).ruralSpecialTax, 0);
  assert.equal(amounts(1_000_000_000, 85.01).ruralSpecialTax, 2_000_000);
  // 중개보수 구간의 경계와 금액 한도.
  assert.deepEqual(brokerageFeeCap(40_000_000), { rate: 0.006, amount: 240_000, capped: false });
  assert.deepEqual(brokerageFeeCap(45_000_000), { rate: 0.006, amount: 250_000, capped: true });   // 27만 → 한도 25만
  assert.deepEqual(brokerageFeeCap(50_000_000), { rate: 0.005, amount: 250_000, capped: false });
  assert.deepEqual(brokerageFeeCap(180_000_000), { rate: 0.005, amount: 800_000, capped: true });  // 90만 → 한도 80만
  assert.deepEqual(brokerageFeeCap(200_000_000), { rate: 0.004, amount: 800_000, capped: false });
  assert.deepEqual(brokerageFeeCap(899_999_999).rate, 0.004);
  assert.deepEqual(brokerageFeeCap(900_000_000), { rate: 0.005, amount: 4_500_000, capped: false });
  assert.deepEqual(brokerageFeeCap(1_200_000_000), { rate: 0.006, amount: 7_200_000, capped: false });
  assert.deepEqual(brokerageFeeCap(1_500_000_000), { rate: 0.007, amount: 10_500_000, capped: false });
  // 전용면적을 모르면 농특세는 계산에 넣지 않고 확인할 것으로 알린다. 확인하지 않은 비용은 금액 없이 목록으로만 준다.
  const unknown = purchaseCosts(1_000_000_000);
  assert.deepEqual(unknown.items.map((i) => i.key), ["acquisitionTax", "localEducationTax", "brokerageFee"]);
  assert.equal(unknown.total, 38_000_000);
  assert.match(unknown.toVerify[0], /농어촌특별세.*2,000,000원.*계산에서 뺐습니다/);
  for (const word of ["법무사", "국민주택채권", "인지세", "부가가치세", "중과", "생애최초"]) assert.ok(unknown.toVerify.some((v) => v.includes(word)), word);
});

test("쓸 수 있는 내 돈: 무엇을 셌는지 하나씩 적고, 보증금을 세면 전세대출은 갚는 것으로 본다", () => {
  const basis = {
    accounts: [
      { name: "입출금", institution: "시험은행", kind: "bank", balance: 30_000_000 }, { name: "정기예금", institution: "시험은행", kind: "savings", balance: 20_000_000 },
      { name: "주택청약종합저축", institution: "시험은행", kind: "savings", balance: 5_000_000 }, { name: "종합매매", institution: "시험증권", kind: "securities", balance: 1_000_000 },
      { name: "빈 통장", institution: "시험은행", kind: "bank", balance: 0 },
    ],
    holdingsValue: 10_000_000,
    assets: [
      { name: "전세 보증금", kind: "real_estate", tenure: "jeonse", value: 200_000_000 }, { name: "자동차", kind: "car", tenure: null, value: 15_000_000 },
      { name: "보험 해지환급금", kind: "other", tenure: null, value: 8_000_000 },
    ],
    loans: [{ name: "전세자금대출", balance: 120_000_000 }, { name: "신용대출", balance: 10_000_000 }],
  };
  // 기본: 통장 3,000 + 예금 2,000 + 예수금 100 + 주식 1,000 + 보증금 2억 − 전세대출 1억 2천 = 1억 4,100만원.
  const funds = collectOwnFunds(basis);
  assert.deepEqual([funds.counted, funds.notCounted, funds.repaidLoans], [141_000_000, 28_000_000, ["전세자금대출"]]);
  assert.deepEqual(funds.items.map((i) => [i.label, i.amount, i.category, i.counted]), [
    ["시험은행 입출금", 30_000_000, "cash", true], ["시험은행 정기예금", 20_000_000, "savings", true], ["시험은행 주택청약종합저축", 5_000_000, "subscription", false],
    ["시험증권 종합매매 예수금", 1_000_000, "investment", true], ["주식·펀드 평가액", 10_000_000, "investment", true],
    ["전세 보증금", 200_000_000, "leaseDeposit", true], ["자동차", 15_000_000, "other", false], ["보험 해지환급금", 8_000_000, "insurance", false],
    ["전세자금대출 상환", -120_000_000, "repayment", true],
  ]);
  // 보증금과 주식을 세지 않고 청약통장을 세면: 3,000 + 2,000 + 500 = 5,500만원. 갚는 대출도 없다.
  const narrow = collectOwnFunds(basis, { leaseDeposit: false, investments: false, subscription: true });
  assert.deepEqual([narrow.counted, narrow.repaidLoans], [55_000_000, []]);
  // 지금 가진 집을 팔아 보태면 주택담보대출을 갚고 남는 돈을 세고, 대화에서 말해 준 돈을 더한다.
  const move = collectOwnFunds({ accounts: [], holdingsValue: null, assets: [{ name: "우리 집", kind: "real_estate", tenure: "own", value: 500_000_000 }], loans: [{ name: "주택담보대출", balance: 200_000_000 }], mortgageLoanNames: ["주택담보대출"] },
    { existingHome: true }, [{ label: "가족 지원", amount: 50_000_000 }, { label: "잘못된 값", amount: -1 }]);
  assert.deepEqual([move.counted, move.repaidLoans, move.items.at(-1)!.label], [350_000_000, ["주택담보대출"], "가족 지원"]);
  assert.equal(collectOwnFunds({ accounts: [], holdingsValue: null, assets: [{ name: "우리 집", kind: "real_estate", tenure: "own", value: 500_000_000 }], loans: [] }).counted, 0);
});

// 5억, 전용 84㎡ 집: 비용 750만원, 필요한 돈 5억 750만원.
// 연 5%, 30년 원리금균등의 연간 원리금은 대출 1원당 0.0644186원 (월 0.00536822 × 12).
const DSR_AT_3 = 790_631_271; // 연 3%, 30년: 연소득 1억 × 40% ÷ 0.0505925
const base = { price: 500_000_000, priceBasis: "가나마을 84㎡ 최근 6개월 중위값", exclusiveArea: 84, mortgageCandidates: [mortgage()], ownFunds: cash(100_000_000), monthlySurplus: 2_500_000 };

test("자금 계획: LTV가 한도를 정하는 경우 — 최대 대출, 모자란 금액, 메우는 기간, 월 상환액, 받은 뒤 DSR", () => {
  const plan = planHomeFinancing({ ...base, regulatedArea: false, regulatedAreaBasis: "시험용 고시", annualIncome: 100_000_000 });
  assert.deepEqual([plan.price, plan.priceBasis, plan.costs.total, plan.totalNeeded, plan.ownFunds.counted, plan.monthlySurplus], [500_000_000, "가나마을 84㎡ 최근 6개월 중위값", 7_500_000, 507_500_000, 100_000_000, 2_500_000]);
  assert.equal(plan.scenarios.length, 1);
  const s = plan.scenarios[0];
  assert.deepEqual([s.regulatedArea, s.ltv, s.ltvLimit, s.maxLoanBeforeDsr], [false, 0.7, 350_000_000, 350_000_000]);
  const c = s.candidates[0];
  // LTV 70% = 3억 5천. DSR 한도는 1억 × 40% ÷ 0.0644186 = 6억 2,093만원이라 LTV가 먼저 막는다.
  assert.deepEqual(c.limits, { ltv: 350_000_000, absoluteCap: null, candidate: null, dsr: 620_938_723 });
  assert.deepEqual([c.maxLoan, c.bindingConstraint, c.bindingLabel], [350_000_000, "ltv", "LTV(집값 대비 대출 비율)"]);
  // 필요한 돈 5억 750만 − 내 돈 1억 = 4억 750만 > 3억 5천 → 5,750만원이 모자라고, 월 250만원씩 23달.
  assert.deepEqual([c.loanAmount, c.ownFundsUsed, c.shortfall, c.monthsToCloseShortfall], [350_000_000, 100_000_000, 57_500_000, 23]);
  // 3억 5천, 30년 원리금균등: 연 4%면 월 1,670,954원(이자 합 2억 5,154만), 연 5%면 월 1,878,876원.
  assert.deepEqual(c.monthlyPayment, { min: 1_670_954, max: 1_878_876 });
  assert.deepEqual(c.totalInterest, { min: 251_543_272, max: 326_395_245 });
  assert.equal(c.dsrAfter, 0.2255); // 3억 5천 × 0.0644186 ÷ 1억
  assert.deepEqual(s.headline, { basis: "은행 주택담보대출", maxLoan: 350_000_000, bindingConstraint: "ltv", bindingLabel: c.bindingLabel, loanAmount: 350_000_000, ownFundsUsed: 100_000_000, shortfall: 57_500_000, monthsToCloseShortfall: 23, monthlyPayment: c.monthlyPayment, totalInterest: c.totalInterest, dsrAfter: 0.2255 });
  assert.deepEqual(plan.missing, []);
  assert.ok(plan.assumptions.some((a) => a.includes("호가나 감정가가 아닙니다")) && plan.assumptions.some((a) => a.includes("시험용 고시")) && plan.assumptions.some((a) => a.includes("금액 한도는 받지 못해")));
  // 규칙: 대출 규제 값과 세금·중개보수 값이 확인한 날짜와 함께 실린다.
  assert.ok(["ltvRegulatedArea", "ltvOtherArea", "dsrCapBank", "acquisitionTax", "brokerageFeeCaps"].every((k) => plan.rules.some((r) => r.key === k && /^\d{4}-\d{2}-\d{2}$/.test(r.asOf))));
});

test("자금 계획: DSR, 금액 한도, 상품 한도가 한도를 정하는 경우와 그 이름", () => {
  // 연소득 4천만: 4천만 × 40% ÷ 0.0644186 = 2억 4,837만 5,489원 < LTV 3억 5천 → DSR.
  const byDsr = planHomeFinancing({ ...base, regulatedArea: false, annualIncome: 40_000_000 }).scenarios[0].candidates[0];
  assert.deepEqual([byDsr.maxLoan, byDsr.bindingConstraint, byDsr.limits.dsr], [248_375_489, "dsr", 248_375_489]);
  assert.deepEqual([byDsr.shortfall, byDsr.monthsToCloseShortfall, byDsr.dsrAfter], [507_500_000 - 100_000_000 - 248_375_489, 64, 0.4]);
  assert.ok(byDsr.flags.some((f) => f.includes("DSR") && f.includes("LTV보다 적게")));
  // 기존 대출(월 50만원 상환)이 있으면 여력이 준다: (1,600만 − 600만) ÷ 0.0644186 = 1억 5,523만 4,680원.
  const withDebt = planHomeFinancing({ ...base, regulatedArea: false, annualIncome: 40_000_000, loans: [{ name: "신용대출", balance: 20_000_000, rate: 0.06, monthlyPayment: 500_000 }] });
  assert.equal(withDebt.scenarios[0].candidates[0].maxLoan, 155_234_680);
  assert.equal(withDebt.debtService.annualRepayment, 6_000_000);
  // 정부가 정한 금액 한도 2억: LTV 3억 5천보다 작아 금액 한도가 정한다.
  const capped = planHomeFinancing({ ...base, regulatedArea: false, annualIncome: 100_000_000, loanCap: { amount: 200_000_000, basis: "시험용 대책 (2026-12-01)" } });
  const byCap = capped.scenarios[0].candidates[0];
  assert.deepEqual([byCap.maxLoan, byCap.bindingConstraint, byCap.bindingLabel, byCap.limits.absoluteCap, capped.scenarios[0].maxLoanBeforeDsr], [200_000_000, "absoluteCap", "주택담보대출 금액 한도", 200_000_000, 200_000_000]);
  assert.deepEqual([byCap.shortfall, byCap.monthlyPayment], [207_500_000, { min: 954_831, max: 1_073_643 }]);
  assert.ok(capped.assumptions.some((a) => a.includes("200,000,000원") && a.includes("시험용 대책")));
  // 정책대출 후보: 자기 한도(1억 5천)와 자기 LTV를 쓰고, 금액 한도는 적용하지 않으며, 자격은 확인할 것으로 남긴다.
  const policy = mortgage({ name: "정책 주택대출", kind: "policy", lenderTier: "policy", rateMin: 0.02, rateMax: 0.03, maxAmount: 150_000_000, collateralRatio: 0.7, countsTowardDsr: true });
  const both = planHomeFinancing({ ...base, regulatedArea: true, annualIncome: 100_000_000, loanCap: { amount: 100_000_000, basis: "시험" }, policyCandidates: [policy] }).scenarios[0];
  const [bank, pol] = both.candidates;
  assert.deepEqual([bank.policy, bank.maxLoan, bank.bindingConstraint], [false, 100_000_000, "absoluteCap"]); // 규제지역 LTV 40% = 2억 > 금액 한도 1억
  // 연 3%, 30년의 연간 원리금은 1원당 0.0505925원 → DSR 한도 4,000만 ÷ 0.0505925 = 7억 9,063만원.
  assert.deepEqual([pol.policy, pol.limits, pol.maxLoan, pol.bindingConstraint], [true, { ltv: 350_000_000, absoluteCap: null, candidate: 150_000_000, dsr: DSR_AT_3 }, 150_000_000, "candidateLimit"]);
  assert.deepEqual(pol.monthlyPayment, { min: 554_429, max: 632_406 });
  assert.ok(pol.verify.some((v) => v.includes("자격 요건") && v.includes("판단하지 않았습니다")) && bank.verify.length === 0);
  // 대표 숫자는 모자란 금액이 가장 작은 후보.
  assert.equal(both.headline.basis, "정책 주택대출");
  // 기존 대출과 새 대출의 합이 1억 이하면 DSR 한도를 적용하지 않는다 (1억짜리 집, LTV 70% = 7천만).
  const small = planHomeFinancing({ ...base, price: 100_000_000, regulatedArea: false, annualIncome: 10_000_000 }).scenarios[0].candidates[0];
  assert.deepEqual([small.limits.dsr, small.maxLoan, small.bindingConstraint], [null, 70_000_000, "ltv"]);
  assert.equal(LOAN_RULES.dsrTotalDebtThreshold.value, 100_000_000);
});

test("자금 계획: 규제지역인지 모르면 두 경우를 모두 계산하고 그렇게 말한다", () => {
  const plan = planHomeFinancing({ ...base, annualIncome: 100_000_000 });
  assert.equal(plan.regulatedArea, null);
  assert.deepEqual(plan.scenarios.map((s) => [s.regulatedArea, s.label, s.ltv, s.ltvLimit, s.candidates[0].maxLoan, s.candidates[0].shortfall]), [
    [true, "규제지역일 때", 0.4, 200_000_000, 200_000_000, 207_500_000],
    [false, "규제지역이 아닐 때", 0.7, 350_000_000, 350_000_000, 57_500_000],
  ]);
  assert.ok(plan.scenarios.every((s) => s.ltvBasis.includes("2026-")));
  assert.ok(plan.missing.some((m) => m.includes("규제지역") && m.includes("두 경우")));
  assert.ok(plan.assumptions.some((a) => a.includes("규제지역인지 몰라")));
  // 자료에서 확인한 LTV를 주면 그 값 하나로 계산한다.
  const given = planHomeFinancing({ ...base, annualIncome: 100_000_000, ltv: 0.8, ltvBasis: "시험용 생애최초 안내 (2026-12-01)" });
  assert.deepEqual(given.scenarios.map((s) => [s.label, s.ltv, s.ltvLimit, s.candidates[0].maxLoan]), [["받은 LTV", 0.8, 400_000_000, 400_000_000]]);
  assert.ok(!given.missing.some((m) => m.includes("규제지역")));
});

test("자금 계획: 모르는 값은 짐작하지 않고 missing으로 알리며, 계산할 수 있는 데까지만 낸다", () => {
  // 대출 후보, 연소득, 전용면적, 월 여유 자금이 모두 없을 때: LTV만으로 최대 대출과 모자란 금액을 낸다.
  const bare = planHomeFinancing({ price: 500_000_000, regulatedArea: false, mortgageCandidates: [], ownFunds: cash(100_000_000) });
  assert.deepEqual(bare.scenarios[0].headline, {
    basis: "LTV와 금액 한도만 (대출 후보 없음)", maxLoan: 350_000_000, bindingConstraint: "ltv", bindingLabel: "LTV(집값 대비 대출 비율)", loanAmount: 350_000_000,
    ownFundsUsed: 100_000_000, shortfall: 57_500_000, monthsToCloseShortfall: null, monthlyPayment: null, totalInterest: null, dsrAfter: null,
  });
  for (const word of ["전용면적", "세전 연소득", "주택담보대출 후보", "월 여유 자금"]) assert.ok(bare.missing.some((m) => m.includes(word)), word);
  assert.equal(bare.exclusiveArea, null);
  // 연소득을 모르면 DSR로 줄이지 못했다고 알린다.
  const noIncome = planHomeFinancing({ ...base, regulatedArea: false }).scenarios[0].candidates[0];
  assert.deepEqual([noIncome.limits.dsr, noIncome.dsrAfter, noIncome.maxLoan], [null, null, 350_000_000]);
  assert.ok(noIncome.flags.some((f) => f.includes("연소득을 몰라")));
  // 내 돈이 충분하면 필요한 만큼만 빌린다. 모자란 금액은 0.
  const rich = planHomeFinancing({ ...base, regulatedArea: false, annualIncome: 100_000_000, ownFunds: cash(450_000_000) }).scenarios[0].candidates[0];
  assert.deepEqual([rich.maxLoan, rich.loanAmount, rich.ownFundsUsed, rich.shortfall, rich.monthsToCloseShortfall], [350_000_000, 57_500_000, 450_000_000, 0, 0]);
  const all = planHomeFinancing({ ...base, regulatedArea: false, ownFunds: cash(600_000_000) }).scenarios[0].candidates[0];
  assert.deepEqual([all.loanAmount, all.ownFundsUsed, all.monthlyPayment], [0, 507_500_000, { min: 0, max: 0 }]);
  // 월 여유 자금이 0 이하면 메우는 기간을 내지 않는다. 월 상환액이 여유 자금보다 크면 알린다.
  const tight = planHomeFinancing({ ...base, regulatedArea: false, monthlySurplus: 0 });
  assert.equal(tight.scenarios[0].candidates[0].monthsToCloseShortfall, null);
  assert.ok(tight.missing.some((m) => m.includes("0 이하")));
  assert.ok(planHomeFinancing({ ...base, regulatedArea: false, monthlySurplus: 1_000_000 }).scenarios[0].candidates[0].flags.some((f) => f.includes("월 여유 자금") && f.includes("보다 큽니다")));
  // 잘못된 후보는 계산에서 빼고 이유를 적는다. 잘못된 입력은 받지 않는다.
  const bad = planHomeFinancing({ ...base, regulatedArea: false, mortgageCandidates: [mortgage({ rateMax: 0.45 })] }).scenarios[0];
  assert.deepEqual([bad.candidates[0].feasible, bad.headline.basis], [false, "LTV와 금액 한도만 (대출 후보 없음)"]);
  assert.match(bad.candidates[0].problems[0], /법정 최고금리/);
  assert.throws(() => planHomeFinancing({ ...base, price: 0 }), /집값/);
  assert.throws(() => planHomeFinancing({ ...base, ltv: 1.2 }), /LTV/);
  assert.throws(() => planHomeFinancing({ ...base, loanCap: { amount: 0, basis: "x" } }), /금액 한도/);
});
