// "집을 살 때" 자금 계획. 순수 함수이며 같은 입력에는 늘 같은 결과를 낸다.
// 집값(부르는 쪽이 실거래가 요약에서 골라 준 값)과 원장의 숫자로
//  - 살 때 드는 세금과 중개보수(법령에서 확인한 것만. home-rules.ts),
//  - 주택담보대출을 얼마까지 받을 수 있는지(LTV, DSR, 받은 금액 한도 가운데 가장 작은 것)와 무엇이 한도를 정했는지,
//  - 쓸 수 있는 내 돈(무엇을 셌는지 하나씩), 모자란 금액, 지금의 월 여유 자금으로 메우는 데 걸리는 달 수,
//  - 받은 대출 후보마다 월 상환액과 총이자, 받은 뒤의 DSR
// 을 계산한다. 대출 계산은 borrow.ts의 상환액·DSR 계산을 그대로 쓴다. 심사 결과를 흉내 내지 않고, 정책대출의 자격도 판단하지 않는다.
import { problemsOf as candidateProblems, debtService, dsrAnnualPerWon, LENDER_TIERS, LOAN_KINDS, repaymentOf, type Candidate, type ExistingLoan } from "./borrow.ts";
import { HOME_RULES, homeRulesUsed, type FeeBracket } from "./home-rules.ts";
import { LOAN_RULES, loanRulesUsed } from "./loan-rules.ts";

const won = (n: number) => Math.round(n);
const ratio = (n: number) => Math.round(n * 10_000) / 10_000;
const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const text = (n: number) => `${won(n).toLocaleString("ko-KR")}원`;

// ── 살 때 드는 비용 ──────────────────────────────────────────────────────
/** 주택 매매 취득세 표준세율. 6억~9억 사이는 (취득가액 × 2/3억원 − 3)%를 소수점 넷째 자리까지 계산한다. */
export function acquisitionTaxRate(price: number): number {
  const rule = HOME_RULES.acquisitionTax.value;
  if (price <= rule.lowUpTo) return rule.lowRate;
  if (price > rule.highOver) return rule.highRate;
  return Math.round(((price * 2) / 300_000_000 - 3) * 100) / 10_000;
}

/** 중개보수 상한: 구간 요율을 곱하고, 금액 한도가 있는 구간은 그 한도를 넘지 않는다. */
export function brokerageFeeCap(price: number): { rate: number; amount: number; capped: boolean } {
  const brackets: FeeBracket[] = HOME_RULES.brokerageFeeCaps.value;
  const bracket = brackets.find((b) => b.below === null || price < b.below)!;
  const byRate = Math.floor(price * bracket.rate + 1e-6);
  const capped = bracket.max !== undefined && byRate > bracket.max;
  return { rate: bracket.rate, amount: capped ? bracket.max! : byRate, capped };
}

export type CostItem = { key: string; label: string; amount: number; rate: number | null; note?: string };
/** 계산에 넣지 않은 비용. 금액을 지어내지 않고 무엇을 확인해야 하는지만 알린다. */
const COSTS_TO_VERIFY = [
  "소유권 이전 등기 비용: 법무사 보수, 등기신청수수료, 국민주택채권을 사서 바로 팔 때의 할인 비용 (법무사 견적으로 확인)",
  "인지세 (매매계약서와 대출 약정서)",
  "중개보수의 부가가치세, 그리고 실제 중개보수 (상한요율 안에서 협의)",
  "1세대가 2주택 이상이 될 때의 취득세 중과, 생애최초 구입 같은 취득세 감면 — 해당하면 세액이 크게 달라집니다 (구청 세무과·위택스에서 확인)",
  "대출을 받을 때 드는 비용 (근저당 설정 관련 비용, 중도상환수수료)과 이사·수리비, 관리비 예치금",
];

