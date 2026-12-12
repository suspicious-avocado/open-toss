// AI 발견: 문장은 AI가 쓰고 숫자는 SQL로 채운다는 규칙(core/findings.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { FindingError, parseFindings, renderFinding, type Finding } from "../src/core/findings.ts";
import { insightTopic } from "../src/core/insights.ts";

const one = (f: Record<string, unknown>) => ({ findings: [{ how: "최근 30일의 결제를 셌어요.", ...f }] });
const rejects = (raw: unknown, pattern: RegExp) => assert.throws(() => parseFindings(raw), (e: Error) => e instanceof FindingError && pattern.test(e.message));
const visits = { key: "n", sql: "SELECT 14", format: "number" };

test("발견 정의: 문장에 금액·횟수·비율을 직접 적지 못하고, 값은 SQL과 {이름} 자리로만 넣는다", () => {
  const [f] = parseFindings(one({ title: " 편의점에 최근 30일 동안  {n}번 갔어요 ", detail: "한 번에 평균 {avg}", values: [visits, { key: "avg", sql: " SELECT 4844 ", format: "won" }], evidence: " SELECT 1 ", chart: { sql: "SELECT 1, 2" }, 모르는칸: 1 }));
  assert.deepEqual(f, {
    title: "편의점에 최근 30일 동안 {n}번 갔어요", detail: "한 번에 평균 {avg}", how: "최근 30일의 결제를 셌어요.",
    values: [{ key: "n", sql: "SELECT 14", format: "number" }, { key: "avg", sql: "SELECT 4844", format: "won" }],
    evidence: "SELECT 1", chart: { sql: "SELECT 1, 2", format: "won" },
  });
  // 기간과 때를 가리키는 말의 숫자는 그대로 써도 된다.
  for (const title of ["지난 7일 동안 카페에 {n}번 갔어요", "금요일 18시 이후에 가장 많이 써요", "1년이면 {total}이에요", "최근 3개월 사이 2번째로 큰 지출이에요"]) {
    assert.equal(parseFindings(one({ title, values: [visits, { key: "total", sql: "SELECT 1", format: "won" }] }))[0].title, title);
  }
  // 그 밖의 숫자는 적을 수 없다: AI가 계산을 틀리거나 지어내도 화면에 나가지 않게.
  rejects(one({ title: "편의점에 14번 갔어요" }), /숫자 "14"를 직접 적었습니다.*\{이름\} 자리로/);
  rejects(one({ title: "식비가 평소보다 76% 늘었어요" }), /숫자 "76"를 직접/);
  rejects(one({ title: "카페에 {n}번, 86,000원 썼어요", values: [visits] }), /숫자 "86,000"를 직접/);
  rejects(one({ title: "카페에 {n}번 갔어요", detail: "한 번에 5,200원", values: [visits] }), /detail에 숫자 "5,200"/);
  rejects(one({ title: "금요일에 다른 요일의 2.8배를 써요" }), /숫자 "2.8"를 직접/);
  // 문장의 자리에는 값이 있어야 한다.
  rejects(one({ title: "카페에 {count}번 갔어요", values: [visits] }), /\{count\}에 해당하는 값이 values에 없습니다\. 있는 이름: n/);
  rejects(one({ title: "카페에 {n}번 갔어요" }), /있는 이름: \(없음\)/);
  rejects({ findings: [] }, /1개 이상/);
  rejects({ findings: Array.from({ length: 8 }, (_, i) => ({ title: `발견 {n} ${"가".repeat(i + 1)}`, how: "셌어요", values: [visits] })) }, /발견은 7개까지/);
  rejects({ findings: [{ title: "카페에 자주 가요", how: "셌어요" }, { title: "카페에 자주 가요", how: "셌어요" }] }, /앞의 발견과 같습니다/);
  rejects(one({ title: "가".repeat(61) }), /title이 너무 깁니다/);
  rejects({ findings: [{ title: "카페에 자주 가요" }] }, /how\(어떻게 계산했는지\)가 없습니다/);
  rejects(one({ title: "카페에 {N}번", values: [{ key: "N", sql: "SELECT 1" }] }), /영어 소문자로 시작/);
  rejects(one({ title: "카페에 {n}번", values: [visits, visits] }), /"n"가 두 번/);
  rejects(one({ title: "카페에 {n}번", values: [{ key: "n", sql: "SELECT 1", format: "원" }] }), /format은/);
  rejects(one({ title: "카페에 자주 가요", chart: {} }), /chart에 sql이 없습니다/);
});

