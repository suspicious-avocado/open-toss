// "돈이 필요할 때" 계산. 순수 함수이며 같은 입력에는 늘 같은 결과를 낸다.
// 대출 후보(이름·금리 범위·한도·기간)는 부르는 쪽이 준다. 여기서는 그 후보들로
//  - 지금 대출의 상환 부담(DSR)과 남은 여력,
//  - 후보마다 실제로 쓸 수 있는 금액, 월 상환액, 총이자, 받은 뒤의 DSR,
//  - 싼 후보부터 한도와 DSR 여력 안에서 채운 경로
// 를 계산하고, 쓴 가정을 함께 돌려준다. 심사 결과를 흉내 내지 않는다: 실제 금리와 한도는 금융사가 정한다.
import { LOAN_RULES, loanRulesUsed } from "./loan-rules.ts";
import { loanPayment } from "./simulate.ts";

const won = (n: number) => Math.round(n);
const ratio = (n: number) => Math.round(n * 10_000) / 10_000;
const isAmount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

export type LoanKind =
  | "policy" | "deposit_secured" | "subscription_secured" | "insurance_policy" | "securities_secured"
  | "bank_credit" | "overdraft" | "mortgage_backed" | "card_loan" | "savings_bank_capital";
export type LenderTier = "bank" | "policy" | "insurer" | "card" | "savings_bank_capital";
export type Repayment = "amortizing" | "interestOnly" | "bullet";
type CollateralKey = "deposit" | "subscription" | "insurance" | "securities" | "home";

/**
 * 대출 종류별 성격. dsr: 새로 받을 때 DSR에 들어가는지 (unverified = 공식 자료로 확인하지 못함).
 * exempt로 둔 종류는 규칙 표(dsrExemptKinds)의 목록과 같아야 한다 (tests/borrow.test.ts가 확인한다).
 */
export const LOAN_KINDS: Record<LoanKind, { label: string; collateral: CollateralKey | null; creditType: boolean; dsr: "counted" | "exempt" | "unverified" }> = {
  policy: { label: "정책·서민금융 대출", collateral: null, creditType: false, dsr: "unverified" },
  deposit_secured: { label: "예·적금 담보대출", collateral: "deposit", creditType: false, dsr: "exempt" },
  subscription_secured: { label: "청약통장 담보대출", collateral: "subscription", creditType: false, dsr: "unverified" },
  insurance_policy: { label: "보험계약대출", collateral: "insurance", creditType: false, dsr: "exempt" },
  securities_secured: { label: "증권 담보대출", collateral: "securities", creditType: false, dsr: "unverified" },
  bank_credit: { label: "은행 신용대출", collateral: null, creditType: true, dsr: "counted" },
  overdraft: { label: "마이너스통장", collateral: null, creditType: true, dsr: "counted" },
  mortgage_backed: { label: "주택담보대출", collateral: "home", creditType: false, dsr: "counted" },
  card_loan: { label: "카드론", collateral: null, creditType: false, dsr: LOAN_RULES.cardLoanCountsTowardDsr.value ? "counted" : "unverified" },
  savings_bank_capital: { label: "저축은행·캐피탈 신용대출", collateral: null, creditType: true, dsr: "counted" },
};
export const LENDER_TIERS: Record<LenderTier, { label: string; order: number; bankCap: boolean }> = {
  policy: { label: "정책금융", order: 0, bankCap: true },
  bank: { label: "은행", order: 1, bankCap: true },
  insurer: { label: "보험사", order: 2, bankCap: false },
  card: { label: "카드사", order: 3, bankCap: false },
  savings_bank_capital: { label: "저축은행·캐피탈", order: 4, bankCap: false },
};
const REPAYMENTS: Repayment[] = ["amortizing", "interestOnly", "bullet"];