/** 집값과 전용면적으로 취득세, 지방교육세, 농어촌특별세, 중개보수 상한을 계산한다. 전용면적을 모르면 농어촌특별세는 빼고 확인할 것으로 알린다. */
export function purchaseCosts(price: number, exclusiveArea?: number | null) {
  const rate = acquisitionTaxRate(price);
  const acquisition = Math.floor(price * rate + 1e-6);
  const education = Math.floor(acquisition * HOME_RULES.localEducationTaxShare.value + 1e-6);
  const fee = brokerageFeeCap(price);
  const items: CostItem[] = [
    { key: "acquisitionTax", label: "취득세", amount: acquisition, rate, note: "1세대 1주택 기준의 표준세율입니다." },
    { key: "localEducationTax", label: "지방교육세", amount: education, rate: ratio(rate * HOME_RULES.localEducationTaxShare.value) },
  ];
  const toVerify = [...COSTS_TO_VERIFY];
  const rural = Math.floor(price * HOME_RULES.ruralSpecialTaxRate.value + 1e-6), limit = HOME_RULES.ruralSpecialTaxExemptAreaM2.value;
  if (positive(exclusiveArea)) {
    const exempt = exclusiveArea <= limit;
    items.push({
      key: "ruralSpecialTax", label: "농어촌특별세", amount: exempt ? 0 : rural, rate: exempt ? 0 : HOME_RULES.ruralSpecialTaxRate.value,
      note: exempt ? `전용 ${limit}㎡ 이하라 비과세로 계산했습니다.` : `전용 ${limit}㎡를 넘어 집값의 0.2%를 넣었습니다.`,
    });
  } else {
    toVerify.unshift(`농어촌특별세: 전용면적이 ${limit}㎡를 넘으면 ${text(rural)}(집값의 0.2%)이 더 붙습니다. 전용면적을 몰라 계산에서 뺐습니다.`);
  }
  items.push({
    key: "brokerageFee", label: "중개보수 (상한, 부가세 별도)", amount: fee.amount, rate: fee.rate,
    note: fee.capped ? "이 구간의 금액 한도를 적용했습니다. 실제 보수는 협의로 정합니다." : "법정 상한요율로 계산한 가장 큰 금액입니다. 실제 보수는 협의로 정하고, 직거래면 들지 않습니다.",
  });
  return { items, total: items.reduce((sum, item) => sum + item.amount, 0), toVerify };
}

// ── 쓸 수 있는 내 돈 ──────────────────────────────────────────────────────
export type FundCategory = "cash" | "savings" | "subscription" | "investment" | "leaseDeposit" | "home" | "insurance" | "other" | "extra" | "repayment";
export type FundSource = { label: string; amount: number; category: FundCategory; counted: boolean; note?: string };
export type FundsBasis = {
  /** 입출금(bank), 예·적금(savings), 증권(securities: 예수금) 계좌. */
  accounts: { name: string; institution?: string | null; kind: string; balance: number }[];
  /** 보유종목 평가액의 합. 없으면 null. */
  holdingsValue: number | null;
  /** 직접 적어 둔 자산. */
  assets: { name: string; kind: string; tenure: string | null; value: number; memo?: string | null }[];
  loans: { name: string; balance: number }[];
  /** 주택담보대출로 보이는 대출의 이름 (원장이 이름으로 가려낸 것). */
  mortgageLoanNames?: string[];
};
export type FundsInclude = { investments?: boolean; leaseDeposit?: boolean; subscription?: boolean; existingHome?: boolean };
const LEASE_LOAN_NAME = /전세|보증금|버팀목/;
const INSURANCE_NAME = /해지환급금|해약환급금|보험/;

/**
 * 집 사는 데 쓸 수 있는 돈을 하나씩 적는다. 기본으로 세는 것: 입출금 통장, 예·적금, 주식·펀드, 돌려받을 전세·월세 보증금.
 * 기본으로 세지 않는 것: 청약통장, 지금 사는 내 집, 보험 해지환급금, 자동차 등. include로 바꿀 수 있다.
 * 보증금이나 내 집을 세면 거기에 걸린 대출(전세대출, 주택담보대출)은 갚는 것으로 보고 빼며, 그 대출의 이름을 repaidLoans로 돌려준다.
 */
