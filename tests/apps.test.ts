// 미니앱: 계산식(core/expr.ts)과 정의 규칙(core/apps.ts), 기본 미니앱 목록(core/app-catalog.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, ExprError, EXPR_FUNCTIONS } from "../src/core/expr.ts";
import { AppError, cleanInput, defaultOf, envOf, evaluateBlock, parseApp, sqlOf, type AppInput } from "../src/core/apps.ts";
import { APP_CATALOG } from "../src/core/app-catalog.ts";
import { loanPayment } from "../src/core/simulate.ts";

const calc = (source: string, env: Record<string, number | null> = {}) => compile(source).evaluate(env);
const refused = (source: string, pattern: RegExp) => assert.throws(() => compile(source), (e: Error) => e instanceof ExprError && pattern.test(e.message), source);

test("계산식: 사칙연산의 차례, 괄호, 비교, 조건을 계산한다", () => {
  assert.equal(calc("1 + 2 * 3"), 7);
  assert.equal(calc("(1 + 2) * 3"), 9);
  assert.equal(calc("10 - 4 - 3"), 3);          // 왼쪽부터
  assert.equal(calc("-2 * -3 + 10 % 4"), 8);
  assert.equal(calc("budget - spent", { budget: 500_000, spent: 120_000 }), 380_000);
  assert.deepEqual([calc("3 > 2"), calc("3 <= 2"), calc("2 == 2 && 1 != 1"), calc("0 || 5"), calc("!0")], [1, 0, 0, 1, 1]);
  assert.equal(calc("a > b ? a : b", { a: 3, b: 9 }), 9);
  assert.equal(calc("a > 1 ? 10 : a > 0 ? 5 : 0", { a: 1 }), 5);
  assert.deepEqual(compile("max(0, budget - spent) / max(1, days_left)").names.sort(), ["budget", "days_left", "spent"]);
});

test("계산식: 정해 둔 함수만 부를 수 있고, 금융 계산은 시뮬레이션과 같은 함수를 쓴다", () => {
  assert.deepEqual([calc("min(3, 1, 2)"), calc("max(3, 1, 2)"), calc("abs(-4)"), calc("floor(2.7)"), calc("ceil(2.1)"), calc("clamp(15, 0, 10)")], [1, 3, 4, 2, 3, 10]);
  assert.deepEqual([calc("round(2456200, 10000)"), calc("round(2.5)")], [2_460_000, 3]);
  assert.equal(calc("if(a <= b, 1200, 100 / (a - b))", { a: 5, b: 5 }), 1200);
  assert.equal(calc("pmt(300000000, 4.5 / 100, 30)"), loanPayment(300_000_000, 0.045, 30));
  assert.equal(calc("fv(0, 100000, 0, 12)"), 1_200_000);
  assert.equal(calc("need(12000000, 0, 0, 12)"), 1_000_000);
  // 함수마다 무엇을 하는지 적혀 있다 (에이전트에게 보여 줄 설명).
  assert.ok(Object.entries(EXPR_FUNCTIONS).every(([name, f]) => f.doc.startsWith(`${name}(`)));
});

test("계산식: 모르는 값이 섞이거나 숫자가 되지 않으면 0이 아니라 '모름'이다", () => {
  assert.equal(calc("budget - spent", { budget: 500_000 }), null);
  assert.equal(calc("budget - spent", { budget: 500_000, spent: null }), null);
  assert.equal(calc("1 / 0"), null);
  assert.equal(calc("max(1, missing)"), null);
  // 조건은 고른 쪽만 계산하므로, 고르지 않은 쪽을 몰라도 답이 나온다.
  assert.equal(calc("if(1, 7, missing)"), 7);
  assert.equal(calc("0 ? missing : 3"), 3);
  assert.equal(calc("0 && missing"), 0);
});

