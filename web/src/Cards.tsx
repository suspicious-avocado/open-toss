import { useEffect, useRef, useState } from "react";
import { api, won } from "./api.ts";
import { InstitutionMark, TxnMark } from "./marks.tsx";
import { CountUp, Icon, SeriesChart } from "./ui.tsx";

export type CardUsage = {
  month: string; total: number;
  cards: { id: string; institution: string; name: string; number_tail: string | null; amount: number; count: number }[];
  monthly: { month: string; amount: number }[];
};
type CardTxn = { id: string; occurred_at: string; amount: number; description: string; account: string; category_id: string; category: string; category_source: string };

const PAGE = 30;
const monthName = (month: string) => `${Number(month.slice(5))}월`;
const cardLabel = (c: { name: string; number_tail: string | null }) => `${c.name}${c.number_tail ? ` · ${c.number_tail}` : ""}`;

/** 홈의 "카드값 → 내역"으로 들어오는 카드 상세. 카드별로 그 달에 쓴 돈과 승인 내역을 보여 준다. */
export function Cards({ initial, version, onBack }: { initial: CardUsage; version: number; onBack: () => void }) {
  const [usage, setUsage] = useState(initial);
  const [month, setMonth] = useState(initial.month);
  const [cardId, setCardId] = useState<string | null>(null);
  const [txns, setTxns] = useState<CardTxn[] | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [error, setError] = useState("");
  const listTop = useRef<HTMLDivElement>(null);

  // 달을 바꾸면 이전 달의 값을 그대로 둔 채 새 값을 받아 이어서 바꾼다 (금액이 올라가며 바뀐다).
  useEffect(() => {
    let stale = false;
    api<CardUsage>(`/cards?month=${month}`)
      .then((u) => { if (!stale) { setUsage(u); setError(""); } })
      .catch((e) => { if (!stale) setError((e as Error).message); });
    return () => { stale = true; };
  }, [month, version]);
  useEffect(() => {
    let stale = false;
    const p = new URLSearchParams({ kind: "card", month, limit: "300" });
    if (cardId) p.set("account", cardId);
    api<CardTxn[]>(`/transactions?${p}`)
      .then((rows) => { if (!stale) { setTxns(rows); setShown(PAGE); } })
      .catch((e) => { if (!stale) setError((e as Error).message); });
    return () => { stale = true; };
  }, [month, cardId, version]);

  const pickCard = (id: string) => {
    setCardId(id);
    listTop.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const count = cardId ? usage.cards.find((c) => c.id === cardId)?.count ?? 0 : usage.cards.reduce((sum, c) => sum + c.count, 0);

  return (
    <div className="view">
      <header className="top" style={{ paddingLeft: 6 }}>
        <button className="icon-btn" aria-label="뒤로" onClick={onBack}><Icon.back /></button>
        <h1>카드</h1>
      </header>
      <div className="scroll">
        {error && <div className="err" style={{ marginBottom: 12 }}>{error}</div>}
        <div className="card list">
          <div className="hero-label" style={{ paddingTop: 10 }}>{monthName(usage.month)} 카드값</div>
          <div className="hero" style={{ marginBottom: 8 }}><CountUp value={usage.total} format={won} /></div>
          {usage.cards.map((c) => (
            <button className="row money" key={c.id} style={{ textAlign: "left" }} onClick={() => pickCard(c.id)}>
              <InstitutionMark name={c.institution} />
              <div className="main"><div className="title">{won(c.amount)}</div><div className="sub">{cardLabel(c)}</div></div>
              <span className="chev"><Icon.chevron /></span>
            </button>
          ))}
        </div>

        {usage.monthly.length > 1 && (
          <div className="card">
            <div className="card-title" style={{ paddingTop: 0 }}>월별 카드값<span className="more">달을 눌러 바꿔요</span></div>
            <SeriesChart kind="bar" data={usage.monthly.map((m) => ({ label: m.month, value: m.amount }))} picked={month} onPick={setMonth} />
          </div>
        )}

        <div className="section-title" ref={listTop} style={{ scrollMarginTop: 8 }}>{monthName(usage.month)} 사용 내역 {count}건</div>
        {usage.cards.length > 1 && (
          <div className="chips">
            <button className={`chip${!cardId ? " on" : ""}`} onClick={() => setCardId(null)}>전체</button>
            {usage.cards.map((c) => <button key={c.id} className={`chip${cardId === c.id ? " on" : ""}`} onClick={() => setCardId(c.id)}>{cardLabel(c)}</button>)}
          </div>
        )}
        {!txns ? <div className="card skeleton" style={{ height: 188 }} /> : (
          <div className="card list" style={{ marginTop: 4 }}>
            {!txns.length && <p className="muted small" style={{ padding: "14px 0" }}>{monthName(month)}에 쓴 내역이 없습니다.</p>}
            {txns.slice(0, shown).map((t) => (
              <div className="row" key={t.id}>
                <TxnMark txn={t} />
                <div className="main">
                  <div className="title">{t.description}</div>
                  <div className="sub">{t.occurred_at.slice(5)} · {t.account}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div className={`amt${t.amount > 0 ? " in" : ""}`}>{t.amount > 0 ? "+" : ""}{won(t.amount)}</div>
                  <span className={`tag${t.category_source === "pending" ? " pending" : ""}`} style={{ marginTop: 4, display: "inline-block" }}>{t.amount > 0 ? "취소" : t.category}</span>
                </div>
              </div>
            ))}
            {txns.length > shown && <button className="btn small block" style={{ margin: "8px 0 6px" }} onClick={() => setShown(shown + PAGE)}>더 보기</button>}
          </div>
        )}
      </div>
    </div>
  );
}