export type Candidate = {
  name: string;
  kind: LoanKind;
  lenderTier: LenderTier;
  /** 연이율. 0.045 = 4.5%. */
  rateMin: number;
  rateMax: number;
  /** 상품 자체의 한도 (원). */
  maxAmount?: number;
  termMonths: number;
  /** amortizing: 원리금균등 / interestOnly: 매달 이자만 내고 만기에 원금 / bullet: 만기에 원금과 이자를 한꺼번에. */
  repayment: Repayment;
  /** 한 번 내는 비용: 정액(원)과 대출액에 대한 비율. */
  fees?: { fixed?: number; rate?: number };
  /** 한도가 무엇을 기준으로 정해지는지 (자료에 적힌 말 그대로). */
  limitBasis?: string;
  /** 담보 가액 대비 빌려주는 비율. 자료에서 확인했을 때만 준다. */
  collateralRatio?: number;
  /** DSR에 들어가는지 자료에서 확인했으면 준다. 없으면 종류별 기본값을 쓴다. */
  countsTowardDsr?: boolean;
  source: { title: string; url: string; asOf: string };
};
export type ExistingLoan = { name: string; balance: number; rate?: number | null; monthlyPayment?: number | null };
/** 담보로 쓸 수 있는 것들의 가액 (원). 모르는 것은 비워 둔다. */
export type Collateral = {
  depositBalance?: number | null; subscriptionBalance?: number | null; insuranceSurrenderValue?: number | null;
  securitiesValue?: number | null; homeValue?: number | null; existingMortgage?: number | null;
};
export type CollateralRatios = Partial<Record<CollateralKey, number>>;
const COLLATERAL_VALUE: Record<CollateralKey, { field: keyof Collateral; label: string }> = {
  deposit: { field: "depositBalance", label: "담보로 쓸 예·적금 잔액" },
  subscription: { field: "subscriptionBalance", label: "청약통장 잔액" },
  insurance: { field: "insuranceSurrenderValue", label: "보험 해지환급금" },
  securities: { field: "securitiesValue", label: "담보로 쓸 주식·펀드 평가액" },
  home: { field: "homeValue", label: "집 시세" },
};

/** 상환 방식별 월 납입액, 기간 전체의 이자, 만기에 한꺼번에 갚을 돈. */
export function repaymentOf(principal: number, annualRate: number, termMonths: number, repayment: Repayment) {
  if (repayment === "amortizing") {
    const monthly = loanPayment(principal, annualRate, termMonths / 12);
    return { monthlyPayment: monthly, totalInterest: monthly * termMonths - principal, atMaturity: 0 };
  }
  if (repayment === "interestOnly") {
    const monthly = (principal * annualRate) / 12;
    return { monthlyPayment: monthly, totalInterest: monthly * termMonths, atMaturity: principal };
  }
  // 만기일시: 내지 않은 이자가 달마다 원금에 더해진다고 본다(월 복리).
  const interest = principal * (Math.pow(1 + annualRate / 12, termMonths) - 1);
  return { monthlyPayment: 0, totalInterest: interest, atMaturity: principal + interest };
}

/** DSR에 잡히는 연간 원리금 (대출 1원당). 원리금균등은 실제 납입액, 그 밖에는 원금을 정해진 기간에 나눠 갚는다고 본다. */
export function dsrAnnualPerWon(c: Pick<Candidate, "kind" | "termMonths" | "repayment">, rate: number): number {
  if (c.repayment === "amortizing") return loanPayment(1, rate, c.termMonths / 12) * Math.min(12, c.termMonths);
  const years = LOAN_KINDS[c.kind].creditType ? LOAN_RULES.dsrCreditMaturityYears.value : Math.max(1, c.termMonths / 12);
  return 1 / years + rate;
}

// ── 지금의 상환 부담 ──────────────────────────────────────────────────────
export type DebtService = ReturnType<typeof debtService>;
/**
 * 지금 가진 대출의 연간 원리금과 DSR, 한도까지 남은 연간 상환 여력.
 * 월 상환액을 아는 대출은 그 값을 쓰고, 모르면 잔액을 5년에 나눠 갚고 이자를 낸다고 어림한다(가정에 적는다).
 * 연소득을 모르면 DSR과 여력은 계산하지 않고 null로 둔다.
 */