test("계산식: 계산 말고는 아무것도 읽지 않는다", () => {
  refused("", /비어 있습니다/);
  refused("1 +", /중간에 끝났습니다/);
  refused("(1 + 2", /"\)"가 있어야 할 자리/);
  refused("1 2", /뒤를 읽을 수 없습니다/);
  refused("budget; drop", /읽을 수 없습니다/);
  refused("'a' + 1", /읽을 수 없습니다/);
  refused("a.b", /읽을 수 없습니다/);
  refused("a[0]", /읽을 수 없습니다/);
  refused("a = 1", /읽을 수 없습니다/);
  refused("alert(1)", /"alert"라는 함수는 없습니다/);
  refused("constructor(1)", /함수는 없습니다/);
  refused("pmt(1, 2)", /pmt\(\)에는 값을 3개/);
  refused("min()", /1~8개/);
  refused("1 + ".repeat(200) + "1", /너무 깁니다/);
  refused("(".repeat(60) + "1" + ")".repeat(60), /너무 깊습니다/);
  // 이름은 건넨 값에서만 찾는다. 물려받은 것(toString 등)은 값이 아니다.
  assert.equal(calc("toString + 1"), null);
});

const base = { title: "이번 달 예산", inputs: [{ key: "budget", label: "한 달 예산", kind: "amount", value: "round(avg_spend, 10000)" }], values: [{ key: "avg_spend", sql: "SELECT 1" }, { key: "spent", sql: "SELECT 2" }],
  blocks: [{ type: "meter", title: "쓴 돈", value: "spent", goal: "budget", format: "won" }, { type: "result", title: "남은 예산", expr: "budget - spent" }, { type: "bar", title: "분류별", sql: " SELECT 3 " }] };
const rejects = (raw: unknown, pattern: RegExp) => assert.throws(() => parseApp(raw), (e: Error) => e instanceof AppError && pattern.test(e.message));

test("미니앱 정의: 다듬어 받고, 틀린 곳은 무엇을 고칠지 적어 거절한다", () => {
  const spec = parseApp({ ...base, about: "  예산을   정해요 ", icon: "wallet", tone: "blue", 모르는칸: 1 });
  assert.deepEqual(spec, {
    title: "이번 달 예산", about: "예산을 정해요", icon: "wallet", tone: "blue",
    inputs: [{ key: "budget", label: "한 달 예산", kind: "amount", value: "round(avg_spend, 10000)" }],
    values: [{ key: "avg_spend", sql: "SELECT 1" }, { key: "spent", sql: "SELECT 2" }],
    blocks: [{ type: "meter", title: "쓴 돈", value: "spent", goal: "budget", format: "won" }, { type: "result", title: "남은 예산", expr: "budget - spent" }, { type: "bar", title: "분류별", sql: "SELECT 3" }],
  });
  assert.deepEqual(sqlOf(spec), ["SELECT 1", "SELECT 2", "SELECT 3"]);
  // 대시보드 때의 모양(widgets만 있는 것)도 그대로 받는다.
  assert.deepEqual(parseApp({ title: "소비", widgets: [{ type: "stat", title: "총 소비", sql: "SELECT 1", format: "won", note: "이번 달" }] }),
    { title: "소비", inputs: [], values: [], blocks: [{ type: "stat", title: "총 소비", sql: "SELECT 1", format: "won", note: "이번 달" }] });

  rejects({ ...base, title: " " }, /title이 없습니다/);
  rejects({ ...base, blocks: [] }, /조각을 1개 이상/);
  rejects({ ...base, icon: "rocket" }, /icon은/);
  rejects({ ...base, blocks: [{ type: "result", title: "남은 예산", expr: "budget - spend" }] }, /모르는 이름이 있습니다: spend\. 쓸 수 있는 이름: avg_spend, spent, budget/);
  rejects({ ...base, blocks: [{ type: "result", title: "남은 예산", expr: "budget -" }] }, /blocks의 1번째\(result\)의 expr: 계산식이 중간에 끝났습니다/);
  rejects({ ...base, blocks: [{ type: "meter", title: "쓴 돈", value: "spent" }] }, /goal에 계산식이 없습니다/);
  rejects({ ...base, blocks: [{ type: "bar", title: "분류별" }] }, /sql이 없습니다/);
  rejects({ ...base, blocks: [{ type: "pie", title: "분류별", sql: "SELECT 1" }] }, /type은/);
  rejects({ ...base, blocks: [{ type: "stat", title: "기간", sql: "SELECT 1", format: "months" }] }, /months는 result와 meter에서만/);
  // 이름은 식에서 쓰므로 영어 소문자로 받고, 입력과 원장 값이 서로 겹치면 안 된다.
  rejects({ ...base, inputs: [{ key: "예산", label: "예산", value: 0 }] }, /영어 소문자로 시작/);
  rejects({ ...base, inputs: [{ key: "spent", label: "쓴 돈", value: 0 }] }, /key "spent"가 두 번/);
  // 입력의 기본값은 원장 값으로만 쓸 수 있다 (다른 입력이나 없는 이름은 안 된다).
  rejects({ ...base, inputs: [...base.inputs, { key: "extra", label: "추가", value: "budget * 2" }] }, /모르는 이름이 있습니다: budget/);
  rejects({ ...base, inputs: [{ key: "budget", label: "예산" }] }, /value\(기본값\)가 없습니다/);
  rejects({ ...base, inputs: [{ key: "budget", label: "예산", value: 0, slider: true }] }, /min과 max가 있어야/);
  rejects({ ...base, inputs: [{ key: "budget", label: "예산", value: 0, min: 10, max: 5 }] }, /min은 max보다 작아야/);
  rejects({ ...base, inputs: [{ key: "budget", label: "예산", kind: "amount", unit: "달러", value: 0 }] }, /"만원" 또는 "원"/);
  rejects({ ...base, inputs: Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, label: "값", value: 0 })) }, /inputs는 8개까지/);
});