const finding: Finding = {
  title: "편의점에 최근 30일 동안 {n}번 갔어요", detail: "모두 {total} · 평소의 {ratio} · 소비의 {share}", how: "최근 30일의 편의점 결제를 셌어요.",
  values: [{ key: "n", sql: "count", format: "number" }, { key: "total", sql: "total", format: "won" }, { key: "ratio", sql: "ratio", format: "times" }, { key: "share", sql: "share", format: "percent" }],
  evidence: "evidence", chart: { sql: "chart", format: "number" },
};
const rows: Record<string, Record<string, unknown>[]> = {
  count: [{ n: 14 }], total: [{ s: 1_234_567 }], ratio: [{ r: 2.83 }], share: [{ p: "37.4" }],
  evidence: Array.from({ length: 14 }, (_, i) => ({ id: `t${i}`, occurred_at: `2026-12-${String(i + 1).padStart(2, "0")} 08:10`, description: "GS25", amount: -4_500, category: "편의점" })),
  chart: [{ 요일: "월", n: 1 }, { 요일: "화", n: 5 }, { 요일: "수", n: 2 }],
};
const query = (sql: string, limit: number) => { if (!rows[sql]) throw new Error("no such table"); return rows[sql].slice(0, limit); };

test("발견 보여 주기: 값을 SQL로 계산해 문장에 채우고, 근거 거래와 그림을 함께 싣는다", () => {
  const shown = renderFinding(finding, 0, query);
  assert.deepEqual([shown.id, shown.title, shown.detail, shown.score], ["ai-1", "편의점에 최근 30일 동안 14번 갔어요", "모두 123만원 · 평소의 2.8배 · 소비의 37%", 100]);
  assert.deepEqual([shown.evidenceCount, shown.evidence.length, shown.evidence[0]], [14, 12, { id: "t0", occurred_at: "2026-12-01 08:10", description: "GS25", amount: -4_500, category: "편의점" }]);
  assert.deepEqual(shown.chart, { labels: ["월", "화", "수"], values: [1, 5, 2], hot: [1], format: "number" });
  assert.equal(shown.ask, '"편의점에 최근 30일 동안 14번 갔어요"에 대해 더 자세히 분석해 줘.');
  // 내역이 바뀌면 같은 문장의 숫자만 달라진다. 그런 발견은 새 발견으로 알리지 않는다.
  rows.count = [{ n: 15 }];
  const later = renderFinding(finding, 2, query);
  assert.deepEqual([later.id, later.title, later.score], ["ai-3", "편의점에 최근 30일 동안 15번 갔어요", 98]);
  assert.equal(insightTopic(later), insightTopic(shown));
  rows.count = [{ n: 14 }];

  // 값을 계산하지 못하면 문장을 내보내지 않는다 (0이나 빈칸으로 채우지 않는다).
  const fails = (f: Finding, pattern: RegExp, strict = false) => assert.throws(() => renderFinding(f, 0, query, strict), (e: Error) => e instanceof FindingError && pattern.test(e.message));
  fails({ ...finding, values: [{ key: "n", sql: "nope", format: "number" }, ...finding.values.slice(1)] }, /"n" SQL이 실패했습니다: no such table/);
  rows.empty = []; rows.text = [{ v: "많이" }];
  fails({ ...finding, values: [{ key: "n", sql: "empty", format: "number" }, ...finding.values.slice(1)] }, /숫자를 돌려주지 않았습니다/);
  fails({ ...finding, values: [{ key: "n", sql: "text", format: "number" }, ...finding.values.slice(1)] }, /숫자를 돌려주지 않았습니다/);
  // 근거와 그림은 저장할 때는 엄격하게 보고, 보여 줄 때는 읽지 못해도 발견은 남긴다.
  rows.wrong = [{ merchant: "GS25" }];
  fails({ ...finding, evidence: "wrong" }, /evidence SQL이 실패했습니다: 근거는 v_txn에서/, true);
  fails({ ...finding, chart: { sql: "nope", format: "won" } }, /chart SQL이 실패했습니다/, true);
  const loose = renderFinding({ ...finding, evidence: "nope", chart: { sql: "nope", format: "won" } }, 0, query);
  assert.deepEqual([loose.title, loose.evidence, loose.evidenceCount, loose.chart], ["편의점에 최근 30일 동안 14번 갔어요", [], 0, undefined]);
});
