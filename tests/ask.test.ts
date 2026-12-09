// 질문 카드의 순수한 규칙: 질문 검사, 답 다듬기, 에이전트에게 돌려줄 글, 카드 상태 바꾸기, 화면에서 고르고 적는 규칙.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  answerText, answerValue, AskError, asksIn, closeOpenAsks, markAnswered, normalizeAnswers, parseAsk, prepareAnswer, SKIP_LABEL,
  type AskPart, type AskQuestion,
} from "../src/core/ask.ts";
import { EMPTY_DRAFT, filled, pick, remaining, tidy, toAnswers, toggleSkip, write, type Draft } from "../web/src/ask-draft.ts";

/** 대출 여건을 물을 때 에이전트가 보낼 법한 질문 묶음. */
const LOAN_ASK = {
  note: "빌릴 수 있는 금액을 계산하려면 필요해요.",
  questions: [
    { header: "연소득", question: "세전 연소득이 얼마인가요?", input: { kind: "amount" } },
    { header: "고용 형태", question: "지금 어떻게 일하고 계세요?", options: [{ label: "정규직" }, { label: "계약직" }, { label: "프리랜서·자영업", description: "사업소득으로 신고" }, { label: "무직" }] },
    { header: "신용점수", question: "신용점수(KCB)는 몇 점인가요?", input: { kind: "number", unit: "점", placeholder: "예: 870" } },
    { header: "담보", question: "담보로 쓸 수 있는 것을 모두 골라 주세요.", options: [{ label: "청약통장" }, { label: "보험" }, { label: "집" }], multiSelect: true },
  ],
};
const questions = parseAsk(LOAN_ASK).questions;
const rejected = (fn: () => unknown): AskError => {
  try { fn(); } catch (e) { assert.ok(e instanceof AskError, String(e)); return e; }
  return assert.fail("거절해야 하는 입력이 통과했습니다.");
};
const card = (askId: string, status: AskPart["status"] = "open"): AskPart => ({ type: "ask", askId, questions, status });

test("질문 검사: 생략한 값을 채우고, 금액 입력의 기본 단위는 만원이다", () => {
  const parsed = parseAsk(LOAN_ASK);
  assert.equal(parsed.note, "빌릴 수 있는 금액을 계산하려면 필요해요.");
  assert.deepEqual(parsed.questions[0], { header: "연소득", question: "세전 연소득이 얼마인가요?", options: [], multiSelect: false, input: { kind: "amount", unit: "만원" } });
  // 입력을 따로 정하지 않으면 글로 직접 적을 수 있다.
  assert.deepEqual(parsed.questions[1].input, { kind: "text" });
  assert.deepEqual(parsed.questions[1].options[2], { label: "프리랜서·자영업", description: "사업소득으로 신고" });
  assert.deepEqual(parsed.questions[2].input, { kind: "number", unit: "점", placeholder: "예: 870" });
  assert.equal(parsed.questions[3].multiSelect, true);
  // 단위를 직접 정하면 그 단위를 쓴다. 글 입력에는 단위를 붙이지 않는다.
  assert.deepEqual(parseAsk({ questions: [{ header: "보증금", question: "보증금은요?", input: { kind: "amount", unit: "원" } }] }).questions[0].input, { kind: "amount", unit: "원" });
  assert.deepEqual(parseAsk({ questions: [{ header: "직업", question: "하는 일은요?", input: { kind: "text", unit: "점" } }] }).questions[0].input, { kind: "text" });
  // '잘 모르겠어요'는 화면이 붙이므로 선택지에 있으면 뺀다. 선택지가 하나뿐이면 여러 개 고르기는 뜻이 없다.
  const one = parseAsk({ questions: [{ header: "주거", question: "어디에 사세요?", options: [{ label: "자가" }, { label: SKIP_LABEL }], multiSelect: true, input: false }] }).questions[0];
  assert.deepEqual([one.options, one.multiSelect, one.input], [[{ label: "자가" }], false, false]);
  assert.equal(parseAsk({ questions: [{ header: "  나이 ", question: " 몇 살이세요?\n" }] }).questions[0].header, "나이");
});