export function collectOwnFunds(basis: FundsBasis, include: FundsInclude = {}, extra: { label: string; amount: number }[] = []) {
  const use = { investments: include.investments ?? true, leaseDeposit: include.leaseDeposit ?? true, subscription: include.subscription ?? false, existingHome: include.existingHome ?? false };
  const items: FundSource[] = [];
  const repaidLoans: string[] = [];
  const named = (a: { name: string; institution?: string | null }) => [a.institution, a.name].filter(Boolean).join(" ");
  for (const a of basis.accounts.filter((x) => x.balance > 0)) {
    if (a.kind === "bank") items.push({ label: named(a), amount: a.balance, category: "cash", counted: true });
    else if (a.kind === "savings" && a.name.includes("청약")) items.push({ label: named(a), amount: a.balance, category: "subscription", counted: use.subscription, note: use.subscription ? "해지해야 쓸 수 있습니다." : "해지해야 쓸 수 있어 세지 않았습니다." });
    else if (a.kind === "savings") items.push({ label: named(a), amount: a.balance, category: "savings", counted: true, note: "만기 전에 해지하면 이자가 줄어듭니다." });
    else if (a.kind === "securities") items.push({ label: `${named(a)} 예수금`, amount: a.balance, category: "investment", counted: use.investments });
  }
  if (positive(basis.holdingsValue)) items.push({ label: "주식·펀드 평가액", amount: basis.holdingsValue, category: "investment", counted: use.investments, note: use.investments ? "팔 때의 가격과 세금에 따라 달라집니다." : "세지 않았습니다." });
  const repay = (loans: { name: string; balance: number }[], why: string) => {
    for (const loan of loans.filter((l) => l.balance > 0 && !repaidLoans.includes(l.name))) {
      repaidLoans.push(loan.name);
      items.push({ label: `${loan.name} 상환`, amount: -loan.balance, category: "repayment", counted: true, note: why });
    }
  };
  for (const asset of basis.assets.filter((x) => x.value > 0)) {
    if (asset.kind === "real_estate" && asset.tenure === "own") {
      items.push({ label: asset.name, amount: asset.value, category: "home", counted: use.existingHome, note: use.existingHome ? "팔아서 보태는 것으로 봤습니다. 실제로 팔리는 가격과 시기는 다를 수 있습니다." : "지금 가진 집은 세지 않았습니다. 팔아서 보탤 계획이면 알려 주세요." });
    } else if (asset.kind === "real_estate") {
      items.push({ label: asset.name, amount: asset.value, category: "leaseDeposit", counted: use.leaseDeposit, note: use.leaseDeposit ? "이사 나올 때 돌려받는 보증금으로 봤습니다. 돌려받는 날과 잔금일이 맞아야 합니다." : "세지 않았습니다." });
    } else if (asset.kind === "other" && INSURANCE_NAME.test(`${asset.name} ${asset.memo ?? ""}`)) {
      items.push({ label: asset.name, amount: asset.value, category: "insurance", counted: false, note: "해지해야 쓸 수 있어 세지 않았습니다." });
    } else {
      items.push({ label: asset.name, amount: asset.value, category: "other", counted: false, note: "바로 현금으로 바꾸기 어려워 세지 않았습니다." });
    }
  }
  if (items.some((i) => i.category === "leaseDeposit" && i.counted)) repay(basis.loans.filter((l) => LEASE_LOAN_NAME.test(l.name)), "보증금을 돌려받으면 갚아야 하는 대출이라 뺐습니다.");
  if (items.some((i) => i.category === "home" && i.counted)) repay(basis.loans.filter((l) => (basis.mortgageLoanNames ?? []).includes(l.name)), "집을 팔면 갚아야 하는 대출이라 뺐습니다.");
  for (const e of extra.filter((x) => positive(x.amount))) items.push({ label: e.label, amount: won(e.amount), category: "extra", counted: true, note: "대화에서 알려 준 금액입니다." });
  const sum = (counted: boolean) => items.filter((i) => i.counted === counted).reduce((total, i) => total + i.amount, 0);
  return { items, counted: Math.max(0, sum(true)), notCounted: sum(false), repaidLoans };
}

