export type CategoryKind = "expense" | "income" | "transfer" | "pending";
export type Category = { id: string; parentId: string | null; name: string; kind: CategoryKind; description?: string | null };

const c = (id: string, parentId: string | null, name: string, kind: CategoryKind, description?: string): Category => ({
  id, parentId, name, kind, description,
});

/** 기본 분류 트리. 사용자가 분류를 추가하면 이후 분류 대기 거래부터 후보로 쓴다. */
export const SEED_CATEGORIES: Category[] = [
  c("pending", null, "분류 대기", "pending", "아직 용도가 정해지지 않은 거래"),

  c("food", null, "식비", "expense"),
  c("food.dining", "food", "외식", "expense", "식당, 술집, 패스트푸드"),
  c("food.cafe", "food", "카페·간식", "expense", "카페, 베이커리, 디저트"),
  c("food.delivery", "food", "배달", "expense", "배달의민족, 쿠팡이츠, 요기요"),
  c("food.grocery", "food", "장보기", "expense", "마트, 식자재, 새벽배송"),
  c("food.convenience", "food", "편의점", "expense", "GS25, CU, 세븐일레븐, 이마트24"),
  c("transport", null, "교통", "expense"),
  c("transport.public", "transport", "대중교통", "expense", "버스, 지하철, 기차, 교통카드 충전"),
  c("transport.taxi", "transport", "택시", "expense", "카카오T, 타다, 우티"),
  c("transport.car", "transport", "자동차", "expense", "주유, 주차, 통행료, 정비"),
  c("housing", null, "주거·통신", "expense"),
  c("housing.rent", "housing", "월세·관리비", "expense"),
  c("housing.utility", "housing", "공과금", "expense", "전기, 가스, 수도"),
  c("housing.telecom", "housing", "통신비", "expense", "휴대폰, 인터넷, IPTV"),
  c("shopping", null, "쇼핑", "expense"),
  c("shopping.online", "shopping", "온라인쇼핑", "expense", "쿠팡, 네이버페이, 11번가 등 종합몰"),
  c("shopping.fashion", "shopping", "패션·뷰티", "expense", "의류, 화장품, 미용실"),
  c("shopping.living", "shopping", "생활용품", "expense", "다이소, 가구, 가전"),
  c("subscription", null, "구독·디지털", "expense", "넷플릭스, 유튜브 프리미엄, AI 구독, 앱 결제"),
  c("health", null, "의료·건강", "expense", "병원, 약국, 헬스장"),
  c("culture", null, "문화·여가", "expense"),
  c("culture.travel", "culture", "여행", "expense", "항공, 숙박, 해외 결제"),
  c("culture.hobby", "culture", "취미·문화", "expense", "영화, 공연, 게임, 도서"),
  c("education", null, "교육", "expense", "학원, 강의, 시험 응시료"),
  c("finance", null, "금융비용", "expense"),
  c("finance.interest", "finance", "대출이자", "expense"),
  c("finance.insurance", "finance", "보험", "expense"),
  c("finance.fee", "finance", "수수료", "expense"),
  c("family", null, "경조사·가족", "expense", "축의금, 부의금, 용돈, 선물"),
  c("etc", null, "기타지출", "expense"),

  c("income", null, "소득", "income"),
  c("income.salary", "income", "급여", "income"),
  c("income.side", "income", "부수입", "income", "프리랜스, 부업, 중고거래 판매"),
  c("income.interest", "income", "이자·배당", "income"),
  c("income.refund", "income", "환급·기타", "income", "세금 환급, 캐시백, 정산금"),

  c("transfer", null, "이체(손익 제외)", "transfer"),
  c("transfer.self", "transfer", "본인계좌 이체", "transfer", "내 계좌 사이의 이동"),
  c("transfer.saving", "transfer", "저축·투자 이체", "transfer", "적금, 모으기, 증권계좌 입금"),
  c("transfer.card", "transfer", "카드대금", "transfer", "카드 결제대금 출금"),
  c("transfer.loan", "transfer", "대출 원금상환", "transfer"),
];
