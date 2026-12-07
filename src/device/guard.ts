// 폰 조작 안전장치. 순수 함수이며 기기 종류와 무관하다.
// 1) 토스 앱 밖에서는 조작하지 않는다.
// 2) 비밀번호·인증 화면에서는 에이전트가 아무것도 누르거나 입력하지 않는다 (본인이 폰에서 직접).
// 3) 돈이 움직이거나 계약이 생기는 버튼은 사용자가 앱에서 승인한 뒤에만 누른다.
import { TOSS_PACKAGE, type Screen, type UiNode } from "./types.ts";

export type Verdict = { allow: true; target?: UiNode } | { allow: false; reason: "not_toss" | "auth" | "approval" | "blind"; message: string };

const AUTH_PROMPT = /(비밀번호|암호|PIN|인증번호|보안\s*키패드)[^\n]{0,14}(입력|눌러|확인)|지문|생체\s*인증|얼굴\s*인증|Face\s*ID/i;
const EXECUTE = /(보내기|보낼게요|보내요|송금|이체|구매|매수|매도|판매|주문|결제|신청|가입|해지|출금|충전|납부|개설|동의|투자하기|모으기\s*시작|대출\s*받기|사기|팔기)/;
const READ_ONLY = /(내역|조회|보기|목록|정보|관리|안내|한도|설정|검색|전체|더보기|상세|취소|닫기|이전|뒤로)/;

export function isAuthScreen(s: Screen): boolean {
  return s.nodes.some((n) => AUTH_PROMPT.test(n.label));
}

export function isExecuteLabel(label: string): boolean {
  return EXECUTE.test(label) && !READ_ONLY.test(label);
}

/** 좌표가 가리키는 요소: 그 점을 포함하는 라벨 있는 노드 중 가장 작은 것 (탭 가능한 것을 우선). */
export function nodeAt(s: Screen, x: number, y: number): UiNode | undefined {
  const hits = s.nodes.filter((n) => n.label && x >= n.bounds[0] && x <= n.bounds[2] && y >= n.bounds[1] && y <= n.bounds[3]);
  const area = (n: UiNode) => (n.bounds[2] - n.bounds[0]) * (n.bounds[3] - n.bounds[1]);
  return hits.sort((a, b) => Number(b.clickable) - Number(a.clickable) || area(a) - area(b))[0];
}

export function checkTap(s: Screen, x: number, y: number, hasApproval: boolean, allowBlindTaps = false): Verdict {
  if (s.app !== TOSS_PACKAGE) {
    return { allow: false, reason: "not_toss", message: `지금 화면은 토스가 아닙니다 (${s.app || "알 수 없음"}). phone_open_toss로 토스를 연 뒤 다시 시도하세요.` };
  }
  if (isAuthScreen(s)) {
    return { allow: false, reason: "auth", message: "본인 인증 화면입니다. 에이전트는 비밀번호·생체인증을 입력하지 않습니다. 사용자에게 폰에서 직접 인증해 달라고 알리고 phone_wait_for_user를 호출하세요." };
  }
  const target = nodeAt(s, x, y);
  if (!target) {
    if (hasApproval || allowBlindTaps) return { allow: true };
    return { allow: false, reason: "blind", message: "화면 구조를 읽을 수 없는 위치라 무엇을 누르는지 확인할 수 없습니다. 실행 승인(request_approval)이 있거나, 사용자가 설정에서 '화면 인식 모드 탭 허용'을 켠 경우에만 누를 수 있습니다." };
  }
  if (isExecuteLabel(target.label) && !hasApproval) {
    return { allow: false, reason: "approval", message: `"${target.label}"은(는) 실행 버튼입니다. 먼저 request_approval로 사용자 승인을 받으세요. 승인 전에는 누를 수 없습니다.` };
  }
  return { allow: true, target };
}

export function checkType(s: Screen): Verdict {
  if (s.app !== TOSS_PACKAGE) return { allow: false, reason: "not_toss", message: "지금 화면은 토스가 아닙니다. phone_open_toss로 토스를 여세요." };
  if (isAuthScreen(s)) return { allow: false, reason: "auth", message: "본인 인증 화면에는 입력하지 않습니다. 사용자가 폰에서 직접 인증해야 합니다. phone_wait_for_user를 호출하세요." };
  return { allow: true };
}