test("입력값: 범위 안으로 다듬고, 기본값은 원장 값으로 계산하며, 계산 조각은 지금 값으로 계산한다", () => {
  const months: AppInput = { key: "months", label: "기간", kind: "number", value: 36, min: 6, max: 120 };
  assert.deepEqual([cleanInput(months, 48), cleanInput(months, 3), cleanInput(months, 999), cleanInput(months, "1,2")], [48, 6, 120, 12]);
  assert.throws(() => cleanInput(months, "많이"), /"기간"에는 숫자를/);
  assert.throws(() => cleanInput(months, null), AppError);
  const spec = parseApp(base);
  const values = { avg_spend: 2_456_200, spent: 369_800 };
  // 사용자가 정하기 전: 최근 평균 소비를 만원 단위로 맞춘 값이 예산이다.
  assert.equal(defaultOf(spec.inputs[0], values), 2_460_000);
  assert.deepEqual(envOf(spec, values, {}), { avg_spend: 2_456_200, spent: 369_800, budget: 2_460_000 });
  assert.deepEqual(spec.blocks.slice(0, 2).map((b) => evaluateBlock(b as never, envOf(spec, values, {}))), [{ value: 369_800, goal: 2_460_000 }, { value: 2_090_200 }]);
  // 사용자가 정한 뒤: 그 값으로 계산한다.
  assert.deepEqual(evaluateBlock(spec.blocks[1] as never, envOf(spec, values, { budget: 1_000_000 })), { value: 630_200 });
  // 지난 달 내역이 없어 평균을 모르면 기본값도, 그 값을 쓰는 계산도 '모름'이다.
  assert.equal(defaultOf(spec.inputs[0], { avg_spend: null }), null);
  assert.deepEqual(evaluateBlock(spec.blocks[1] as never, envOf(spec, { avg_spend: null, spent: 0 }, {})), { value: null });
});

test("기본 미니앱: 모두 정의 검사를 통과하고, 이름이 겹치지 않으며, 설명과 아이콘이 있다", () => {
  assert.deepEqual(APP_CATALOG.map((t) => t.template), ["budget", "quit", "goal", "loan", "recurring", "small"]);
  for (const t of APP_CATALOG) {
    const { template: _template, ...spec } = t;
    assert.deepEqual(parseApp(spec), spec, t.template);          // 다듬을 것이 없는 꼴로 적혀 있다
    assert.ok(t.about && t.icon && t.tone && t.inputs.length >= 1, t.template);
    assert.ok(t.blocks.some((b) => b.type === "result" || b.type === "meter"), t.template);
    // 날짜는 서버의 시간대가 아니라 한국 날짜로 센다.
    for (const sql of sqlOf(t)) assert.ok(!/'now'(?!, '\+9 hours')/.test(sql), `${t.template}: ${sql}`);
  }
});
