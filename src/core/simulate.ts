// 재무 시뮬레이션. 순수 함수이며 모든 결과에 사용한 가정을 함께 돌려준다.
// 수익률은 실질(물가 차감) 기준의 연율로 받고, 금액은 현재 가치의 원 단위다.

const monthlyRate = (annual: number) => Math.pow(1 + annual, 1 / 12) - 1;
const won = (n: number) => Math.round(n);

/** 매달 말 납입할 때 n개월 뒤 미래가치. */
export function futureValue(present: number, monthly: number, annualReturn: number, months: number): number {
  const r = monthlyRate(annualReturn);
  if (Math.abs(r) < 1e-12) return present + monthly * months;
  const g = Math.pow(1 + r, months);
  return present * g + monthly * ((g - 1) / r);
}

/** 목표 금액에 도달하려면 매달 얼마를 넣어야 하는가. */
export function requiredMonthly(target: number, present: number, annualReturn: number, months: number): number {
  if (months <= 0) return Math.max(0, target - present);
  const r = monthlyRate(annualReturn);
  if (Math.abs(r) < 1e-12) return (target - present) / months;
  const g = Math.pow(1 + r, months);
  return ((target - present * g) * r) / (g - 1);
}

/** 원리금균등 월 상환액. */
export function loanPayment(principal: number, annualRate: number, years: number): number {
  const r = annualRate / 12;
  const n = years * 12;
  if (r === 0) return principal / n;
  return (principal * r) / (1 - Math.pow(1 + r, -n));
}

/** 월 상환액 한도로 빌릴 수 있는 원금 (loanPayment의 역). */
export function principalForPayment(payment: number, annualRate: number, years: number): number {
  const r = annualRate / 12;
  const n = years * 12;
  if (r === 0) return payment * n;
  return (payment * (1 - Math.pow(1 + r, -n))) / r;
}

export type RunwayInput = {
  liquidAssets: number; monthlyExpense: number; monthlyIncome?: number; annualReturn?: number; maxYears?: number;
};
/** 지금 퇴사하면 얼마나 버티는가: 자산이 0이 될 때까지 달 단위로 굴린다. */
export function simulateRunway(i: RunwayInput) {
  const income = i.monthlyIncome ?? 0;
  const annualReturn = i.annualReturn ?? 0.02;
  const r = monthlyRate(annualReturn);
  const maxMonths = (i.maxYears ?? 60) * 12;
  let balance = i.liquidAssets;
  let months = 0;
  const yearly: { year: number; balance: number }[] = [];
  while (months < maxMonths && balance > 0) {
    balance = balance * (1 + r) + income - i.monthlyExpense;
    months++;
    if (months % 12 === 0) yearly.push({ year: months / 12, balance: won(Math.max(0, balance)) });
  }
  const sustainable = balance > 0;
  return {
    months: sustainable ? null : months,
    years: sustainable ? null : Math.round((months / 12) * 10) / 10,
    sustainable,
    summary: sustainable
      ? `${i.maxYears ?? 60}년 뒤에도 자산이 남습니다 (수익과 소득이 지출을 감당).`
      : `약 ${Math.floor(months / 12)}년 ${months % 12}개월 뒤 자산이 소진됩니다.`,
    yearly: yearly.slice(0, 40),
    assumptions: {
      liquidAssets: i.liquidAssets, monthlyExpense: i.monthlyExpense, monthlyIncome: income,
      annualRealReturn: annualReturn, note: "지출은 물가만큼만 오른다고 보고 실질 수익률로 계산. 세금·건강보험료 변화는 미반영.",
    },
  };
}

export type RetirementInput = {
  currentAge: number; retireAge: number; lifeExpectancy?: number; currentAssets: number;
  monthlyExpenseInRetirement: number; monthlyPension?: number; pensionStartAge?: number;
  annualReturn?: number; currentMonthlySaving?: number;
};
/** N세 은퇴에 필요한 자산과 지금부터 필요한 월 저축액. */
export function simulateRetirement(i: RetirementInput) {
  const life = i.lifeExpectancy ?? 90;
  const annualReturn = i.annualReturn ?? 0.03;
  const r = monthlyRate(annualReturn);
  const pension = i.monthlyPension ?? 0;
  const pensionStart = Math.max(i.pensionStartAge ?? 65, i.retireAge);
  // 은퇴 시점에 필요한 자산 = 은퇴 후 매달 순지출의 현재가치 합.
  let needed = 0;
  const retireMonths = (life - i.retireAge) * 12;
  for (let m = 1; m <= retireMonths; m++) {
    const age = i.retireAge + m / 12;
    const net = i.monthlyExpenseInRetirement - (age > pensionStart ? pension : 0);
    needed += net / Math.pow(1 + r, m);
  }
  const monthsToRetire = Math.max(0, (i.retireAge - i.currentAge) * 12);
  const required = Math.max(0, requiredMonthly(needed, i.currentAssets, annualReturn, monthsToRetire));
  const projected = futureValue(i.currentAssets, i.currentMonthlySaving ?? 0, annualReturn, monthsToRetire);
  return {
    neededAtRetirement: won(needed),
    requiredMonthlySaving: won(required),
    projectedAtRetirement: won(projected),
    shortfallAtRetirement: won(Math.max(0, needed - projected)),
    onTrack: projected >= needed,
    assumptions: {
      currentAge: i.currentAge, retireAge: i.retireAge, lifeExpectancy: life, currentAssets: i.currentAssets,
      monthlyExpenseInRetirement: i.monthlyExpenseInRetirement, monthlyPension: pension, pensionStartAge: pensionStart,
      annualRealReturn: annualReturn, currentMonthlySaving: i.currentMonthlySaving ?? 0,
      note: "모든 금액은 현재 가치. 실질 수익률(물가 차감) 기준. 국민연금 예상액은 사용자가 준 값만 반영.",
    },
  };
}

