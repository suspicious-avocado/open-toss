// 발견: 거래 내역에서 찾는 사실들. 규칙마다 손으로 셀 수 있는 작은 내역을 만들어 숫자와 근거를 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SEED_CATEGORIES } from "../src/core/categories.ts";
import { findInsights, insightKey, krw, type InsightInput, type InsightTxn } from "../src/core/insights.ts";

const byId = new Map(SEED_CATEGORIES.map((c) => [c.id, c]));
/** 2026-06-01(월요일)부터 n일째 날짜. */
const day = (n: number) => new Date(Date.UTC(2026, 5, 1) + n * 86_400_000).toISOString().slice(0, 10);
let seq = 0;
/** 거래 한 줄. 나간 돈은 음수다. */
function txn(n: number, amount: number, description: string, categoryId = "food.dining", accountKind = "bank"): InsightTxn {
  const c = byId.get(categoryId)!;
  return {
    id: `t${String(++seq).padStart(4, "0")}`, occurred_at: `${day(n)} 12:00`, amount, description,
    category_id: c.id, category: c.name, category_group: c.parentId ? byId.get(c.parentId)!.name : c.name, category_kind: c.kind, account_kind: accountKind,
  };
}
const NONE = { cash: 0, investments: 0, property: 0, liabilities: 0 };
const report = (txns: InsightTxn[], balances: Partial<InsightInput> = {}) => findInsights({ txns, ...NONE, ...balances });
const pick = (txns: InsightTxn[], id: string, balances: Partial<InsightInput> = {}) => report(txns, balances).insights.find((i) => i.id === id);

test("금액 읽기: 100만원부터는 만원 단위로, 1억부터는 억과 만으로 적는다", () => {
  assert.deepEqual([krw(8_400), krw(255_400), krw(1_032_000), krw(15_260_000), krw(100_000_000), krw(123_456_789), krw(-200_000)],
    ["8,400원", "255,400원", "103만원", "1,526만원", "1억원", "1억 2,346만원", "-200,000원"]);
});

test("내역이 없거나 적으면: 짐작하지 않고, 무엇이 더 있어야 하는지 알려 준다", () => {
  assert.deepEqual(report([]), { from: "", to: "", days: 0, txnCount: 0, insights: [], locked: [] });
  // 일주일치: 기간이 필요한 규칙은 모두 잠기고, 어디에 가장 많이 썼는지만 말한다.
  const week = [...Array.from({ length: 7 }, (_, n) => txn(n, -10_000, "식당")), ...Array.from({ length: 5 }, (_, n) => txn(n, -4_000, "버스", "transport.public")), txn(3, -300_000, "어딘가", "pending")];
  const r = report(week);
  assert.deepEqual([r.from, r.to, r.days, r.txnCount], ["2026-06-01", "2026-06-07", 7, 13]);
  // 빨리 볼 수 있는 것부터 늘어놓는다.
  assert.deepEqual(r.locked.map((l) => [l.id, l.need]), [
    ["runway", "한 달 이상의 내역"], ["habit", "한 달 이상의 내역"], ["weekday", "6주 이상의 내역"], ["payday", "월급이 두 번 이상 들어온 내역"],
    ["saving", "소득이 들어온 두 달 이상의 내역"], ["projection", "소득이 들어온 두 달 이상의 내역"], ["recurring", "석 달 이상의 내역"], ["rising", "석 달 이상의 내역"],
  ]);
  // 분류되지 않은 돈이 절반을 넘으면 그것도 말하지 않는다.
  assert.deepEqual(r.insights, []);
  const sorted = report(week.filter((t) => t.category_kind !== "pending"));
  assert.deepEqual(sorted.insights.map((i) => [i.id, i.title, i.detail, i.evidenceCount]), [["top", "쓴 돈의 78%가 식비에 나갔어요", "7일 동안 70,000원 · 전체 소비 90,000원", 7]]);
});