test("질문 검사: 받을 수 없는 질문은 무엇을 고쳐야 하는지 한국어로 알려 준다", () => {
  const q = { header: "나이", question: "몇 살이세요?" };
  const cases: [unknown, RegExp][] = [
    [{}, /1개 이상/],
    [{ questions: [] }, /1개 이상/],
    [{ questions: [q, { ...q, header: "둘" }, { ...q, header: "셋" }, { ...q, header: "넷" }, { ...q, header: "다섯" }] }, /한 번에 4개까지.*5개를 받았습니다/],
    [{ questions: [{ ...q, header: "" }] }, /1번째 질문: header/],
    [{ questions: [{ ...q, header: "세전 기준 연간 총소득 금액" }] }, /header는 12자까지/],
    [{ questions: [q, q] }, /2번째 질문: header "나이"가 다른 질문과 겹칩니다/],
    [{ questions: [{ ...q, question: " " }] }, /question\(질문 글\)이 비어/],
    [{ questions: [{ ...q, options: [], input: false }] }, /선택지\(options\)나 직접 입력\(input\) 중 하나는/],
    [{ questions: [{ ...q, options: [{ label: "가" }, { label: "나" }, { label: "다" }, { label: "라" }, { label: "마" }, { label: "바" }] }] }, /선택지는 5개까지/],
    [{ questions: [{ ...q, options: [{ label: "가" }, { label: "가" }] }] }, /"가"가 두 번/],
    [{ questions: [{ ...q, options: [{ label: "" }] }] }, /label이 비어/],
    [{ questions: [{ ...q, options: [{ label: "아주 길고 장황해서 버튼에 넣기 어려운 선택지 글" }] }] }, /label은 24자까지/],
    [{ questions: [{ ...q, input: { kind: "date" } }] }, /input은 false이거나/],
    [{ questions: [{ ...q, input: { kind: "amount", unit: "천만원 단위로 적기" } }] }, /unit은 8자까지/],
  ];
  for (const [input, message] of cases) {
    const error = rejected(() => parseAsk(input));
    assert.match(error.message, message);
    assert.equal(error.status, 400);
  }
});

test("답 다듬기: 금액과 숫자는 쉼표를 떼고, 고른 것은 선택지 순서로 맞춘다", () => {
  const answers = normalizeAnswers(questions, [
    { index: 3, selected: ["집", "청약통장"] },
    { index: 0, selected: [], text: " 6,200 " },
    { index: 2, selected: [], skipped: true },
    { index: 1, selected: ["정규직"] },
  ]);
  assert.deepEqual(answers, [
    { index: 0, selected: [], text: "6200" },
    { index: 1, selected: ["정규직"] },
    { index: 2, selected: [], skipped: true },
    { index: 3, selected: ["청약통장", "집"] },
  ]);
  assert.deepEqual(normalizeAnswers(questions.slice(2, 3), [{ index: 0, selected: [], text: "0870.50" }]), [{ index: 0, selected: [], text: "870.5" }]);
  assert.deepEqual(normalizeAnswers(questions.slice(0, 1), [{ index: 0, selected: [], text: "0" }]), [{ index: 0, selected: [], text: "0" }]);
  // 글로 적은 답은 한 줄로 다듬는다.
  assert.deepEqual(normalizeAnswers(questions.slice(1, 2), [{ index: 0, selected: [], text: "  육아휴직 중\n내년 복직 " }]), [{ index: 0, selected: [], text: "육아휴직 중 내년 복직" }]);
});