// ── 자금 계획 ─────────────────────────────────────────────────────────────
export type LoanCap = { amount: number; basis: string; source?: Candidate["source"] };
export type HomeFinancingInput = {
  /** 집값 (원). 실거래가 요약에서 고른 값. */
  price: number;
  /** 그 값을 어떻게 골랐는지 (단지·면적대·기간). 결과에 그대로 싣는다. */
  priceBasis?: string | null;
  /** 전용면적 (㎡). 85㎡를 넘으면 농어촌특별세가 붙는다. */
  exclusiveArea?: number | null;
  /** 규제지역인지. 모르면 비워 둔다 — 두 경우를 모두 계산한다. */
  regulatedArea?: boolean;
  regulatedAreaBasis?: string | null;
  /** 자료에서 확인한 LTV가 따로 있으면 준다 (생애최초 등). 주면 규칙 표의 값 대신 쓴다. */
  ltv?: number;
  ltvBasis?: string | null;
  /** 정부가 정한 주택담보대출 금액 한도처럼, 비율과 상관없이 넘을 수 없는 금액. 일반 주택담보대출 후보에만 적용한다. */
  loanCap?: LoanCap | null;
  mortgageCandidates: Candidate[];
  /** 정책대출 후보. 한도와 LTV는 후보가 가진 값을 쓰고, 자격은 판단하지 않는다. */
  policyCandidates?: Candidate[];
  loans?: ExistingLoan[];
  annualIncome?: number | null;
  ownFunds: FundSource[];
  /** 지금의 월 여유 자금 (소득 − 지출 − 대출 상환). 모르면 null. */
  monthlySurplus?: number | null;
  dsrCap?: number;
  /** DSR을 계산할 때 금리에 더할 가산금리(스트레스 DSR). 기본 0. */
  stressRate?: number;
};
type Range = { min: number; max: number };
export type Binding = "ltv" | "absoluteCap" | "candidateLimit" | "dsr";
const BINDING_LABEL: Record<Binding, string> = { ltv: "LTV(집값 대비 대출 비율)", absoluteCap: "주택담보대출 금액 한도", candidateLimit: "상품 한도", dsr: "DSR(소득 대비 상환액)" };
export type FinancingCandidate = {
  name: string; kindLabel: string; tierLabel: string; policy: boolean;
  feasible: boolean; problems: string[];
  rate: Range; termMonths: number; repayment: Candidate["repayment"]; source: Candidate["source"];
  /** 한도들. 해당하지 않거나 계산하지 못한 것은 null. */
  limits: { ltv: number | null; absoluteCap: number | null; candidate: number | null; dsr: number | null };
  /** 가장 많이 빌릴 수 있는 금액과 그것을 정한 한도. */
  maxLoan: number; bindingConstraint: Binding | null; bindingLabel: string | null;
  /** 이 계획에서 빌리는 금액: 필요한 만큼만, 최대 한도까지. */
  loanAmount: number;
  monthlyPayment: Range | null; totalInterest: Range | null; atMaturity: Range | null; fees: number | null;
  countsTowardDsr: boolean; dsrAfter: number | null;
  ownFundsUsed: number; shortfall: number; monthsToCloseShortfall: number | null;
  flags: string[]; verify: string[];
};