export function debtService(input: { loans: ExistingLoan[]; annualIncome?: number | null; dsrCap?: number }) {
  const cap = input.dsrCap ?? LOAN_RULES.dsrCapBank.value;
  const years = LOAN_RULES.dsrCreditMaturityYears.value;
  const assumptions: string[] = [];
  const loans = input.loans.filter((l) => isAmount(l.balance) && l.balance > 0).map((l) => {
    const rate = typeof l.rate === "number" && Number.isFinite(l.rate) && l.rate >= 0 ? l.rate : null;
    if (typeof l.monthlyPayment === "number" && Number.isFinite(l.monthlyPayment) && l.monthlyPayment > 0) {
      return { name: l.name, balance: won(l.balance), rate, annualRepayment: won(l.monthlyPayment * 12), basis: "monthlyPayment" as const };
    }
    const annual = l.balance / years + (rate === null ? 0 : l.balance * rate);
    assumptions.push(rate === null
      ? `'${l.name}'은 월 상환액과 금리를 몰라, 잔액을 ${years}년에 나눠 갚는 원금만 넣었습니다(이자는 빠져 있어 실제 부담은 더 큽니다).`
      : `'${l.name}'은 월 상환액을 몰라, 잔액을 ${years}년에 나눠 갚고 이자를 낸다고 어림했습니다.`);
    return { name: l.name, balance: won(l.balance), rate, annualRepayment: won(annual), basis: rate === null ? "estimatedWithoutRate" as const : "estimated" as const };
  });
  const totalBalance = loans.reduce((sum, l) => sum + l.balance, 0);
  const annualRepayment = loans.reduce((sum, l) => sum + l.annualRepayment, 0);
  const income = typeof input.annualIncome === "number" && Number.isFinite(input.annualIncome) && input.annualIncome > 0 ? input.annualIncome : null;
  if (income === null) assumptions.push("연소득을 몰라 DSR과 남은 상환 여력은 계산하지 않았습니다.");
  return {
    loans, totalBalance, annualRepayment, monthlyRepayment: won(annualRepayment / 12),
    annualIncome: income === null ? null : won(income),
    dsr: income === null ? null : ratio(annualRepayment / income),
    dsrCap: cap,
    /** 한도까지 1년에 더 갚을 수 있는 원리금. 이미 한도를 넘었으면 0. */
    annualRoom: income === null ? null : won(Math.max(0, income * cap - annualRepayment)),
    assumptions,
  };
}

// ── 후보 하나 ─────────────────────────────────────────────────────────────
type Range = { min: number; max: number };
export type CandidateResult = {
  name: string; kind: LoanKind; kindLabel: string; lenderTier: LenderTier; tierLabel: string;
  /** 계산에 쓸 수 있는 후보인지. 입력이 잘못됐거나 담보 가액을 모르면 false. */
  feasible: boolean;
  /** 계산에서 뺀 이유. */
  problems: string[];
  /** 법정 최고금리를 넘는 금리가 들어왔다. */
  overLegalMaxRate: boolean;
  usableAmount: number;
  /** 쓸 수 있는 금액을 정한 것: 필요 금액, 상품 한도, 담보 한도, DSR 여력. */
  limitedBy: "need" | "candidateLimit" | "collateral" | "dsr" | null;
  limits: { candidate: number | null; collateral: number | null; dsr: number | null };
  rate: Range; termMonths: number; repayment: Repayment;
  monthlyPayment: Range | null; totalInterest: Range | null; atMaturity: Range | null; fees: number | null;
  countsTowardDsr: boolean;
  dsrBasis: "counted" | "exempt" | "unverified" | "candidate" | "smallCredit";
  /** 이 후보를 받은 뒤의 DSR (최고 금리 기준). 연소득을 모르면 null. */
  dsrAfter: number | null;
  flags: string[];
  /** 더 알아야 정확해지는 값. */
  missing: string[];
  source: Candidate["source"];
};
type Context = {
  need: number; income: number | null; enforceDsr: boolean; usedAnnual: number; dsrCap?: number; stressRate: number;
  collateral: Collateral; ratios: CollateralRatios; homeInRegulatedArea?: boolean; collateralUsed: Partial<Record<CollateralKey, number>>;
};

