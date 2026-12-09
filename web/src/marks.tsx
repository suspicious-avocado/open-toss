// 금융사 표시와 가맹점 유형 그림.
// 금융사는 줄인 이름과 색으로 먼저 보여 주고, 서버가 그 금융사 홈페이지에서 받아 둔 로고가 있으면 그 위에 올린다.
// 로고 파일은 저장소에 두지 않는다 (src/server/logos.ts).
import type { ReactNode } from "react";
import { Avatar, Icon } from "./ui.tsx";

// ── 금융사 ────────────────────────────────────────────────────────────────
// [이름에 들어 있는 말, 줄인 이름, 색, 로고 번호]. 위에서부터 먼저 맞는 것을 쓴다 (긴 이름을 먼저 둔다).
// 로고 번호는 서버(src/server/logos.ts)의 표와 같게 둔다. 번호가 없으면 로고를 찾지 않는다.
const INSTITUTIONS: [RegExp, string, string, string?][] = [
  [/IBK|기업은행/i, "IBK", "blue", "ibk"],
  [/카카오뱅크/, "카뱅", "yellow", "kakaobank"], [/카카오페이/, "카페", "yellow", "kakaopay"],
  [/토스뱅크/, "토스", "blue", "tossbank"], [/토스증권/, "토스", "blue", "tossinvest"], [/토스/, "토스", "blue", "toss"],
  [/케이뱅크|K뱅크/i, "케뱅", "purple", "kbank"],
  [/KB|국민/i, "KB", "yellow", "kb"],
  [/신한/, "신한", "blue", "shinhan"],
  [/우리/, "우리", "blue", "woori"],
  [/하나/, "하나", "teal", "hana"],
  [/NH|농협/i, "NH", "green", "nh"],
  [/SC|제일/i, "SC", "green", "sc"],
  [/씨티|citi/i, "씨티", "blue", "citi"],
  [/KDB|산업은행/i, "KDB", "blue", "kdb"],
  [/새마을|MG/i, "MG", "blue", "mg"],
  [/우체국/, "우체", "red", "epost"],
  [/수협/, "수협", "blue", "suhyup"], [/신협/, "신협", "blue", "shinhyup"],
  [/BNK|부산|경남/i, "BNK", "red", "bnk"],
  [/iM|대구/, "iM", "teal", "im"],
  [/JB|전북|광주/i, "JB", "blue", "jb"],
  [/제주/, "제주", "blue", "jeju"],
  [/현대카드/, "현대", "black", "hyundaicard"],
  [/삼성카드/, "삼성", "blue", "samsungcard"], [/삼성증권/, "삼성", "blue", "samsungsec"], [/삼성/, "삼성", "blue"],
  [/롯데카드/, "롯데", "red", "lottecard"], [/롯데/, "롯데", "red"],
  [/BC|비씨/i, "BC", "red", "bccard"],
  [/미래에셋/, "미래", "orange", "miraeasset"],
  [/키움/, "키움", "purple", "kiwoom"],
  [/한국투자|한투/, "한투", "teal", "koreainvestment"],
];

// 로고를 받아 올 곳을 바꾸면 이 숫자를 올린다. 브라우저가 받은 로고를 일주일 보관하므로, 주소가 달라져야 새 그림을 받는다.
const LOGO_REV = 2;

/** 금융사 표시: 줄인 이름을 그 금융사의 색 위에 적고, 받아 둔 로고가 있으면 그 위에 올린다. 모르는 곳은 첫 글자로 둔다. */
export function InstitutionMark({ name }: { name: string }) {
  const known = INSTITUTIONS.find(([re]) => re.test(name));
  return <Avatar name={name} label={known?.[1]} tone={known?.[2]} logo={known?.[3] && `/api/logos/${known[3]}?v=${LOGO_REV}`} solid />;
}