test("답 다듬기: 질문과 맞지 않는 답은 거절한다", () => {
  const all = (over: Record<number, object>) => questions.map((_, index) => ({ index, selected: [], skipped: true, ...over[index] }));
  const cases: [unknown, RegExp][] = [
    [undefined, /answers에/],
    [[{ index: 0, selected: [], text: "6200" }], /"고용 형태" 질문의 답이 없습니다/],
    [[...all({}), { index: 7, selected: [] }], /없는 질문/],
    [[...all({}), { index: 0, selected: [], skipped: true }], /"연소득" 질문의 답이 두 번/],
    [all({ 1: { selected: ["공무원"], skipped: false } }), /"고용 형태" 질문에 없는 선택지입니다: 공무원/],
    [all({ 1: { selected: ["정규직", "무직"], skipped: false } }), /하나만 고를 수 있습니다/],
    [all({ 1: { selected: ["정규직"], text: "사실은 계약직", skipped: false } }), /둘 중 하나만/],
    [all({ 1: { selected: ["정규직"] } }), /'잘 모르겠어요'와 다른 답을 함께/],
    [all({ 1: { selected: [], skipped: false } }), /"고용 형태" 질문의 답이 비어/],
    [all({ 0: { text: "-500", skipped: false } }), /"연소득" 금액은 0 이상의 정수/],
    [all({ 0: { text: "6200.5", skipped: false } }), /0 이상의 정수/],
    [all({ 0: { text: "육천", skipped: false } }), /0 이상의 정수/],
    [all({ 2: { text: "팔백", skipped: false } }), /"신용점수" 답은 숫자로/],
    [all({ 1: { text: "가".repeat(301), skipped: false } }), /300자까지/],
  ];
  for (const [input, message] of cases) assert.match(rejected(() => normalizeAnswers(questions, input)).message, message);
  // 선택지만 있는 질문에는 직접 적은 답을 받지 않는다.
  const pickOnly = parseAsk({ questions: [{ header: "주거", question: "어디에 사세요?", options: [{ label: "자가" }, { label: "전세" }], input: false }] }).questions;
  assert.match(rejected(() => normalizeAnswers(pickOnly, [{ index: 0, selected: [], text: "기숙사" }])).message, /선택지에서만 고를 수 있습니다/);
});

test("에이전트에게 돌려줄 글: 질문마다 한 줄, 금액은 쉼표와 단위, 여러 개는 쉼표로 잇고, 모르면 그대로 적는다", () => {
  const text = answerText(questions, normalizeAnswers(questions, [
    { index: 0, selected: [], text: "6200" },
    { index: 1, selected: ["정규직"] },
    { index: 2, selected: [], skipped: true },
    { index: 3, selected: ["청약통장", "보험"], text: "자동차" },
  ]));
  assert.equal(text, "연소득: 6,200만원\n고용 형태: 정규직\n신용점수: 잘 모르겠어요\n담보: 청약통장, 보험, 자동차");
  const value = (q: AskQuestion, typed: string) => answerValue(q, normalizeAnswers([q], [{ index: 0, selected: [], text: typed }])[0]);
  assert.equal(value(questions[0], "125000"), "125,000만원");
  assert.equal(value(questions[2], "870"), "870점");
  // 직접 적은 글은 적은 그대로, 단위를 정한 금액은 그 단위로.
  assert.equal(value(questions[1], "육아휴직 중 (내년 복직)"), "육아휴직 중 (내년 복직)");
  const [deposit, age] = parseAsk({ questions: [{ header: "보증금", question: "보증금은요?", input: { kind: "amount", unit: "원" } }, { header: "나이", question: "몇 살이세요?", input: { kind: "number" } }] }).questions;
  assert.equal(value(deposit, "300,000,000"), "300,000,000원");
  assert.equal(value(age, "34"), "34");
});

