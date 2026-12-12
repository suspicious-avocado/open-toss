// 차트는 원장에 다시 접근하지 않고 답변 당시의 값만으로 그린다.
export type RunwayChart = {
  type: "chart";
  kind: "runway";
  assets: number;
  expense: number;
  income: number;
  rate: number;
  months: number;
  comparison?: { cut: number; months: number };
};

export type ChartPart = RunwayChart | {
  type: "chart";
  kind: "bar" | "line" | "compare" | "column";
  title: string;
  unit: "원" | "개월" | "건" | "%" | "명" | "회";
  points: { label: string; value: number }[];
};

const num = (value: number) => value.toLocaleString("ko-KR", { maximumFractionDigits: 6 });

/** 답변을 복사하거나 앞선 대화를 다른 엔진에 넘길 때도 차트의 숫자를 보존한다. */
export function chartText(c: ChartPart): string {
  if (c.kind !== "runway") return [c.title, ...c.points.map(p => `${p.label} ${num(p.value)}${c.unit}`)].join("\n");
  const alt = c.comparison;
  return [
    `자산 소진 예상 시점 약 ${c.months}개월`,
    `자산 ${num(c.assets)}원 · 월 지출 ${num(c.expense)}원 · 월 소득 ${num(c.income)}원 · 실질 연수익률 ${num(c.rate * 100)}%`,
    ...(alt ? [`매달 ${num(alt.cut)}원 절약 시 약 ${alt.months}개월`] : []),
    "세금과 건강보험료 변화는 제외한 추정치입니다.",
  ].join("\n");
}
