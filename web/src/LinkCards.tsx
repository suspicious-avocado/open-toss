import { useCallback, useEffect, useRef, useState } from "react";
import type { LinkCard } from "./api.ts";
import { Icon, reducedMotion, useDragScroll } from "./ui.tsx";

/**
 * 에이전트가 웹에서 찾은 것(매물, 상품, 페이지)을 보여 주는 카드 묶음. 여러 장이면 옆으로 넘겨 본다.
 * 카드를 누르면 그 페이지가 새 창으로 열린다. 사진은 서버가 읽은 페이지의 대표 그림이고, 받지 못하면 자리만 남긴다.
 * 스크롤바는 보이지 않는다. 더 넘길 카드가 있는 쪽 끝이 바탕색으로 흐려지고, 마우스로 쓰는 화면에서는 그 자리에 넘기는 버튼이 나온다.
 */
export function LinkCards({ cards }: { cards: LinkCard[] }) {
  // 한 장이라도 사진이 있으면 모든 카드에 사진 자리를 두어 높이를 맞춘다.
  const pictured = cards.some((c) => c.image);
  const row = useRef<HTMLDivElement>(null);
  useDragScroll(row);
  // 어느 쪽에 카드가 더 있는지. 넘길 때마다 다시 본다.
  const [more, setMore] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const left = el.scrollLeft > 4, right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  }, []);
  useEffect(() => {
    measure();
    const watch = new ResizeObserver(measure);
    if (row.current) watch.observe(row.current);
    return () => watch.disconnect();
  }, [measure, cards.length]);
  const go = (dir: 1 | -1) => row.current?.scrollBy({ left: dir * row.current.clientWidth * 0.8, behavior: reducedMotion() ? "auto" : "smooth" });
  return (
    <div className={`lcards-wrap${more.left ? " more-left" : ""}${more.right ? " more-right" : ""}`}>
      <div className={`lcards${cards.length === 1 ? " one" : ""}`} role="list" ref={row} onScroll={measure}>
        {cards.map((c) => <Card key={c.url} card={c} pictured={pictured} />)}
      </div>
      <button className="lcards-go prev" aria-label="앞 카드 보기" tabIndex={more.left ? 0 : -1} onClick={() => go(-1)}><Icon.back /></button>
      <button className="lcards-go next" aria-label="다음 카드 보기" tabIndex={more.right ? 0 : -1} onClick={() => go(1)}><Icon.chevron /></button>
    </div>
  );
}

function Card({ card, pictured }: { card: LinkCard; pictured: boolean }) {
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);
  return (
    <a className="lcard" role="listitem" href={card.url} target="_blank" rel="noopener noreferrer">
      {pictured && (
        <div className="lcard-img">
          {card.image && !broken
            ? <img className={loaded ? "on" : ""} src={card.image} alt="" loading="lazy" referrerPolicy="no-referrer" onLoad={() => setLoaded(true)} onError={() => setBroken(true)} />
            : <Icon.image />}
        </div>
      )}
      <div className="lcard-body">
        <div className="lcard-title">{card.title}</div>
        {card.subtitle && <div className="lcard-sub">{card.subtitle}</div>}
        {card.points && card.points.length > 0 && <ul className="lcard-points">{card.points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
        <div className="lcard-foot">
          <span className="lcard-site">{card.site}</span>
          <span className="btn small weak">보기<Icon.external /></span>
        </div>
      </div>
    </a>
  );
}
