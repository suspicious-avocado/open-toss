import { test } from "node:test";
import assert from "node:assert/strict";
import { parseUiXml } from "../src/device/ui-tree.ts";
import { checkTap, checkType, isExecuteLabel } from "../src/device/guard.ts";
import { MockDevice } from "../src/device/mock.ts";
import { center, type Screen } from "../src/device/types.ts";

test("UI 트리: 탭 가능한 묶음은 하위 글자를 합쳐 한 요소로 낸다", () => {
  const xml = `<?xml version='1.0'?><hierarchy rotation="0">
  <node class="android.widget.FrameLayout" text="" content-desc="" clickable="false" bounds="[0,0][1080,2340]">
    <node class="android.widget.TextView" text="내 계좌" content-desc="" clickable="false" bounds="[40,100][400,160]" />
    <node class="android.view.ViewGroup" text="" content-desc="" clickable="true" bounds="[40,200][1040,360]">
      <node class="android.widget.TextView" text="토스뱅크 통장" content-desc="" clickable="false" bounds="[60,210][500,260]" />
      <node class="android.widget.TextView" text="1,234,567원" content-desc="" clickable="false" bounds="[60,270][500,320]" />
      <node class="android.widget.Button" text="송금" content-desc="" clickable="true" bounds="[800,230][1000,330]" />
    </node>
    <node class="android.widget.EditText" text="" content-desc="금액 &amp; 메모" clickable="true" bounds="[40,400][1040,500]" />
    <node class="android.widget.TextView" text="숨김" content-desc="" clickable="false" bounds="[0,0][0,0]" />
  </node></hierarchy>`;
  const nodes = parseUiXml(xml);
  assert.deepEqual(nodes.map((n) => n.label), ["내 계좌", "토스뱅크 통장 · 1,234,567원 · 송금", "송금", "금액 & 메모"]);
  assert.equal(nodes[1].clickable, true);
  assert.equal(nodes[3].editable, true);
  assert.deepEqual(center(nodes[2]), [900, 280]);
});

test("실행 버튼 판별: 조회성 라벨은 실행이 아니다", () => {
  for (const l of ["보내기", "구매하기", "동의하고 가입", "매수"]) assert.equal(isExecuteLabel(l), true, l);
  for (const l of ["송금 내역 보기", "주문내역", "다음", "확인", "토스뱅크 통장", "대출 한도 조회"]) assert.equal(isExecuteLabel(l), false, l);
});

const screen = (labels: string[], app = "viva.republica.toss"): Screen => ({
  app, width: 1080, height: 2340,
  nodes: labels.map((label, i) => ({ id: i + 1, label, cls: "Button", clickable: true, editable: false, bounds: [0, i * 100, 1080, i * 100 + 90] })),
});

test("안전장치: 승인 없이는 실행 버튼을 못 누르고, 승인이 있으면 누른다", () => {
  const s = screen(["잔액 100원", "보내기"]);
  assert.equal(checkTap(s, 500, 40, false).allow, true);
  const blocked = checkTap(s, 500, 140, false);
  assert.equal(blocked.allow, false);
  assert.equal(!blocked.allow && blocked.reason, "approval");
  assert.equal(checkTap(s, 500, 140, true).allow, true);
});

test("안전장치: 인증 화면에서는 승인이 있어도 누르거나 입력하지 않는다", () => {
  const s = screen(["비밀번호를 입력해 주세요", "1", "2"]);
  const v = checkTap(s, 500, 140, true);
  assert.equal(!v.allow && v.reason, "auth");
  assert.equal(checkType(s).allow, false);
});

test("안전장치: 토스 밖과 읽을 수 없는 위치", () => {
  const other = checkTap(screen(["설정"], "com.android.settings"), 10, 10, true);
  assert.equal(!other.allow && other.reason, "not_toss");
  const blind = checkTap({ ...screen([]) }, 10, 10, false);
  assert.equal(!blind.allow && blind.reason, "blind");
  assert.equal(checkTap(screen([]), 10, 10, false, true).allow, true);
});

test("모의 폰: 송금은 확인 → 인증을 거쳐야 잔액이 바뀐다", async () => {
  const d = new MockDevice();
  await d.openToss();
  const find = async (text: string) => {
    const s = await d.observe();
    const n = s.nodes.find((x) => x.label.includes(text));
    assert.ok(n, `"${text}" 요소 없음: ${s.nodes.map((x) => x.label).join(" / ")}`);
    return n;
  };
  const tap = async (text: string) => d.tap(...center(await find(text)));
  const before = Number((await find("토스뱅크 통장")).label.match(/([\d,]+)원/)![1].replaceAll(",", ""));

  await tap("토스뱅크 통장");
  await tap("보내기");
  await tap("받는 분");
  await d.type("박지민");
  await tap("보낼 금액");
  await d.type("50000");
  await tap("다음");
  assert.ok((await find("보낼까요")).label.includes("박지민님에게 50,000원"));
  await tap("보내기");
  await find("비밀번호를 입력");
  assert.equal(d.waitingForAuth, true);
  assert.equal(d.completeAuth(), true);
  await find("송금 완료");
  await tap("확인");
  const after = Number((await find("토스뱅크 통장")).label.match(/([\d,]+)원/)![1].replaceAll(",", ""));
  assert.equal(after, before - 50_000);
});