/** 후보의 입력값이 계산할 수 있는 꼴인지 본다. 주택 자금 계획(home-financing.ts)도 같은 확인을 쓴다. */
export function problemsOf(c: Candidate): { problems: string[]; overLegal: boolean } {
  const problems: string[] = [];
  const legal = LOAN_RULES.maxLegalRate.value;
  if (!LOAN_KINDS[c.kind]) problems.push("대출 종류(kind)가 올바르지 않습니다.");
  if (!LENDER_TIERS[c.lenderTier]) problems.push("금융사 구분(lenderTier)이 올바르지 않습니다.");
  if (!REPAYMENTS.includes(c.repayment)) problems.push("상환 방식(repayment)이 올바르지 않습니다.");
  const ratesOk = isAmount(c.rateMin) && isAmount(c.rateMax);
  if (!ratesOk) problems.push("금리는 0 이상의 숫자로 줍니다 (0.045 = 4.5%).");
  else if (c.rateMin > c.rateMax) problems.push("최저 금리가 최고 금리보다 큽니다.");
  const overLegal = ratesOk && Math.max(c.rateMin, c.rateMax) > legal;
  if (overLegal) problems.push(`법정 최고금리(연 ${legal * 100}%)를 넘는 금리입니다. 금리는 0.055(=5.5%)처럼 소수로 넣습니다. 실제 조건이 이렇다면 불법 대출일 수 있습니다.`);
  if (!Number.isInteger(c.termMonths) || c.termMonths < 1 || c.termMonths > 600) problems.push("기간(termMonths)은 1~600 사이의 개월 수로 줍니다.");
  if (c.maxAmount !== undefined && !isAmount(c.maxAmount)) problems.push("상품 한도(maxAmount)는 0 이상의 숫자로 줍니다.");
  if (c.collateralRatio !== undefined && !(isAmount(c.collateralRatio) && c.collateralRatio > 0 && c.collateralRatio <= 1)) problems.push("담보인정비율(collateralRatio)은 0보다 크고 1 이하인 숫자로 줍니다.");
  if (c.fees && !(isAmount(c.fees.fixed ?? 0) && isAmount(c.fees.rate ?? 0))) problems.push("수수료는 0 이상의 숫자로 줍니다.");
  return { problems, overLegal };
}