test("카드 상태: 답하면 답함으로 바뀌고 답이 남는다. 두 번 답하거나 없는 카드에 답하면 거절한다", () => {
  const asks = [card("ask_old", "replaced"), card("ask_now")];
  const raw = questions.map((_, index) => ({ index, selected: [], skipped: true }));
  const ready = prepareAnswer(asks, "ask_now", raw);
  // 검사만으로는 상태가 바뀌지 않는다. 메시지를 보낸 뒤에 바꾼다.
  assert.deepEqual([ready.ask, asks[1].status], [asks[1], "open"]);
  assert.equal(ready.text, "연소득: 잘 모르겠어요\n고용 형태: 잘 모르겠어요\n신용점수: 잘 모르겠어요\n담보: 잘 모르겠어요");
  markAnswered(ready.ask, ready.answers);
  assert.deepEqual([asks[1].status, asks[1].answers], ["answered", ready.answers]);

  const twice = rejected(() => prepareAnswer(asks, "ask_now", raw));
  assert.deepEqual([twice.status, twice.message], [409, "이미 답한 질문입니다."]);
  const unknown = rejected(() => prepareAnswer(asks, "ask_none", raw));
  assert.deepEqual([unknown.status, unknown.message], [404, "질문을 찾을 수 없습니다."]);
  assert.deepEqual([rejected(() => prepareAnswer(asks, "ask_old", raw)).status, rejected(() => prepareAnswer(asks, "ask_old", raw)).message], [409, "질문이 바뀌었습니다. 새 질문에 답해 주세요."]);
  // 답이 맞지 않으면 카드는 열린 채로 남아 다시 보낼 수 있다.
  const fresh = [card("ask_fresh")];
  assert.equal(rejected(() => prepareAnswer(fresh, "ask_fresh", [])).status, 400);
  assert.equal(fresh[0].status, "open");
});

test("카드 상태: 글로 직접 답하면 닫히고, 다시 물으면 앞의 카드가 바뀜으로 닫힌다. 이미 닫힌 카드는 그대로다", () => {
  const typed = [card("ask_a", "answered"), card("ask_b")];
  assert.deepEqual(closeOpenAsks(typed, "dismissed").map((a) => a.askId), ["ask_b"]);
  assert.deepEqual(typed.map((a) => a.status), ["answered", "dismissed"]);
  assert.equal(rejected(() => prepareAnswer(typed, "ask_b", [])).message, "글로 직접 답하신 뒤라 이 질문은 닫혔습니다.");
  assert.deepEqual(closeOpenAsks(typed, "replaced"), []);

  const asked = [card("ask_c")];
  closeOpenAsks(asked, "replaced");
  asked.push(card("ask_d"));
  assert.deepEqual(asked.map((a) => [a.askId, a.status]), [["ask_c", "replaced"], ["ask_d", "open"]]);
  // 대화 조각 가운데 질문 카드만 고른다.
  assert.deepEqual(asksIn([{ type: "text" }, asked[1], { type: "tool" }]), [asked[1]]);
});

// ── 화면에서 고르고 적는 규칙 (web/src/ask-draft.ts) ──────────────────────
test("카드에서 고르기: 하나만 고르는 질문은 고르기와 직접 적기가 서로를 지우고, 여러 개 고르기는 켜고 끄며 적은 글이 보태진다", () => {
  const [income, work, score, collateral] = questions;
  // 하나만 고르기: 다른 것을 누르면 옮겨 가고, 같은 것을 다시 누르면 풀린다.
  let d = pick(work, EMPTY_DRAFT, "정규직");
  assert.deepEqual(d, { selected: ["정규직"], text: "", skipped: false });
  d = pick(work, d, "계약직");
  assert.deepEqual(d.selected, ["계약직"]);
  assert.deepEqual(pick(work, d, "계약직").selected, []);
  // 적기 시작하면 고른 것이 풀리고, 다시 고르면 적은 글이 지워진다.
  d = write(work, d, "육아휴직 중");
  assert.deepEqual(d, { selected: [], text: "육아휴직 중", skipped: false });
  assert.deepEqual(pick(work, d, "무직"), { selected: ["무직"], text: "", skipped: false });
  // 글을 다 지우면 답하지 않은 것으로 돌아간다.
  assert.equal(filled(work, write(work, d, "")), false);

  // 여러 개 고르기: 켜고 끈다. 직접 입력이 있는 질문이면 적은 글은 고른 것에 하나 더 보태진다.
  let m = pick(collateral, pick(collateral, EMPTY_DRAFT, "집"), "청약통장");
  assert.deepEqual(m.selected, ["집", "청약통장"]);
  assert.deepEqual(pick(collateral, m, "집").selected, ["청약통장"]);
  const withText = { ...collateral, input: { kind: "text" as const } };
  m = write(withText, m, "자동차");
  assert.deepEqual(m, { selected: ["집", "청약통장"], text: "자동차", skipped: false });

  // '잘 모르겠어요': 고르고 적은 것을 비우고, 고르거나 적으면 풀린다. 다시 누르면 처음으로 돌아간다.
  const skipped = toggleSkip(m);
  assert.deepEqual(skipped, { selected: [], text: "", skipped: true });
  assert.equal(filled(collateral, skipped), true);
  assert.deepEqual(toggleSkip(skipped), EMPTY_DRAFT);
  assert.equal(pick(collateral, skipped, "보험").skipped, false);
  assert.equal(pick(work, skipped, "무직").skipped, false);
  assert.equal(write(income, skipped, "6200").skipped, false);
  assert.equal(write(score, skipped, "").skipped, true);
});