function evaluate(c: Candidate, policy: boolean, ctx: {
  price: number; totalNeeded: number; own: number; ltv: number; cap: number | null; income: number | null; usedAnnual: number; existingBalance: number;
  dsrCap?: number; stressRate: number; surplus: number | null;
}): FinancingCandidate {
  const { problems } = candidateProblems(c);
  const kind = LOAN_KINDS[c.kind], tier = LENDER_TIERS[c.lenderTier];
  const base = { name: c.name, kindLabel: kind?.label ?? String(c.kind), tierLabel: tier?.label ?? String(c.lenderTier), policy, rate: { min: c.rateMin, max: c.rateMax }, termMonths: c.termMonths, repayment: c.repayment, source: c.source };
  if (problems.length) {
    return { ...base, feasible: false, problems, limits: { ltv: null, absoluteCap: null, candidate: null, dsr: null }, maxLoan: 0, bindingConstraint: null, bindingLabel: null, loanAmount: 0,
      monthlyPayment: null, totalInterest: null, atMaturity: null, fees: null, countsTowardDsr: false, dsrAfter: null, ownFundsUsed: 0, shortfall: 0, monthsToCloseShortfall: null, flags: [], verify: [] };
  }
  const flags: string[] = [], verify: string[] = [];
  // 한도 ①: LTV. 후보의 자료에 LTV가 있으면 그것을, 없으면 이 경우(규제지역 여부)의 LTV를 쓴다.
  const ltvLimit = Math.floor(ctx.price * (c.collateralRatio ?? ctx.ltv) + 1e-6);
  // 한도 ②: 받은 금액 한도. 정책대출은 자기 한도(maxAmount)를 따르므로 적용하지 않는다.
  const capLimit = policy ? null : ctx.cap;
  const candidateLimit = c.maxAmount === undefined ? null : Math.floor(c.maxAmount);
  const beforeDsr = Math.min(ltvLimit, capLimit ?? Infinity, candidateLimit ?? Infinity);
  // 한도 ③: DSR. borrow.ts와 같은 방식 — 최고 금리(+가산금리)로 연간 원리금을 잡는다.
  const counts = typeof c.countsTowardDsr === "boolean" ? c.countsTowardDsr : kind.dsr !== "exempt";
  const cap = ctx.dsrCap ?? (tier.bankCap ? LOAN_RULES.dsrCapBank.value : LOAN_RULES.dsrCapNonBank.value);
  const perWon = dsrAnnualPerWon(c, c.rateMax + ctx.stressRate);
  const enforce = counts && ctx.income !== null && ctx.existingBalance + beforeDsr > LOAN_RULES.dsrTotalDebtThreshold.value;
  const dsrLimit = enforce ? Math.max(0, Math.floor(Math.max(0, ctx.income! * cap - ctx.usedAnnual) / perWon)) : null;
  const maxLoan = Math.max(0, Math.floor(Math.min(beforeDsr, dsrLimit ?? Infinity)));
  const limits = { ltv: ltvLimit, absoluteCap: capLimit, candidate: candidateLimit, dsr: dsrLimit };
  // 같은 값이면 LTV → 금액 한도 → 상품 한도 → DSR 순으로 이름을 댄다.
  const bindingConstraint = (["ltv", "absoluteCap", "candidate", "dsr"] as const).find((k) => limits[k] !== null && limits[k]! <= maxLoan)!;
  const binding: Binding = bindingConstraint === "candidate" ? "candidateLimit" : bindingConstraint;

  const loanAmount = Math.min(maxLoan, Math.max(0, ctx.totalNeeded - ctx.own));
  const shortfall = Math.max(0, ctx.totalNeeded - ctx.own - maxLoan);
  const low = repaymentOf(loanAmount, c.rateMin, c.termMonths, c.repayment), high = repaymentOf(loanAmount, c.rateMax, c.termMonths, c.repayment);
  const range = (k: "monthlyPayment" | "totalInterest" | "atMaturity"): Range => ({ min: won(low[k]), max: won(high[k]) });
  const monthly = range("monthlyPayment");

  if (policy) {
    verify.push("이 정책대출의 자격 요건(소득, 자산, 주택 가격, 무주택 여부, 나이·혼인 등)은 이 계산에서 판단하지 않았습니다. 취급 기관에서 확인하세요.");
    if (c.collateralRatio === undefined) flags.push("이 상품의 LTV를 받지 못해 일반 주택담보대출의 LTV를 썼습니다.");
    if (c.maxAmount === undefined) flags.push("이 상품의 대출 한도를 받지 못했습니다. 실제 한도는 더 작을 수 있습니다.");
    if (typeof c.countsTowardDsr !== "boolean") flags.push("정책대출이 DSR에 들어가는지 확인하지 못해, 들어간다고 보고 낮춰 잡았습니다.");
  }
  if (ctx.income === null && counts) flags.push("연소득을 몰라 DSR 한도로 금액을 줄이지 못했습니다. 실제 한도는 더 작을 수 있습니다.");
  if (binding === "dsr") flags.push("소득 대비 상환 부담(DSR) 때문에 LTV보다 적게 잡혔습니다. 기간을 늘리거나 다른 대출을 줄이면 한도가 달라집니다.");
  if (c.repayment !== "amortizing" && loanAmount > 0) flags.push(`만기(${c.termMonths}개월 뒤)에 ${c.repayment === "bullet" ? "원금과 이자를" : "원금을"} 한꺼번에 갚아야 합니다.`);
  if (ctx.surplus !== null && loanAmount > 0 && monthly.max > ctx.surplus) flags.push(`월 상환액(최고 금리 기준 ${text(monthly.max)})이 지금의 월 여유 자금(${text(ctx.surplus)})보다 큽니다.`);
  return {
    ...base, feasible: true, problems: [], limits, maxLoan, bindingConstraint: binding, bindingLabel: BINDING_LABEL[binding], loanAmount,
    monthlyPayment: monthly, totalInterest: range("totalInterest"), atMaturity: range("atMaturity"), fees: won((c.fees?.fixed ?? 0) + (c.fees?.rate ?? 0) * loanAmount),
    countsTowardDsr: counts, dsrAfter: ctx.income === null ? null : ratio((ctx.usedAnnual + (counts ? loanAmount * perWon : 0)) / ctx.income),
    ownFundsUsed: Math.min(ctx.own, ctx.totalNeeded - loanAmount), shortfall,
    monthsToCloseShortfall: shortfall === 0 ? 0 : ctx.surplus !== null && ctx.surplus > 0 ? Math.ceil(shortfall / ctx.surplus) : null,
    flags, verify,
  };
}