/** 담보로 정해지는 한도. 담보가 필요 없는 종류면 null, 담보 가액을 모르면 missing에 적는다. */
function collateralLimit(c: Candidate, ctx: Context, flags: string[], missing: string[]): { limit: number | null; unknown: boolean } {
  const key = LOAN_KINDS[c.kind].collateral;
  if (!key) return { limit: null, unknown: false };
  const value = ctx.collateral[COLLATERAL_VALUE[key].field];
  if (!isAmount(value)) {
    missing.push(COLLATERAL_VALUE[key].label);
    return { limit: null, unknown: true };
  }
  let share = c.collateralRatio ?? ctx.ratios[key];
  if (share !== undefined && !(share > 0 && share <= 1)) share = undefined;
  if (share === undefined) {
    if (key === "insurance") {
      share = LOAN_RULES.insuranceLoanMaxRatio.value;
      flags.push("보험사가 실제로 빌려주는 비율을 몰라 해지환급금 전체를 상한으로 봤습니다. 실제 한도는 더 작습니다.");
      missing.push("보험사가 안내하는 보험계약대출 가능 금액");
    } else if (key === "home") {
      share = ctx.homeInRegulatedArea === false ? LOAN_RULES.ltvOtherArea.value : LOAN_RULES.ltvRegulatedArea.value;
      if (ctx.homeInRegulatedArea === undefined) {
        flags.push(`집이 규제지역인지 몰라 LTV ${LOAN_RULES.ltvRegulatedArea.value * 100}%(규제지역)로 낮게 잡았습니다.`);
        missing.push("집이 규제지역에 있는지");
      }
    } else {
      // 공식 자료로 확인한 비율이 없다. 담보 가액 전체를 넘을 수는 없으므로 그것을 상한으로만 쓴다.
      share = 1;
      flags.push("담보인정비율을 확인하지 못해 담보 가액 전체를 상한으로 봤습니다. 실제 한도는 더 작습니다.");
      missing.push(`${LOAN_KINDS[c.kind].label}의 담보인정비율 (금융사 상품 설명에 있습니다)`);
    }
  }
  const prior = key === "home" && isAmount(ctx.collateral.existingMortgage) ? ctx.collateral.existingMortgage : 0;
  if (key === "home") flags.push("주택담보대출은 지역·주택 수·자금 용도에 따라 금액 한도가 따로 있을 수 있습니다.");
  // 0.95 같은 비율을 곱할 때 생기는 소수 오차로 1원이 깎이지 않게 한다.
  return { limit: Math.max(0, Math.floor(value * share - prior - (ctx.collateralUsed[key] ?? 0) + 1e-6)), unknown: false };
}