// ── 가맹점 유형 ───────────────────────────────────────────────────────────
// 분류마다의 그림과 색. 하위 분류에 그림이 없으면 상위 분류의 것을 쓴다.
const CATEGORIES: Record<string, [() => ReactNode, string]> = {
  food: [Icon.utensils, "orange"], "food.cafe": [Icon.cup, "orange"], "food.delivery": [Icon.bowl, "orange"],
  "food.grocery": [Icon.cart, "orange"], "food.convenience": [Icon.store, "orange"],
  transport: [Icon.bus, "blue"], "transport.taxi": [Icon.car, "blue"], "transport.car": [Icon.fuel, "blue"],
  housing: [Icon.home, "teal"], "housing.utility": [Icon.bolt, "teal"], "housing.telecom": [Icon.phone, "teal"],
  shopping: [Icon.bag, "purple"], "shopping.online": [Icon.box, "purple"], "shopping.fashion": [Icon.shirt, "purple"],
  subscription: [Icon.play, "red"],
  health: [Icon.cross, "green"],
  culture: [Icon.ticket, "teal"], "culture.travel": [Icon.suitcase, "teal"],
  education: [Icon.book, "blue"],
  finance: [Icon.percent, "gray"], "finance.insurance": [Icon.shield, "gray"], "finance.fee": [Icon.receipt, "gray"],
  family: [Icon.gift, "red"],
  etc: [Icon.tag, "gray"],
  income: [Icon.install, "blue"], "income.salary": [Icon.wallet, "blue"], "income.interest": [Icon.percent, "blue"], "income.refund": [Icon.undo, "blue"],
  transfer: [Icon.swap, "gray"], "transfer.saving": [Icon.coin, "gray"], "transfer.card": [Icon.card, "gray"], "transfer.loan": [Icon.bank, "gray"],
};
const lookup = (categoryId: string) => CATEGORIES[categoryId] ?? CATEGORIES[categoryId.split(".")[0]];

// 아직 분류되지 않은 거래는 적요에 흔한 말이 있으면 그림만 미리 골라 준다. 분류 자체는 바꾸지 않는다.
// 위에서부터 먼저 맞는 것을 쓴다 (쿠팡이츠가 쿠팡보다, 이마트24가 이마트보다 먼저).
const HINTS: [RegExp, string][] = [
  [/배달의민족|우아한형제|쿠팡이츠|요기요/, "food.delivery"],
  [/GS25|^CU\b|씨유|세븐일레븐|이마트24|미니스톱/i, "food.convenience"],
  [/스타벅스|커피|카페|투썸|이디야|컴포즈|빽다방|폴바셋|베이커리|파리바게뜨|뚜레쥬르|던킨|배스킨/, "food.cafe"],
  [/이마트|홈플러스|롯데마트|코스트코|마트|컬리|오아시스/, "food.grocery"],
  [/택시|카카오T|타다|우티/i, "transport.taxi"],
  [/티머니|교통|지하철|버스|코레일|SRT/i, "transport"],
  [/주유|주차|하이패스|통행료|칼텍스|오일뱅크|S-OIL/i, "transport.car"],
  [/넷플릭스|NETFLIX|유튜브|YOUTUBE|스포티파이|SPOTIFY|멜론|디즈니|티빙|웨이브|왓챠|구독|OPENAI|CLAUDE|ANTHROPIC/i, "subscription"],
  [/약국|의원|병원|치과|한의원|헬스|필라테스/, "health"],
  [/올리브영|무신사|지그재그|에이블리|미용|헤어/, "shopping.fashion"],
  [/다이소|이케아|오늘의집/, "shopping"],
  [/쿠팡|네이버페이|11번가|G마켓|옥션|SSG|알리익스프레스|테무/i, "shopping.online"],
  [/CGV|메가박스|롯데시네마|교보문고|예스24|알라딘|인터파크|STEAM/i, "culture"],
  [/항공|호텔|에어비앤비|AIRBNB|야놀자|여기어때|아고다|AGODA/i, "culture.travel"],
  [/통신|SKT|유플러스|알뜰폰/i, "housing.telecom"],
  [/전기요금|한국전력|도시가스|수도요금|관리비/, "housing.utility"],
  [/월세/, "housing"],
  [/보험|화재|생명/, "finance.insurance"],
  [/급여|월급|상여/, "income.salary"],
  [/카드 ?결제|카드대금/, "transfer.card"],
  [/치킨|피자|버거|맥도날드|롯데리아|김밥|식당|분식|국밥|주점|포차|맘스터치|써브웨이/, "food"],
];

/** 분류의 그림. 분류 고르기 목록처럼 분류 자체를 보여 주는 곳에 쓴다. */
export function CategoryMark({ id, name, small }: { id: string; name: string; small?: boolean }) {
  const found = lookup(id);
  if (!found) return <Avatar name={name} tone="gray" small={small} />;
  const [I, tone] = found;
  return <Avatar name={name} icon={<I />} tone={tone} small={small} />;
}

/** 거래 한 줄의 그림: 분류가 있으면 그 분류, 없으면 적요로 짐작한 유형, 그래도 모르면 적요의 첫 글자. */
export function TxnMark({ txn }: { txn: { description: string; category_id: string } }) {
  const id = txn.category_id !== "pending" ? txn.category_id : HINTS.find(([re]) => re.test(txn.description))?.[1] ?? "";
  return <CategoryMark id={id} name={txn.description} />;
}