export type HomeInput = {
  price: number; years: number; currentAssets: number; annualIncome: number; monthlySaving: number;
  existingAnnualDebtPayment?: number; ltv?: number; dsrLimit?: number; loanRate?: number; loanYears?: number;
  annualReturn?: number; closingCostRate?: number;
};
/** N년 안에 이 가격의 집을 살 수 있는가: LTV·DSR로 대출 한도를 잡고 자기자본 부족분을 본다. */
export function simulateHomePurchase(i: HomeInput) {
  const ltv = i.ltv ?? 0.7;
  const dsr = i.dsrLimit ?? 0.4;
  const rate = i.loanRate ?? 0.045;
  const stressRate = rate + 0.015; // 스트레스 DSR 가산금리
  const loanYears = i.loanYears ?? 30;
  const annualReturn = i.annualReturn ?? 0.03;
  const closing = i.closingCostRate ?? 0.04;

  const byLtv = i.price * ltv;
  const dsrPaymentRoom = Math.max(0, (i.annualIncome * dsr - (i.existingAnnualDebtPayment ?? 0)) / 12);
  const byDsr = principalForPayment(dsrPaymentRoom, stressRate, loanYears);
  const maxLoan = Math.max(0, Math.min(byLtv, byDsr));
  const equityNeeded = i.price * (1 + closing) - maxLoan;
  const months = i.years * 12;
  const projectedEquity = futureValue(i.currentAssets, i.monthlySaving, annualReturn, months);
  const gap = equityNeeded - projectedEquity;
  const requiredSaving = Math.max(0, requiredMonthly(equityNeeded, i.currentAssets, annualReturn, months));
  const payment = loanPayment(maxLoan, rate, loanYears);
  return {
    feasible: gap <= 0,
    maxLoan: won(maxLoan),
    loanLimitedBy: byDsr < byLtv ? "DSR(소득 대비 상환액)" : "LTV(집값 대비 대출)",
    equityNeeded: won(equityNeeded),
    projectedEquity: won(projectedEquity),
    equityGap: won(Math.max(0, gap)),
    requiredMonthlySaving: won(requiredSaving),
    additionalMonthlySavingNeeded: won(Math.max(0, requiredSaving - i.monthlySaving)),
    monthlyLoanPayment: won(payment),
    paymentToIncome: i.annualIncome > 0 ? Math.round(((payment * 12) / i.annualIncome) * 1000) / 1000 : null,
    assumptions: {
      price: i.price, years: i.years, currentAssets: i.currentAssets, annualIncome: i.annualIncome, monthlySaving: i.monthlySaving,
      ltv, dsrLimit: dsr, loanRate: rate, stressRate, loanYears, annualRealReturn: annualReturn, closingCostRate: closing,
      note: "집값은 지금 가격 그대로 가정(상승 미반영). LTV·DSR은 규제지역·생애최초·주택 수에 따라 다르므로 실제 한도는 은행 심사로 확인해야 합니다. 취득세·중개비 등 부대비용은 집값의 일정 비율로 가정.",
    },
  };
}

export type GoalInput = { targetAmount: number; months: number; currentAssets: number; monthlySaving: number; annualReturn?: number };
/** 목표 금액 일반형: 필요한 월 저축액, 현재 속도로의 달성 시점. */
export function simulateGoal(i: GoalInput) {
  const annualReturn = i.annualReturn ?? 0.03;
  const required = Math.max(0, requiredMonthly(i.targetAmount, i.currentAssets, annualReturn, i.months));
  const projected = futureValue(i.currentAssets, i.monthlySaving, annualReturn, i.months);
  let monthsAtCurrentPace: number | null = null;
  const r = monthlyRate(annualReturn);
  let bal = i.currentAssets;
  for (let m = 0; m <= 720; m++) {
    if (bal >= i.targetAmount) { monthsAtCurrentPace = m; break; }
    bal = bal * (1 + r) + i.monthlySaving;
  }
  return {
    requiredMonthlySaving: won(required),
    additionalMonthlyNeeded: won(Math.max(0, required - i.monthlySaving)),
    projectedAtDeadline: won(projected),
    gapAtDeadline: won(Math.max(0, i.targetAmount - projected)),
    onTrack: projected >= i.targetAmount,
    monthsAtCurrentPace,
    assumptions: { ...i, annualRealReturn: annualReturn },
  };
}