function evaluate(c: Candidate, ctx: Context): CandidateResult {
  const { problems, overLegal } = problemsOf(c);
  const kind = LOAN_KINDS[c.kind], tier = LENDER_TIERS[c.lenderTier];
  const base = {
    name: c.name, kind: c.kind, kindLabel: kind?.label ?? String(c.kind), lenderTier: c.lenderTier, tierLabel: tier?.label ?? String(c.lenderTier),
    rate: { min: c.rateMin, max: c.rateMax }, termMonths: c.termMonths, repayment: c.repayment, source: c.source, overLegalMaxRate: overLegal,
  };
  const none = { usableAmount: 0, limitedBy: null, limits: { candidate: null, collateral: null, dsr: null }, monthlyPayment: null, totalInterest: null, atMaturity: null, fees: null, dsrAfter: null };
  if (problems.length) return { ...base, ...none, feasible: false, problems, countsTowardDsr: false, dsrBasis: "counted", flags: [], missing: [] };

  const flags: string[] = [], missing: string[] = [];
  const secured = collateralLimit(c, ctx, flags, missing);
  if (secured.unknown) {
    return { ...base, ...none, feasible: false, problems: ["담보 가액을 몰라 계산에서 뺐습니다."], countsTowardDsr: false, dsrBasis: kind.dsr, flags, missing };
  }
  // DSR에 들어가는지: 자료에서 확인해 준 값 > 종류별 기본값. 확인하지 못한 종류는 들어간다고 보고 낮춰 잡는다.
  let dsrBasis: CandidateResult["dsrBasis"] = typeof c.countsTowardDsr === "boolean" ? "candidate" : kind.dsr;
  let counts = typeof c.countsTowardDsr === "boolean" ? c.countsTowardDsr : kind.dsr !== "exempt";
  const cap = ctx.dsrCap ?? (tier.bankCap ? LOAN_RULES.dsrCapBank.value : LOAN_RULES.dsrCapNonBank.value);
  const perWon = dsrAnnualPerWon(c, c.rateMax + ctx.stressRate);
  const beforeDsr = Math.min(ctx.need, c.maxAmount ?? Infinity, secured.limit ?? Infinity);
  const byDsr = ctx.enforceDsr && counts && ctx.income !== null ? Math.max(0, Math.floor(Math.max(0, ctx.income * cap - ctx.usedAnnual) / perWon)) : null;
  let usable = Math.floor(Math.min(beforeDsr, byDsr ?? Infinity));
  // 300만원 이하 소액 신용대출은 DSR 수준과 상관없이 받을 수 있다.
  const small = LOAN_RULES.dsrExemptSmallCredit.value;
  if (counts && dsrBasis !== "candidate" && (kind.creditType || c.kind === "securities_secured")) {
    usable = Math.max(usable, Math.min(beforeDsr, small));
    if (usable <= small) { counts = false; dsrBasis = "smallCredit"; }
  }
  const limitedBy: CandidateResult["limitedBy"] =
    usable >= ctx.need ? "need" : c.maxAmount !== undefined && usable >= Math.floor(c.maxAmount) ? "candidateLimit"
      : secured.limit !== null && usable >= secured.limit ? "collateral" : "dsr";

  const low = repaymentOf(usable, c.rateMin, c.termMonths, c.repayment), high = repaymentOf(usable, c.rateMax, c.termMonths, c.repayment);
  const range = (k: "monthlyPayment" | "totalInterest" | "atMaturity"): Range => ({ min: won(low[k]), max: won(high[k]) });
  const dsrAfter = ctx.income === null ? null : ratio((ctx.usedAnnual + (counts ? usable * perWon : 0)) / ctx.income);

  if (dsrBasis === "exempt") flags.push("받을 때 DSR 한도를 따지지 않는 대출로 계산했습니다(금융위 2021년 자료 기준). 금융사에서 확인하세요.");
  else if (dsrBasis === "smallCredit") flags.push(`${small / 10_000}만원 이하 소액 신용대출은 DSR 한도를 따지지 않는 것으로 계산했습니다.`);
  else if (dsrBasis === "unverified") flags.push("이 종류가 DSR에 들어가는지 공식 자료로 확인하지 못해, 들어간다고 보고 낮춰 잡았습니다.");
  else if (counts) flags.push(`DSR 계산에 들어갑니다 (${tier.label} 한도 ${cap * 100}%).`);
  if (limitedBy === "dsr") flags.push("DSR 여력 때문에 필요한 금액보다 적게 잡혔습니다.");
  if (c.lenderTier === "card" || c.lenderTier === "savings_bank_capital") flags.push("2금융·카드 대출은 신용점수에 불리하게 작용할 수 있습니다.");
  if (c.kind === "overdraft") flags.push("마이너스통장은 쓴 금액이 아니라 한도 금액으로 총대출액에 잡힙니다.");
  if (c.kind === "insurance_policy") flags.push("대출 원리금이 해지환급금을 넘으면 보험 계약이 해지될 수 있습니다.");
  if (c.repayment !== "amortizing" && usable > 0) flags.push(`만기(${c.termMonths}개월 뒤)에 ${c.repayment === "bullet" ? "원금과 이자를" : "원금을"} 한꺼번에 갚아야 합니다.`);

  return {
    ...base, feasible: true, problems: [], usableAmount: usable, limitedBy,
    limits: { candidate: c.maxAmount === undefined ? null : Math.floor(c.maxAmount), collateral: secured.limit, dsr: byDsr },
    monthlyPayment: range("monthlyPayment"), totalInterest: range("totalInterest"), atMaturity: range("atMaturity"),
    fees: won((c.fees?.fixed ?? 0) + (c.fees?.rate ?? 0) * usable),
    countsTowardDsr: counts, dsrBasis, dsrAfter, flags, missing,
  };
}

// ── 경로 ──────────────────────────────────────────────────────────────────
export type BorrowInput = {
  /** 필요한 금액 (원). */
  amount: number;
  candidates: Candidate[];
  loans?: ExistingLoan[];
  /** 세전 연소득. 모르면 비워 둔다 — DSR 관련 값은 계산하지 않는다. */
  annualIncome?: number | null;
  collateral?: Collateral;
  /** 담보 가액 대비 빌려주는 비율을 알고 있으면 준다. */
  collateralRatios?: CollateralRatios;
  /** 모든 후보에 같은 DSR 한도를 쓰려면 준다. 없으면 금융사 구분별 규제 값을 쓴다. */
  dsrCap?: number;
  homeInRegulatedArea?: boolean;
  /** DSR을 계산할 때 금리에 더할 가산금리(스트레스 DSR). 기본 0. */
  stressRate?: number;
};
export type RouteStep = Pick<CandidateResult, "name" | "kind" | "kindLabel" | "lenderTier" | "tierLabel" | "rate" | "termMonths" | "repayment" | "limitedBy" | "countsTowardDsr" | "dsrAfter" | "source"> & {
  order: number; amount: number; monthlyPayment: Range; totalInterest: Range; atMaturity: Range; fees: number;
};

