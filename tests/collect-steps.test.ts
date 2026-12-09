// 기관별 수집 단계: 한 기관의 실패가 다른 기관의 수집을 막지 않는다.
import assert from "node:assert/strict";
import test from "node:test";
import { runSteps, type Step } from "../src/collect/steps.ts";

const ok = (name: string, inserted: number, saved = true): Step => ({
  name, run: async () => ({ summary: `${name} · 신규 ${inserted}건`, inserted, saved }),
});
const fail = (name: string, message: string): Step => ({ name, run: async () => { throw new Error(message); } });
const describe = (error: unknown) => (error as Error).message.replace(/\d{7,}/g, "****");

test("앞 기관이 실패해도 뒤 기관은 수집하고, 실패한 기관과 이유를 따로 남긴다", async () => {
  const called: string[] = [];
  const outcome = await runSteps([
    { name: "기업은행", run: async () => { called.push("기업은행"); throw new Error("조회 결과가 요청 기간과 다릅니다."); } },
    { name: "현대카드", run: async () => { called.push("현대카드"); return { summary: "현대카드 · 카드 2 · 신규 3건 · 중복 0건", inserted: 3, saved: true }; } },
  ], describe);
  assert.deepEqual(called, ["기업은행", "현대카드"]);
  assert.equal(outcome.summary, "기업은행 수집 실패 · 현대카드 · 카드 2 · 신규 3건 · 중복 0건");
  assert.equal(outcome.inserted, 3);
  assert.equal(outcome.savedAny, true);
  assert.deepEqual(outcome.succeeded, ["현대카드"]);
  assert.deepEqual(outcome.failed, [{ name: "기업은행", error: "조회 결과가 요청 기간과 다릅니다." }]);
});

test("뒤 기관이 실패해도 앞 기관의 결과는 남는다", async () => {
  const outcome = await runSteps([ok("기업은행", 2), fail("현대카드", "로그인이 거부되었습니다.")], describe);
  assert.equal(outcome.summary, "기업은행 · 신규 2건 · 현대카드 수집 실패");
  assert.equal(outcome.inserted, 2);
  assert.deepEqual(outcome.succeeded, ["기업은행"]);
  assert.equal(outcome.failed[0].name, "현대카드");
});

test("모두 성공하면 새 거래 수를 더하고 실패 목록은 비어 있다", async () => {
  const outcome = await runSteps([ok("기업은행", 4), ok("현대카드", 1)], describe);
  assert.equal(outcome.inserted, 5);
  assert.deepEqual(outcome.failed, []);
  assert.equal(outcome.summary, "기업은행 · 신규 4건 · 현대카드 · 신규 1건");
});

test("모두 실패하면 적재한 것이 없다고 알리고, 기관마다 한 번씩만 시도한다", async () => {
  let tries = 0;
  const outcome = await runSteps([
    { name: "기업은행", run: async () => { tries += 1; throw new Error("a"); } },
    { name: "현대카드", run: async () => { tries += 1; throw new Error("b"); } },
  ], describe);
  assert.equal(tries, 2);
  assert.equal(outcome.savedAny, false);
  assert.deepEqual(outcome.succeeded, []);
  assert.equal(outcome.failed.length, 2);
});

test("점검만 한 실행은 적재한 것으로 세지 않는다", async () => {
  const outcome = await runSteps([ok("기업은행", 0, false), ok("현대카드", 0, false)], describe);
  assert.equal(outcome.savedAny, false);
});

test("오류 글은 넘겨받은 함수로 다듬어 남긴다(긴 숫자를 가린다)", async () => {
  const outcome = await runSteps([fail("기업은행", "계좌 12345678901 조회 실패")], describe);
  assert.equal(outcome.failed[0].error, "계좌 **** 조회 실패");
});
