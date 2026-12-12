// 바로 추가할 수 있는 기본 미니앱. 보드의 "미니앱 추가"에서 고르면 이 정의가 그대로 내 보드에 복사된다.
// 복사한 뒤에는 내 것이므로 채팅에서 고쳐 달라고 할 수 있다. 여기 정의는 parseApp을 통과해야 하고(tests/apps.test.ts),
// SQL은 실제 원장에서 돌아야 한다(tests/agent.test.ts). 날짜는 한국 날짜가 되도록 'now','+9 hours'로 쓴다.
import type { AppSpec } from "./apps.ts";

export type AppTemplate = AppSpec & { /** 목록에서 알아보는 이름. 같은 것을 두 번 추가했는지 볼 때도 쓴다. */ template: string };

const THIS_MONTH = "strftime('%Y-%m', 'now', '+9 hours')";
const TODAY = "date('now', '+9 hours')";
/** 이번 달을 뺀 최근 석 달의 한 달 평균. 지난 달이 없으면 값이 없다(0이 아니다). */
const AVG_SPEND = `SELECT ROUND(AVG(s)) FROM (SELECT SUM(spend) AS s FROM v_spending WHERE month < ${THIS_MONTH} GROUP BY month ORDER BY month DESC LIMIT 3)`;
const AVG_INCOME = `SELECT ROUND(AVG(s)) FROM (SELECT SUM(amount) AS s FROM v_txn WHERE category_kind = 'income' AND month < ${THIS_MONTH} GROUP BY month ORDER BY month DESC LIMIT 3)`;
/** 석 달 넘게 같은 이름으로 비슷한 금액이 한 달에 한 번꼴로 나간 결제. 월세와 대출이자는 뺀다. */
const RECURRING = `FROM v_spending WHERE category_id NOT IN ('housing.rent', 'finance.interest') GROUP BY description
HAVING COUNT(DISTINCT month) >= 3 AND COUNT(*) <= COUNT(DISTINCT month) * 1.5 AND MAX(spend) <= MIN(spend) * 1.3 AND MAX(date) >= date('now', '+9 hours', '-45 days')`;