/**
 * 집값 하나에 대한 자금 계획. 규제지역인지 모르면 두 경우를 모두 계산해 scenarios에 나란히 싣는다.
 * 후보가 없어도 LTV와 금액 한도만으로 빌릴 수 있는 최대 금액과 모자란 금액은 낸다 (DSR과 월 상환액은 금리·기간이 있어야 나온다).
 */
export function planHomeFinancing(input: HomeFinancingInput) {
  if (!positive(input.price)) throw new Error("집값(price)은 0보다 큰 숫자(원)로 주세요.");
  if (input.ltv !== undefined && !(input.ltv > 0 && input.ltv <= 1)) throw new Error("LTV는 0보다 크고 1 이하인 숫자로 주세요 (0.7 = 70%).");
  if (input.dsrCap !== undefined && !(input.dsrCap > 0 && input.dsrCap <= 1)) throw new Error("DSR 한도(dsrCap)는 0보다 크고 1 이하인 숫자로 주세요 (0.4 = 40%).");
  if (input.loanCap && !positive(input.loanCap.amount)) throw new Error("금액 한도(loanCap.amount)는 0보다 큰 숫자(원)로 주세요.");
  const price = won(input.price);
  const stressRate = positive(input.stressRate) ? input.stressRate : 0;
  const costs = purchaseCosts(price, input.exclusiveArea);
  const totalNeeded = price + costs.total;
  const own = Math.max(0, input.ownFunds.filter((f) => f.counted).reduce((sum, f) => sum + f.amount, 0));
  const existing = debtService({ loans: input.loans ?? [], annualIncome: input.annualIncome, dsrCap: input.dsrCap });
  const surplus = typeof input.monthlySurplus === "number" && Number.isFinite(input.monthlySurplus) ? won(input.monthlySurplus) : null;
  const cap = input.loanCap ? Math.floor(input.loanCap.amount) : null;

  const cases: { regulatedArea: boolean | null; label: string; ltv: number; ltvBasis: string }[] =
    input.ltv !== undefined ? [{ regulatedArea: input.regulatedArea ?? null, label: "받은 LTV", ltv: input.ltv, ltvBasis: input.ltvBasis ?? "입력값" }]
      : [true, false].filter((r) => input.regulatedArea === undefined || input.regulatedArea === r).map((r) => {
        const rule = r ? LOAN_RULES.ltvRegulatedArea : LOAN_RULES.ltvOtherArea;
        return { regulatedArea: r, label: r ? "규제지역일 때" : "규제지역이 아닐 때", ltv: rule.value, ltvBasis: `${rule.label}, ${rule.asOf} 확인` };
      });
  const months = (shortfall: number) => (shortfall === 0 ? 0 : surplus !== null && surplus > 0 ? Math.ceil(shortfall / surplus) : null);

  const scenarios = cases.map((scene) => {
    const ctx = { price, totalNeeded, own, ltv: scene.ltv, cap, income: existing.annualIncome, usedAnnual: existing.annualRepayment, existingBalance: existing.totalBalance, dsrCap: input.dsrCap, stressRate, surplus };
    const candidates = [...input.mortgageCandidates.map((c) => evaluate(c, false, ctx)), ...(input.policyCandidates ?? []).map((c) => evaluate(c, true, ctx))];
    // 후보 없이 LTV와 금액 한도만 본 값.
    const ltvLimit = Math.floor(price * scene.ltv + 1e-6);
    const plainMax = Math.min(ltvLimit, cap ?? Infinity);
    const plainShortfall = Math.max(0, totalNeeded - own - plainMax);
    // 대표로 보여 줄 후보: 모자란 금액이 가장 작은 것, 같으면 금리 범위의 가운데가 낮은 것, 그다음 입력 순서.
    const feasible = candidates.filter((c) => c.feasible);
    const best = [...feasible].sort((a, b) => a.shortfall - b.shortfall || (a.rate.min + a.rate.max) - (b.rate.min + b.rate.max) || candidates.indexOf(a) - candidates.indexOf(b))[0];
    return {
      ...scene, ltvLimit, absoluteCap: cap,
      /** 금리·기간 없이 LTV와 금액 한도만으로 본 최대 대출액. DSR은 반영되지 않았다. */
      maxLoanBeforeDsr: plainMax,
      headline: best ? {
        basis: best.name, maxLoan: best.maxLoan, bindingConstraint: best.bindingConstraint, bindingLabel: best.bindingLabel, loanAmount: best.loanAmount,
        ownFundsUsed: best.ownFundsUsed, shortfall: best.shortfall, monthsToCloseShortfall: best.monthsToCloseShortfall, monthlyPayment: best.monthlyPayment, totalInterest: best.totalInterest, dsrAfter: best.dsrAfter,
      } : {
        basis: "LTV와 금액 한도만 (대출 후보 없음)", maxLoan: plainMax, bindingConstraint: (cap !== null && cap < ltvLimit ? "absoluteCap" : "ltv") as Binding,
        bindingLabel: BINDING_LABEL[cap !== null && cap < ltvLimit ? "absoluteCap" : "ltv"], loanAmount: Math.min(plainMax, Math.max(0, totalNeeded - own)),
        ownFundsUsed: Math.min(own, totalNeeded - Math.min(plainMax, Math.max(0, totalNeeded - own))), shortfall: plainShortfall, monthsToCloseShortfall: months(plainShortfall),
        monthlyPayment: null, totalInterest: null, dsrAfter: null,
      },
      candidates,
    };
  });

  const missing: string[] = [];
  if (input.regulatedArea === undefined && input.ltv === undefined) missing.push("집이 규제지역에 있는지 — 몰라서 두 경우(LTV 40%와 70%)를 모두 계산했습니다.");
  if (!positive(input.exclusiveArea)) missing.push("전용면적 — 85㎡를 넘으면 농어촌특별세가 붙습니다.");
  if (existing.annualIncome === null) missing.push("세전 연소득 (annual_income) — 모르면 DSR 한도를 계산할 수 없습니다.");
  if (!input.mortgageCandidates.length && !(input.policyCandidates ?? []).length) missing.push("주택담보대출 후보 (금리·기간) — 있어야 DSR 한도와 월 상환액을 계산합니다.");
  if (surplus === null) missing.push("월 여유 자금 — 모자란 돈을 모으는 데 걸리는 기간을 계산하지 못했습니다.");
  else if (surplus <= 0) missing.push("월 여유 자금이 0 이하라 모자란 돈을 저축으로 메우는 기간을 계산하지 못했습니다.");

  const assumptions = [
    ...existing.assumptions,
    "집값은 받은 값 그대로 썼습니다. 실거래가는 지난 계약의 가격이며 지금 나와 있는 호가나 감정가가 아닙니다. 금융사는 자체 시세(KB시세 등)나 감정가로 담보 가치를 정하므로 LTV 한도는 달라질 수 있습니다.",
    "취득세는 1세대 1주택 기준의 표준세율로, 중개보수는 법정 상한요율로 계산했습니다. 다주택 중과와 생애최초 감면은 넣지 않았습니다.",
    input.ltv !== undefined ? `LTV는 받은 값 ${ratio(input.ltv * 100)}%를 썼습니다 (${input.ltvBasis ?? "근거 없음"}).`
      : input.regulatedArea === undefined ? "규제지역인지 몰라 두 경우를 모두 계산했습니다."
        : `${input.regulatedArea ? "규제지역" : "규제지역이 아닌 곳"}으로 계산했습니다 (${input.regulatedAreaBasis ?? "근거를 받지 못함"}).`,
    cap !== null ? `주택담보대출 금액 한도 ${text(cap)}을 일반 주택담보대출 후보에 적용했습니다 (${input.loanCap!.basis}). 정책대출 후보에는 그 상품의 한도를 썼습니다.` : "주택담보대출 금액 한도는 받지 못해 적용하지 않았습니다. 지역·주택 수에 따라 정부가 정한 금액 한도가 따로 있을 수 있습니다.",
    `DSR 한도는 ${input.dsrCap !== undefined ? `받은 값 ${ratio(input.dsrCap * 100)}%` : `은행·정책금융 ${LOAN_RULES.dsrCapBank.value * 100}%, 2금융권 ${LOAN_RULES.dsrCapNonBank.value * 100}%`}를 쓰고, 기존 대출과 새 대출의 합이 ${LOAN_RULES.dsrTotalDebtThreshold.value / 100_000_000}억원을 넘을 때 적용했습니다. 상환액은 최고 금리로 잡았습니다.`,
    stressRate > 0 ? `DSR 계산에 가산금리 ${ratio(stressRate * 100)}%p를 더했습니다.` : "스트레스 DSR 가산금리는 넣지 않았습니다. 변동금리 대출의 실제 한도는 더 작을 수 있습니다.",
    "빌리는 금액은 '집값 + 비용 − 쓸 수 있는 내 돈'만큼으로, 최대 한도를 넘지 않게 잡았습니다.",
    "모자란 돈을 모으는 기간은 지금의 월 여유 자금을 그대로 모은다고 보고 계산했습니다(이자·수익과 집값 변화는 넣지 않음).",
  ];
  return {
    price, priceBasis: input.priceBasis ?? null, exclusiveArea: positive(input.exclusiveArea) ? input.exclusiveArea : null,
    costs: { items: costs.items, total: costs.total, toVerify: costs.toVerify },
    totalNeeded,
    ownFunds: { items: input.ownFunds, counted: own, notCounted: input.ownFunds.filter((f) => !f.counted).reduce((sum, f) => sum + f.amount, 0) },
    monthlySurplus: surplus,
    debtService: existing,
    regulatedArea: input.regulatedArea ?? null, regulatedAreaBasis: input.regulatedAreaBasis ?? null,
    loanCap: input.loanCap ?? null,
    scenarios,
    missing, assumptions,
    rules: [...loanRulesUsed(["ltvRegulatedArea", "ltvOtherArea", "dsrCapBank", "dsrCapNonBank", "dsrTotalDebtThreshold", "dsrCreditMaturityYears", "maxLegalRate"]), ...homeRulesUsed()],
  };
}