test("요일: 한 요일에 몰리면 다른 요일의 몇 배인지 말하고, 고정 지출과 분류 안 된 거래는 빼고 센다", () => {
  const txns = Array.from({ length: 56 }, (_, n) => [txn(n, -10_000, "식당"), ...(n % 7 === 4 ? [txn(n, -40_000, "술집")] : [])]).flat();
  txns.push(txn(1, -800_000, "월세", "housing.rent"), txn(8, -17_000, "넷플릭스", "subscription"), txn(15, -500_000, "어딘가", "pending"), txn(22, -700_000, "모으기", "transfer.saving"));
  const found = pick(txns, "weekday")!;
  assert.deepEqual([found.title, found.detail, found.score], ["금요일에 다른 요일의 5.0배를 써요", "금요일 하루 평균 50,000원 · 다른 요일 10,000원", 95]);
  assert.deepEqual(found.chart, { labels: ["월", "화", "수", "목", "금", "토", "일"], values: [10_000, 10_000, 10_000, 10_000, 50_000, 10_000, 10_000], hot: [4], format: "won" });
  // 근거는 그 요일의 거래이고 큰 것부터 12건까지 싣는다.
  assert.deepEqual([found.evidenceCount, found.evidence.length, found.evidence[0].description, found.evidence[0].amount], [16, 12, "술집", -40_000]);
  assert.ok(found.evidence.every((e) => new Date(`${e.occurred_at.slice(0, 10)}T00:00:00Z`).getUTCDay() === 5));
  assert.ok(found.how.includes("최근 8주") && found.ask.includes("금요일"));
  // 고르게 쓰면 말하지 않고, 6주가 안 되면 잠긴다.
  assert.equal(pick(Array.from({ length: 56 }, (_, n) => txn(n, -10_000, "식당")), "weekday"), undefined);
  assert.deepEqual(report(txns.filter((t) => t.occurred_at < day(35))).locked.find((l) => l.id === "weekday")?.need, "6주 이상의 내역");
});

test("월급날: 월급 뒤 3일의 몫과, 같은 내역으로 남기는 몫·버티는 기간·3년 뒤 예상·자주 쓰는 곳을 계산한다", () => {
  const txns = Array.from({ length: 90 }, (_, n) => [
    ...(n % 30 === 0 ? [txn(n, 3_000_000, "급여 (주)회사", "income.salary")] : []),
    txn(n, n % 30 <= 2 ? -100_000 : -10_000, "식당"),
  ]).flat();
  const balances = { cash: 10_000_000, investments: 5_000_000, liabilities: 3_000_000 };
  const all = report(txns, balances);
  const get = (id: string) => all.insights.find((i) => i.id === id)!;

  // 한 달 소비 57만원 가운데 처음 3일에 30만원.
  assert.deepEqual([get("payday").title, get("payday").detail, get("payday").evidenceCount], ["월급 받고 3일 동안 한 달 소비의 53%를 써요", "고르게 쓴다면 10%쯤이에요 · 월급 3번 기준", 9]);
  assert.deepEqual(get("payday").chart!.values.slice(0, 4), [100_000, 100_000, 100_000, 10_000]);
  assert.deepEqual(get("payday").chart!.hot, [0, 1, 2]);
  // 소득 300만원, 소비 57만원.
  assert.deepEqual([get("saving").title, get("saving").detail], ["버는 돈의 81%를 남기고 있어요", "최근 3달 평균 소득 300만원 · 소비 570,000원"]);
  assert.deepEqual([get("runway").title, get("runway").detail], ["소득이 끊겨도 지금 현금으로 17개월을 버텨요", "현금 1,000만원 ÷ 한 달 소비 570,000원"]);
  // 순자산 1,200만원 + 243만원 × 36달.
  assert.deepEqual([get("projection").title, get("projection").detail], ["지금 속도면 3년 뒤 순자산은 약 9,948만원이에요", "지금 1,200만원 · 한 달에 243만원씩 남기는 속도 그대로"]);
  assert.ok(get("projection").how.includes("투자 수익, 이자, 물가, 소득 변화는 넣지 않은"));
  assert.deepEqual([get("habit").title, get("habit").detail, get("habit").evidenceCount], ["외식에 한 달 평균 30번 써요", "한 번에 평균 19,000원 · 한 달 570,000원 · 1년이면 684만원", 90]);
  // 의외인 것부터 늘어놓는다. (30일마다 오는 월급날이 몇몇 요일에 몰려 요일 발견도 함께 나온다.)
  assert.deepEqual(all.insights.map((i) => i.id), ["payday", "habit", "weekday", "runway", "projection", "saving"]);
  assert.deepEqual(all.insights.map((i) => i.score), [...all.insights.map((i) => i.score)].sort((a, b) => b - a));

  // 아직 분류되지 않았어도 적요가 급여면 월급으로 본다. 월급이 한 번뿐이면 잠긴다.
  const unsorted = txns.map((t) => (t.category_id === "income.salary" ? { ...t, category_id: "pending", category: "분류 대기", category_group: "분류 대기", category_kind: "pending" } : t));
  assert.equal(pick(unsorted, "payday")?.title, "월급 받고 3일 동안 한 달 소비의 53%를 써요");
  assert.equal(report(txns.filter((t) => t.occurred_at < day(40))).locked.find((l) => l.id === "payday")?.need, "월급이 두 번 이상 들어온 내역");
  // 현금이 여섯 달치가 안 되면 더 앞에 둔다. 현금이 없으면 말하지 않는다.
  assert.deepEqual([pick(txns, "runway", { cash: 2_000_000 })?.title, pick(txns, "runway", { cash: 2_000_000 })?.score], ["소득이 끊겨도 지금 현금으로 3개월을 버텨요", 85]);
  assert.equal(pick(txns, "runway", { cash: 30_000_000 })?.title, "소득이 끊겨도 지금 현금으로 4년 4개월을 버텨요");
  assert.equal(pick(txns, "runway", { cash: 0 }), undefined);
});