export const APP_CATALOG: AppTemplate[] = [
  {
    template: "budget", title: "이번 달 예산", about: "예산을 정하면 남은 돈과 하루에 쓸 수 있는 돈을 알려 줘요", icon: "wallet", tone: "blue",
    inputs: [{ key: "budget", label: "한 달 예산", kind: "amount", value: "round(avg_spend, 10000)", help: "처음에는 최근 석 달의 평균 소비로 채워 둬요" }],
    values: [
      { key: "spent", sql: `SELECT COALESCE(SUM(spend), 0) FROM v_spending WHERE month = ${THIS_MONTH}` },
      { key: "days_left", sql: `SELECT CAST(julianday(date('now', '+9 hours', 'start of month', '+1 month')) - julianday(${TODAY}) AS INTEGER)` },
      { key: "avg_spend", sql: AVG_SPEND },
    ],
    blocks: [
      { type: "meter", title: "이번 달 쓴 돈", value: "spent", goal: "budget", format: "won" },
      { type: "result", title: "남은 예산", expr: "budget - spent", format: "won" },
      { type: "result", title: "오늘부터 하루에 쓸 수 있는 돈", expr: "max(0, budget - spent) / max(1, days_left)", format: "won", note: "남은 예산을 이번 달 남은 날로 나눈 값이에요." },
      { type: "bar", title: "이번 달 분류별 소비", sql: `SELECT category_group AS 분류, SUM(spend) AS 금액 FROM v_spending WHERE month = ${THIS_MONTH} GROUP BY category_group ORDER BY 금액 DESC`, format: "won" },
      { type: "line", title: "이번 달 날짜별 소비", sql: `SELECT date AS 날짜, SUM(spend) AS 금액 FROM v_spending WHERE month = ${THIS_MONTH} GROUP BY date ORDER BY date`, format: "won" },
    ],
  },
  {
    template: "quit", title: "퇴사 시뮬레이터", about: "생활비와 퇴직금을 바꿔 가며 얼마나 버틸 수 있는지 봐요", icon: "coin", tone: "purple",
    inputs: [
      { key: "living", label: "한 달 생활비", kind: "amount", value: "round(avg_spend, 10000)", help: "처음에는 최근 석 달의 평균 소비로 채워 둬요" },
      { key: "lump", label: "퇴직금·목돈", kind: "amount", value: 0 },
      { key: "side", label: "쉬는 동안 월 소득", kind: "amount", value: 0 },
    ],
    values: [{ key: "cash", sql: "SELECT cash FROM v_networth" }, { key: "avg_spend", sql: AVG_SPEND }],
    blocks: [
      { type: "result", title: "소득 없이 버틸 수 있는 기간", expr: "if(living <= side, 1200, (cash + lump) / (living - side))", format: "months", note: "통장과 저축 계좌의 현금만 셌어요. 투자 자산과 부동산은 넣지 않았습니다." },
      { type: "result", title: "6개월 쉬면 남는 현금", expr: "cash + lump - 6 * (living - side)", format: "won" },
      { type: "result", title: "1년 쉬면 남는 현금", expr: "cash + lump - 12 * (living - side)", format: "won" },
      { type: "line", title: "순자산 추이", sql: "SELECT as_of AS 날짜, cash + investments - liabilities AS 순자산 FROM networth_snapshot ORDER BY as_of", format: "won" },
    ],
  },
  {
    template: "goal", title: "목표 금액 모으기", about: "목표와 기간을 정하면 매달 얼마를 모아야 하는지 계산해요", icon: "chart", tone: "green",
    inputs: [
      { key: "target", label: "목표 금액", kind: "amount", value: 100_000_000 },
      { key: "months", label: "기간", kind: "number", unit: "개월", value: 36, min: 6, max: 120, step: 6, slider: true },
      { key: "rate", label: "예상 연수익률", kind: "percent", value: 3, min: 0, max: 10, step: 0.5, slider: true, help: "가정이에요. 보장된 수익이 아닙니다" },
    ],
    values: [{ key: "have", sql: "SELECT cash + investments FROM v_networth" }, { key: "avg_income", sql: AVG_INCOME }, { key: "avg_spend", sql: AVG_SPEND }],
    blocks: [
      { type: "meter", title: "지금 모은 돈", value: "have", goal: "target", format: "won", note: "현금과 투자 자산을 더한 값이에요." },
      { type: "result", title: "매달 모아야 하는 돈", expr: "max(0, need(target, have, rate / 100, months))", format: "won" },
      { type: "result", title: "지금 속도로 기간 뒤에 모이는 돈", expr: "fv(have, avg_income - avg_spend, rate / 100, months)", format: "won", note: "최근 석 달의 한 달 평균 (소득 − 소비)를 그대로 모은다고 봤어요." },
    ],
  },
  {
    template: "loan", title: "대출 상환 계산기", about: "금액·금리·기간을 바꿔 가며 매달 갚을 돈을 봐요", icon: "bank", tone: "orange",
    inputs: [
      { key: "principal", label: "대출 금액", kind: "amount", value: 300_000_000 },
      { key: "rate", label: "금리", kind: "percent", value: 4.5, min: 0.5, max: 15, step: 0.1, slider: true },
      { key: "years", label: "기간", kind: "number", unit: "년", value: 30, min: 1, max: 40, step: 1, slider: true },
    ],
    values: [{ key: "avg_income", sql: AVG_INCOME }],
    blocks: [
      { type: "result", title: "매달 갚는 돈", expr: "pmt(principal, rate / 100, years)", format: "won", note: "원리금균등 기준이에요. 실제 금리와 한도는 금융사 심사로 정해집니다." },
      { type: "result", title: "이자로 내는 돈", expr: "pmt(principal, rate / 100, years) * years * 12 - principal", format: "won" },
      { type: "meter", title: "월 소득에서 차지하는 몫", value: "pmt(principal, rate / 100, years)", goal: "avg_income", format: "won", note: "최근 석 달의 한 달 평균 소득과 견줬어요." },
    ],
  },
  {
    template: "recurring", title: "매달 나가는 결제", about: "구독·보험·통신비처럼 자동으로 나가는 돈을 모아 봐요", icon: "card", tone: "red",
    inputs: [{ key: "cut", label: "이만큼 줄인다면", kind: "percent", value: 20, min: 0, max: 100, step: 10, slider: true }],
    values: [{ key: "monthly", sql: `SELECT COALESCE(SUM(m), 0) FROM (SELECT AVG(spend) AS m ${RECURRING})` }],
    blocks: [
      { type: "result", title: "한 달에 나가는 돈", expr: "monthly", format: "won" },
      { type: "result", title: "줄이면 1년에 아끼는 돈", expr: "monthly * 12 * cut / 100", format: "won" },
      { type: "table", title: "매달 같은 금액이 나가는 결제", sql: `SELECT description AS 결제처, CAST(ROUND(AVG(spend)) AS INTEGER) AS 한달, COUNT(DISTINCT month) AS 개월 ${RECURRING} ORDER BY 한달 DESC LIMIT 30`, note: "석 달 넘게 같은 이름으로 비슷한 금액이 나간 결제예요. 월세와 대출이자는 뺐습니다." },
    ],
  },
  {
    template: "small", title: "작은 돈 모으기", about: "카페·배달·편의점·택시에 쓰는 돈을 줄이면 얼마가 모이는지 봐요", icon: "coin", tone: "teal",
    inputs: [
      { key: "cut", label: "줄이는 정도", kind: "percent", value: 30, min: 0, max: 100, step: 10, slider: true },
      { key: "years", label: "기간", kind: "number", unit: "년", value: 5, min: 1, max: 10, step: 1, slider: true },
      { key: "rate", label: "예상 연수익률", kind: "percent", value: 3, min: 0, max: 10, step: 0.5, slider: true, help: "가정이에요. 보장된 수익이 아닙니다" },
    ],
    values: [{ key: "small", sql: `SELECT ROUND(COALESCE(SUM(spend), 0) / 3.0) FROM v_spending WHERE category_id IN ('food.cafe', 'food.delivery', 'food.convenience', 'transport.taxi') AND date >= date('now', '+9 hours', '-90 days')` }],
    blocks: [
      { type: "result", title: "작은 돈으로 한 달에 나가는 돈", expr: "small", format: "won", note: "최근 90일의 카페·간식, 배달, 편의점, 택시를 한 달로 나눈 값이에요." },
      { type: "result", title: "줄이면 1년에 아끼는 돈", expr: "small * 12 * cut / 100", format: "won" },
      { type: "result", title: "아낀 돈을 모아 굴리면", expr: "fv(0, small * cut / 100, rate / 100, years * 12)", format: "won" },
      { type: "bar", title: "어디에 쓰는지 (최근 90일)", sql: `SELECT category AS 분류, SUM(spend) AS 금액 FROM v_spending WHERE category_id IN ('food.cafe', 'food.delivery', 'food.convenience', 'transport.taxi') AND date >= date('now', '+9 hours', '-90 days') GROUP BY category ORDER BY 금액 DESC`, format: "won" },
    ],
  },
];
