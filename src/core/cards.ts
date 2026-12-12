// 링크 카드: 에이전트가 웹에서 찾은 것(매물, 상품, 페이지)을 대화 안에 카드로 보여 준다.
// 여기에는 순수한 규칙만 둔다: 카드 내용 검사와 다듬기. 주소가 어디서 나왔는지와 사진은 웹 조사(`agent/web.ts`)가 정한다.
// 서버와 화면이 같은 타입을 쓴다. DB나 Node 전용 기능은 쓰지 않는다.

/**
 * 화면에 보이는 카드 하나.
 * site는 주소의 사이트 이름, image는 그 페이지가 대표 그림으로 내건 주소다. 둘 다 서버가 채우고, 에이전트가 적어 넣을 수 없다.
 */
export type LinkCard = { url: string; title: string; subtitle?: string; points?: string[]; site: string; image?: string };
export type CardsPart = { type: "cards"; cards: LinkCard[] };
/** 에이전트가 적어 보내는 부분. */
export type CardDraft = { url: string; title: string; subtitle?: string; points?: string[] };

export const CARD_LIMITS = { cards: 6, title: 60, subtitle: 80, points: 5, point: 80 };

const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
/** 글자 수. 한글·이모지를 한 글자로 센다. */
const size = (s: string) => [...s].length;

/** 에이전트가 보낸 카드 묶음을 검사하고 다듬는다. 받을 수 없으면 무엇을 고쳐야 하는지 적어 거절한다. */
export function parseCards(raw: unknown): CardDraft[] {
  const L = CARD_LIMITS;
  const input = (raw ?? {}) as { cards?: unknown };
  if (!Array.isArray(input.cards) || !input.cards.length) throw new Error("cards에 카드를 1장 이상 넣어 주세요.");
  if (input.cards.length > L.cards) throw new Error(`카드는 한 번에 ${L.cards}장까지입니다 (${input.cards.length}장을 받았습니다). 가장 권할 만한 것만 남겨 주세요.`);
  const seen = new Set<string>();
  return input.cards.map((item: unknown, i): CardDraft => {
    const c = (item ?? {}) as { url?: unknown; title?: unknown; subtitle?: unknown; points?: unknown };
    const at = `${i + 1}번째 카드`;
    const url = clean(c.url), title = clean(c.title), subtitle = clean(c.subtitle);
    if (!url) throw new Error(`${at}에 url이 없습니다. 누르면 열릴 페이지의 전체 주소를 넣어 주세요.`);
    if (seen.has(url)) throw new Error(`${at}의 주소가 앞의 카드와 같습니다. 같은 페이지는 카드 한 장으로 보여 주세요.`);
    seen.add(url);
    if (!title) throw new Error(`${at}에 title이 없습니다.`);
    if (size(title) > L.title) throw new Error(`${at}의 title이 너무 깁니다 (${L.title}자까지). 이름만 짧게 적어 주세요.`);
    if (size(subtitle) > L.subtitle) throw new Error(`${at}의 subtitle이 너무 깁니다 (${L.subtitle}자까지). 가격이나 핵심 조건 한 줄만 적어 주세요.`);
    const points = (Array.isArray(c.points) ? c.points : []).map(clean).filter(Boolean);
    if (points.length > L.points) throw new Error(`${at}의 points는 ${L.points}줄까지입니다 (${points.length}줄을 받았습니다).`);
    const long = points.find((p) => size(p) > L.point);
    if (long) throw new Error(`${at}의 points 한 줄이 너무 깁니다 (${L.point}자까지): "${long.slice(0, 20)}…"`);
    return { url, title, ...(subtitle ? { subtitle } : {}), ...(points.length ? { points } : {}) };
  });
}
