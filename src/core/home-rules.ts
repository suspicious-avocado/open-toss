// 집을 살 때 드는 세금과 중개보수의 법정 값. loan-rules.ts와 같은 꼴로 값, 출처(국가법령정보센터), 확인한 날짜를 함께 적는다.
// 법령에서 직접 확인한 것만 둔다. 법무사 보수, 국민주택채권 할인 비용, 인지세처럼 여기서 확인하지 않은 비용은 넣지 않고
// 계산 결과의 "따로 확인할 비용"으로만 알린다. 값을 고칠 때는 출처를 다시 열어 보고 asOf를 그날로 바꾼다.
import type { Rule, RuleSource } from "./loan-rules.ts";

const LOCAL_TAX_11: RuleSource = {
  title: "지방세법 제11조제1항제8호 (국가법령정보센터, 시행 2026. 7. 1., 법률 제21308호)",
  url: "https://www.law.go.kr/법령/지방세법/제11조",
};
const LOCAL_TAX_151: RuleSource = {
  title: "지방세법 제151조제1항제1호 (국가법령정보센터, 시행 2026. 7. 1., 법률 제21308호)",
  url: "https://www.law.go.kr/법령/지방세법/제151조",
};
const RURAL_TAX_5: RuleSource = {
  title: "농어촌특별세법 제5조제1항제6호 (국가법령정보센터, 시행 2026. 5. 12., 법률 제21611호)",
  url: "https://www.law.go.kr/법령/농어촌특별세법/제5조",
};
const RURAL_TAX_4: RuleSource = {
  title: "농어촌특별세법 제4조제11호, 같은 법 시행령 제4조제5항, 주택법 제2조제6호 (국가법령정보센터, 시행 2026. 5. 12.)",
  url: "https://www.law.go.kr/법령/농어촌특별세법/제4조",
};
const BROKER_FEE: RuleSource = {
  title: "공인중개사법 시행규칙 제20조제1항·별표 1 주택 중개보수 상한요율 (국가법령정보센터, 시행 2026. 8. 28.)",
  url: "https://www.law.go.kr/법령/공인중개사법시행규칙/제20조",
};

/** 중개보수 구간: 거래금액이 below 미만이면 rate, 금액 한도(max)가 있으면 그보다 많이 받지 못한다. */
export type FeeBracket = { below: number | null; rate: number; max?: number };

export const HOME_RULES = {
  /** 유상거래로 주택을 살 때의 취득세 표준세율. 6억~9억 사이는 계산식으로 정한다. */
  acquisitionTax: {
    value: { lowUpTo: 600_000_000, lowRate: 0.01, highOver: 900_000_000, highRate: 0.03 },
    label: "주택 매매 취득세율 — 6억원 이하 1%, 6억원 초과 9억원 이하 (취득가액 × 2/3억원 − 3)%, 9억원 초과 3%",
    source: LOCAL_TAX_11, asOf: "2026-12-09",
    note: "6억~9억 구간의 세율은 소수점 넷째 자리까지 계산한다(다섯째 자리에서 반올림). 1세대가 2주택 이상이 되거나 법인이 사면 중과세율(제13조의2, 8%·12%)이 따로 있고, 생애최초 구입 등의 감면은 지방세특례제한법에 있다. 여기서는 표준세율만 쓴다.",
  },
  /** 지방교육세는 취득세율의 절반을 적용해 계산한 금액의 20%다. 곧 취득세액의 10%. */
  localEducationTaxShare: {
    value: 0.1, label: "지방교육세 — 주택 매매는 취득세율의 절반으로 계산한 금액의 20% (취득세액의 10%)",
    source: LOCAL_TAX_151, asOf: "2026-12-09",
  },
  ruralSpecialTaxRate: {
    value: 0.002, label: "농어촌특별세 — 취득세 표준세율을 2%로 보고 계산한 세액의 10% (집값의 0.2%)",
    source: RURAL_TAX_5, asOf: "2026-12-09",
  },
  ruralSpecialTaxExemptAreaM2: {
    value: 85, label: "농어촌특별세 비과세 — 국민주택규모(전용 85㎡) 이하 주택의 취득세",
    source: RURAL_TAX_4, asOf: "2026-12-09",
    note: "수도권 밖의 도시지역이 아닌 읍·면에서는 전용 100㎡ 이하까지다. 여기서는 85㎡만 쓴다.",
  },
  brokerageFeeCaps: {
    value: [
      { below: 50_000_000, rate: 0.006, max: 250_000 },
      { below: 200_000_000, rate: 0.005, max: 800_000 },
      { below: 900_000_000, rate: 0.004 },
      { below: 1_200_000_000, rate: 0.005 },
      { below: 1_500_000_000, rate: 0.006 },
      { below: null, rate: 0.007 },
    ] as FeeBracket[],
    label: "주택 매매 중개보수 상한요율 — 5천만원 미만 0.6%(한도 25만원), 2억원 미만 0.5%(한도 80만원), 9억원 미만 0.4%, 12억원 미만 0.5%, 15억원 미만 0.6%, 15억원 이상 0.7%",
    source: BROKER_FEE, asOf: "2026-12-09",
    note: "한쪽이 내는 보수의 상한이다. 실제 보수는 시·도 조례의 요율 한도 안에서 중개사와 협의해 정하고, 부가가치세는 따로다.",
  },
} satisfies Record<string, Rule<unknown>>;

export type HomeRuleKey = keyof typeof HOME_RULES;

/** 도구 결과에 싣는 꼴: 어떤 값을, 어느 법령에서, 언제 확인했는지. */
export function homeRulesUsed(keys: HomeRuleKey[] = Object.keys(HOME_RULES) as HomeRuleKey[]) {
  return keys.map((key) => {
    const rule: Rule<unknown> = HOME_RULES[key];
    return { key, label: rule.label, value: rule.value, source: rule.source, asOf: rule.asOf, ...(rule.note ? { note: rule.note } : {}) };
  });
}
