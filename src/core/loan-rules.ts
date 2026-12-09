// 대출 경로 계산에 쓰는 규제·제도 값. 시장 금리가 아니라 법령과 감독 기준에서 정해진 것만 둔다.
// 항목마다 값, 출처(공식 페이지), 확인한 날짜를 함께 적는다. 공식 페이지에서 확인하지 못한 숫자는 넣지 않고,
// 계산은 그 값을 "모름"으로 다룬다(예: 예·적금 담보대출의 담보인정비율은 은행마다 달라 여기에 없다).
// 값을 고칠 때는 출처를 다시 열어 보고 asOf를 그날로 바꾼다.

export type RuleSource = { title: string; url: string };
export type Rule<T> = {
  value: T;
  /** 이 값이 무엇인지 한 줄로. 도구 결과에 그대로 실린다. */
  label: string;
  source: RuleSource;
  /** 출처에서 이 값을 확인한 날 (YYYY-MM-DD). */
  asOf: string;
  note?: string;
};

const DECREE: RuleSource = {
  title: "대부업 등의 등록 및 금융이용자 보호에 관한 법률 시행령 제5조제2항·제9조제1항 (국가법령정보센터, 시행 2026. 10. 2.)",
  url: "https://www.law.go.kr/법령/대부업등의등록및금융이용자보호에관한법률시행령",
};
const FSC_2026: RuleSource = {
  title: "금융위원회, 부동산 시장 안정을 위한 금융 종합대책 ② (2026. 8. 13.)",
  url: "https://www.fsc.go.kr/no040000?cnId=3374",
};
const FSC_2021: RuleSource = {
  title: "금융위원회 보도자료, 「가계부채 관리 강화방안」 발표 (2021. 10. 26.)",
  url: "https://www.fsc.go.kr/no010101/76740",
};
const FSC_QNA_2021: RuleSource = {
  title: "금융위원회, 가계부채 관리 강화방안 Q&A ② (대한민국 정책브리핑, 2021. 10. 29.)",
  url: "https://www.korea.kr/news/policyNewsView.do?newsId=148894892",
};
const FSS_INSURANCE: RuleSource = {
  title: "금융감독원 금융소비자 정보포털, 보험 가입 후 기본사항 — 보험계약대출",
  url: "https://law.fss.or.kr/main/prc/is/sub/is015.jsp?menuNo=900419",
};

export const LOAN_RULES = {
  /** 이보다 높은 금리는 법으로 받을 수 없다. 입력된 금리가 이를 넘으면 잘못된 값으로 본다. */
  maxLegalRate: {
    value: 0.2, label: "법정 최고금리 (연 20%)", source: DECREE, asOf: "2026-12-09",
    note: "대부업자와 여신금융기관(은행·카드·저축은행 등)의 대출에 적용. 개인 간 거래는 이자제한법 시행령이 같은 값으로 정한다.",
  },
  dsrCapBank: {
    value: 0.4, label: "차주단위 DSR 한도 — 은행 (40%)", source: FSC_2026, asOf: "2026-12-09",
  },
  dsrCapNonBank: {
    value: 0.5, label: "차주단위 DSR 한도 — 2금융권 (50%)", source: FSC_2026, asOf: "2026-12-09",
    note: "보험·카드·캐피탈·저축은행·상호금융을 묶은 값.",
  },
  dsrTotalDebtThreshold: {
    value: 100_000_000, label: "차주단위 DSR이 적용되는 총대출액 (1억원 초과)", source: FSC_QNA_2021, asOf: "2026-12-09",
    note: "기존 대출과 새로 신청하는 대출을 더한 금액. 마이너스통장은 쓴 금액이 아니라 한도 금액으로 센다. 2022년 7월부터 1억원.",
  },
  dsrCreditMaturityYears: {
    value: 5, label: "DSR을 계산할 때 신용대출 원금을 나눠 갚는다고 보는 기간 (5년)", source: FSC_2021, asOf: "2026-12-09",
    note: "만기에 한꺼번에 갚는 신용대출도 DSR 계산에서는 원금을 5년에 나눠 갚는 것으로 본다.",
  },
  dsrExemptKinds: {
    value: ["deposit_secured", "insurance_policy"] as string[],
    label: "새로 받을 때 DSR 수준과 상관없이 받을 수 있는 대출 — 예·적금 담보대출, 보험계약대출", source: FSC_QNA_2021, asOf: "2026-12-09",
    note: "같은 목록에 서민금융상품, 전세자금대출, 중도금·이주비 대출, 할부·리스·현금서비스 등도 있다. 2021년 10월 자료이므로 받기 전에 금융사에서 확인한다.",
  },
  dsrExemptSmallCredit: {
    value: 3_000_000, label: "DSR 예외인 소액 신용대출 (300만원 이하)", source: FSC_QNA_2021, asOf: "2026-12-09",
  },
  cardLoanCountsTowardDsr: {
    value: true, label: "카드론은 차주단위 DSR 계산에 들어간다 (2022년 1월부터)", source: FSC_2021, asOf: "2026-12-09",
  },
  insuranceLoanMaxRatio: {
    value: 1, label: "보험계약대출 한도의 상한 — 해지환급금 범위 안", source: FSS_INSURANCE, asOf: "2026-12-09",
    note: "실제로 빌려주는 비율은 보험사와 상품마다 이보다 낮다. 상한으로만 쓴다.",
  },
  ltvRegulatedArea: {
    value: 0.4, label: "주택담보대출 LTV — 규제지역 (40%)", source: FSC_2026, asOf: "2026-12-09",
    note: "지역·주택 수·자금 용도에 따라 금액 한도가 따로 있을 수 있다.",
  },
  ltvOtherArea: {
    value: 0.7, label: "주택담보대출 LTV — 비규제지역 (70%)", source: FSC_2026, asOf: "2026-12-09",
  },
} satisfies Record<string, Rule<unknown>>;

export type LoanRuleKey = keyof typeof LOAN_RULES;

/** 도구 결과에 싣는 꼴: 어떤 값을, 어느 자료에서, 언제 확인했는지. */
export function loanRulesUsed(keys: LoanRuleKey[] = Object.keys(LOAN_RULES) as LoanRuleKey[]) {
  return keys.map((key) => {
    const rule: Rule<unknown> = LOAN_RULES[key];
    return { key, label: rule.label, value: rule.value, source: rule.source, asOf: rule.asOf, ...(rule.note ? { note: rule.note } : {}) };
  });
}