test("남기는 몫: 버는 것보다 많이 쓰거나 몫이 줄고 있으면 그것을 말한다", () => {
  const months = (spends: number[]) => spends.flatMap((spend, i) => [txn(i * 30, 1_000_000, "급여", "income.salary"), txn(i * 30 + 10, -spend, "카드값 아님", "shopping.online"), txn(i * 30 + 29, -1, "끝", "etc")]);
  const over = pick(months([1_200_000, 1_200_000, 1_200_000]), "saving")!;
  assert.deepEqual([over.title, over.score], ["버는 것보다 한 달에 200,001원 더 쓰고 있어요", 90]);
  // 앞의 두 달은 50%, 최근 30일은 20%.
  const falling = pick(months([499_999, 499_999, 799_999]), "saving")!;
  assert.deepEqual([falling.title, falling.score, falling.chart], ["남기는 몫이 줄고 있어요: 50%에서 20%로", 80, { labels: ["6.1~", "7.1~", "7.31~"], values: [50, 50, 20], hot: [2], format: "percent" }]);
  // 버는 것보다 많이 쓰면 3년 뒤 예상은 말하지 않는다.
  assert.equal(pick(months([1_200_000, 1_200_000, 1_200_000]), "projection"), undefined);
  // 소득이 보이지 않으면 잠긴다.
  assert.equal(report(months([500_000, 500_000, 500_000]).filter((t) => t.amount < 0)).locked.find((l) => l.id === "saving")?.need, "소득이 들어온 두 달 이상의 내역");
});

test("매달 나가는 결제: 석 달 넘게 같은 이름·비슷한 금액으로 한 달에 한 번꼴인 것만 모은다", () => {
  const txns = [
    ...[5, 35, 65, 95].map((n) => txn(n, -17_000, "넷플릭스", "subscription")),
    ...[[7, 69_000], [37, 69_500], [67, 68_800], [97, 69_000]].map(([n, amount]) => txn(n, -amount, "SKT  통신요금", "housing.telecom")),
    ...[0, 30, 61].map((n) => txn(n, -50_000, "헬스장", "health")),                        // 끊은 지 45일이 넘었다
    ...[2, 32, 62, 92].map((n) => txn(n, -800_000, "월세", "housing.rent")),               // 스스로 아는 고정비
    ...[[9, 30_000], [39, 80_000], [69, 50_000], [99, 20_000]].map(([n, amount]) => txn(n, -amount, "마트", "food.grocery")), // 금액이 들쭉날쭉
    ...Array.from({ length: 40 }, (_, i) => txn(i * 2 + 10, -4_500, "카페", "food.cafe")),  // 한 달에 여러 번
    ...[20, 50, 80, 110].map((n) => txn(n, -700_000, "모으기", "transfer.saving")),        // 이체는 소비가 아니다
  ];
  const found = pick(txns, "recurring")!;
  assert.deepEqual([found.title, found.detail], ["매달 같은 금액이 나가는 결제가 2건 있어요", "합쳐서 한 달 86,000원 · 1년이면 103만원"]);
  // 근거는 결제마다 가장 최근 것 한 건, 큰 것부터.
  assert.deepEqual(found.evidence.map((e) => [e.description, e.amount, e.occurred_at.slice(0, 10)]), [["SKT  통신요금", -69_000, day(97)], ["넷플릭스", -17_000, day(95)]]);
  assert.deepEqual(found.chart, { labels: ["SKT ", "넷플릭스"], values: [69_000, 17_000], hot: [0], format: "won" });
  assert.equal(report(txns.filter((t) => t.occurred_at < day(70))).locked.find((l) => l.id === "recurring")?.need, "석 달 이상의 내역");
});