/**
 * 필요한 금액을 싼 후보부터 채운다. 후보의 한도, 담보 한도, DSR 여력을 넘지 않는다.
 * 순서: 예상 연 비용(금리 범위의 가운데 + 수수료를 기간으로 나눈 값)이 낮은 것 먼저.
 * 같으면 최고 금리 → 최저 금리 → 금융사 구분(정책·은행·보험·카드·저축은행) → 이름 → 입력 순서.
 */
export function planBorrowing(input: BorrowInput) {
  if (!(typeof input.amount === "number" && Number.isFinite(input.amount) && input.amount > 0)) throw new Error("필요한 금액은 0보다 큰 숫자(원)로 주세요.");
  const need = Math.round(input.amount);
  const stressRate = isAmount(input.stressRate) ? input.stressRate : 0;
  if (input.dsrCap !== undefined && !(input.dsrCap > 0 && input.dsrCap <= 1)) throw new Error("DSR 한도(dsrCap)는 0보다 크고 1 이하인 숫자로 주세요 (0.4 = 40%).");
  const existing = debtService({ loans: input.loans ?? [], annualIncome: input.annualIncome, dsrCap: input.dsrCap });
  const income = existing.annualIncome;
  const threshold = LOAN_RULES.dsrTotalDebtThreshold.value;
  const overThreshold = existing.totalBalance + need > threshold;
  const enforceDsr = income !== null && overThreshold;
  const context = (remaining: number, usedAnnual: number, collateralUsed: Context["collateralUsed"]): Context => ({
    need: remaining, income, enforceDsr, usedAnnual, dsrCap: input.dsrCap, stressRate,
    collateral: input.collateral ?? {}, ratios: input.collateralRatios ?? {}, homeInRegulatedArea: input.homeInRegulatedArea, collateralUsed,
  });

  // 후보마다 혼자서 필요한 금액을 다 맡는다면 어떻게 되는지.
  const alone = input.candidates.map((c) => evaluate(c, context(need, existing.annualRepayment, {})));
  const costRate = (i: number) => {
    const c = input.candidates[i], r = alone[i];
    const feeRate = r.usableAmount > 0 ? (r.fees ?? 0) / r.usableAmount / (c.termMonths / 12) : 0;
    return (c.rateMin + c.rateMax) / 2 + feeRate;
  };
  const order = alone.map((_, i) => i).filter((i) => alone[i].feasible && alone[i].usableAmount > 0).sort((a, b) => {
    const ca = input.candidates[a], cb = input.candidates[b];
    return costRate(a) - costRate(b) || ca.rateMax - cb.rateMax || ca.rateMin - cb.rateMin
      || LENDER_TIERS[ca.lenderTier].order - LENDER_TIERS[cb.lenderTier].order
      || (ca.name < cb.name ? -1 : ca.name > cb.name ? 1 : 0) || a - b;
  });

  const steps: RouteStep[] = [];
  let remaining = need, usedAnnual = existing.annualRepayment;
  const collateralUsed: Context["collateralUsed"] = {};
  for (const i of order) {
    if (remaining <= 0) break;
    const c = input.candidates[i];
    const r = evaluate(c, context(remaining, usedAnnual, collateralUsed));
    if (!r.feasible || r.usableAmount <= 0) continue;
    steps.push({
      order: steps.length + 1, name: r.name, kind: r.kind, kindLabel: r.kindLabel, lenderTier: r.lenderTier, tierLabel: r.tierLabel,
      amount: r.usableAmount, rate: r.rate, termMonths: r.termMonths, repayment: r.repayment,
      monthlyPayment: r.monthlyPayment!, totalInterest: r.totalInterest!, atMaturity: r.atMaturity!, fees: r.fees!,
      limitedBy: r.limitedBy, countsTowardDsr: r.countsTowardDsr, dsrAfter: r.dsrAfter, source: r.source,
    });
    remaining -= r.usableAmount;
    if (r.countsTowardDsr) usedAnnual += r.usableAmount * dsrAnnualPerWon(c, c.rateMax + stressRate);
    const key = LOAN_KINDS[c.kind].collateral;
    if (key) collateralUsed[key] = (collateralUsed[key] ?? 0) + r.usableAmount;
  }
  const sum = (pick: (s: RouteStep) => number) => steps.reduce((total, s) => total + pick(s), 0);
  const sumRange = (k: "monthlyPayment" | "totalInterest" | "atMaturity"): Range => ({ min: sum((s) => s[k].min), max: sum((s) => s[k].max) });

  const assumptions = [
    ...existing.assumptions,
    !overThreshold
      ? `기존 대출과 필요한 금액을 더해 ${threshold / 100_000_000}억원 이하라 차주단위 DSR 규제 대상이 아닌 것으로 보고, DSR로 금액을 줄이지 않았습니다(DSR 값은 참고용).`
      : income === null ? "연소득을 몰라 DSR 한도로 금액을 줄이지 못했습니다. 실제 한도는 더 작을 수 있습니다."
        : input.dsrCap !== undefined ? `DSR 한도는 받은 값 ${input.dsrCap * 100}%를 모든 후보에 썼습니다.`
          : `DSR 한도는 은행 ${LOAN_RULES.dsrCapBank.value * 100}%, 2금융권 ${LOAN_RULES.dsrCapNonBank.value * 100}%를 썼습니다.`,
    `DSR에 잡히는 상환액: 원리금균등은 실제 납입액, 신용대출·마이너스통장은 원금을 ${LOAN_RULES.dsrCreditMaturityYears.value}년에 나눠 갚는 것으로, 그 밖의 만기 일시상환은 약정 기간에 나눠 갚는 것으로 보고 최고 금리로 계산했습니다.`,
    stressRate > 0 ? `DSR 계산에 가산금리 ${ratio(stressRate * 100)}%p를 더했습니다.` : "스트레스 DSR 가산금리는 넣지 않았습니다. 변동금리 대출의 실제 한도는 더 작을 수 있습니다.",
    "만기일시(bullet)는 내지 않은 이자가 달마다 원금에 더해진다고 보고(월 복리) 계산했습니다.",
    "금리 범위는 받은 후보의 최저·최고 금리이고, 실제 금리와 한도는 금융사 심사로 정해집니다.",
  ];
  return {
    need,
    debtService: existing,
    dsr: { enforced: enforceDsr, totalDebtAfter: existing.totalBalance + need, threshold, capBank: input.dsrCap ?? LOAN_RULES.dsrCapBank.value, capNonBank: input.dsrCap ?? LOAN_RULES.dsrCapNonBank.value },
    candidates: alone,
    route: {
      steps, covered: need - Math.max(0, remaining), uncovered: Math.max(0, remaining),
      monthlyPayment: sumRange("monthlyPayment"), totalInterest: sumRange("totalInterest"), atMaturity: sumRange("atMaturity"), fees: sum((s) => s.fees),
      /** 경로를 다 받은 뒤의 DSR (최고 금리 기준). */
      dsrAfter: income === null ? null : ratio(usedAnnual / income),
      note: remaining > 0 ? `받은 후보들의 한도와 DSR 여력으로는 ${won(remaining).toLocaleString("ko-KR")}원이 모자랍니다.` : null,
    },
    missing: [...new Set(alone.flatMap((r) => r.missing))],
    assumptions,
    rules: loanRulesUsed(),
  };
}