test("카드에서 적기: 금액 칸은 숫자만 남기고, 숫자 칸은 쓰다 만 값을 답으로 치지 않는다", () => {
  const [income, work, score] = questions;
  assert.equal(tidy(income, "6,200만원"), "6200");
  assert.equal(tidy(income, "006200"), "6200");
  assert.equal(tidy(income, "0"), "0");
  assert.equal(tidy(income, "-5"), "5");
  assert.equal(tidy(income, "9".repeat(20)).length, 13);
  assert.equal(tidy(score, "약 870.5점"), "870.5");
  assert.equal(tidy(work, "가".repeat(400)).length, 300);
  assert.equal(filled(income, write(income, EMPTY_DRAFT, "0")), true);
  for (const half of ["-", "1.", ".5", "1-2"]) assert.equal(filled(score, write(score, EMPTY_DRAFT, half)), false, half);
  assert.equal(filled(score, write(score, EMPTY_DRAFT, "870")), true);
  assert.equal(filled(work, write(work, EMPTY_DRAFT, "   ")), false);
});

test("카드에서 보내기: 모든 질문에 답했을 때만 보낼 수 있고, 보내는 답은 서버의 검사를 그대로 통과한다", () => {
  const [income, work, score, collateral] = questions;
  const drafts: Draft[] = questions.map(() => EMPTY_DRAFT);
  assert.equal(remaining(questions, drafts), 4);
  drafts[0] = write(income, drafts[0], "6,200");
  drafts[1] = pick(work, drafts[1], "프리랜서·자영업");
  assert.equal(remaining(questions, drafts), 2);
  drafts[2] = toggleSkip(drafts[2]);
  drafts[3] = pick(collateral, pick(collateral, drafts[3], "집"), "청약통장");
  assert.equal(remaining(questions, drafts), 0);
  const sent = toAnswers(questions, drafts);
  assert.deepEqual(sent, [
    { index: 0, selected: [], text: "6200" }, { index: 1, selected: ["프리랜서·자영업"] }, { index: 2, selected: [], skipped: true }, { index: 3, selected: ["집", "청약통장"] },
  ]);
  assert.equal(answerText(questions, normalizeAnswers(questions, sent)), "연소득: 6,200만원\n고용 형태: 프리랜서·자영업\n신용점수: 잘 모르겠어요\n담보: 청약통장, 집");
  // 직접 적은 답, 숫자 답도 마찬가지다.
  drafts[1] = write(work, drafts[1], " 육아휴직 중 ");
  drafts[2] = write(score, drafts[2], "870");
  assert.equal(answerText(questions, normalizeAnswers(questions, toAnswers(questions, drafts))), "연소득: 6,200만원\n고용 형태: 육아휴직 중\n신용점수: 870점\n담보: 청약통장, 집");
});