test("늘고 있는 지출: 최근 30일을 그 전 구간들의 평균과 견줘 가장 많이 늘어난 분류를 말한다", () => {
  const window = (start: number, food: number, shopping: number) => [txn(start, -food, "식당"), txn(start + 15, -shopping, "쿠팡", "shopping.online"), txn(start + 29, -100_000, "어딘가", "pending")];
  const food = [...window(0, 300_000, 100_000), ...window(30, 300_000, 100_000), ...window(60, 450_000, 200_000)];
  const found = pick(food, "rising")!;
  assert.deepEqual([found.title, found.detail, found.evidenceCount], ["최근 30일 식비가 평소보다 50% 늘었어요", "450,000원 · 그 전 2달 평균 300,000원", 1]);
  assert.deepEqual(found.chart, { labels: ["6.1~", "7.1~", "7.31~"], values: [300_000, 300_000, 450_000], hot: [2], format: "won" });
  // 받침이 있는 이름에는 "이"를 붙인다. 분류되지 않은 거래는 늘어도 말하지 않는다.
  const shopping = [...window(0, 300_000, 100_000), ...window(30, 300_000, 100_000), ...window(60, 300_000, 400_000)];
  assert.equal(pick(shopping, "rising")?.title, "최근 30일 쇼핑이 평소보다 300% 늘었어요");
  // 조금 늘어난 것(25% 미만이거나 3만원 미만)은 말하지 않는다.
  assert.equal(pick([...window(0, 300_000, 100_000), ...window(30, 300_000, 100_000), ...window(60, 330_000, 120_000)], "rising"), undefined);
  assert.equal(report(food.filter((t) => t.occurred_at >= day(30))).locked.find((l) => l.id === "rising")?.need, "석 달 이상의 내역");
});

test("같은 내역이면 순서가 달라도 같은 결과가 나오고, 숫자가 바뀌면 다른 발견으로 본다", () => {
  const txns = Array.from({ length: 90 }, (_, n) => [
    ...(n % 30 === 0 ? [txn(n, 3_000_000, "급여", "income.salary")] : []),
    txn(n, n % 7 === 5 ? -60_000 : -9_000, n % 2 ? "식당" : "카페", n % 2 ? "food.dining" : "food.cafe"),
    ...(n % 30 === 9 ? [txn(n, -14_900, "유튜브프리미엄", "subscription")] : []),
  ]).flat();
  const a = report(txns, { cash: 5_000_000 }), b = report([...txns].reverse(), { cash: 5_000_000 });
  assert.deepEqual(a, b);
  assert.ok(a.insights.length >= 5);
  assert.equal(new Set(a.insights.map((i) => i.id)).size, a.insights.length);
  // 발견마다 제목·설명·계산 방법·이어 물을 말이 있다.
  for (const i of a.insights) assert.ok(i.title && i.detail && i.how && i.ask && i.evidence.length <= 12 && i.evidenceCount >= i.evidence.length, i.id);
  const before = a.insights.find((i) => i.id === "runway")!, after = report(txns, { cash: 9_000_000 }).insights.find((i) => i.id === "runway")!;
  assert.notEqual(insightKey(before), insightKey(after));
  assert.equal(insightKey(before), insightKey(b.insights.find((i) => i.id === "runway")!));
});
