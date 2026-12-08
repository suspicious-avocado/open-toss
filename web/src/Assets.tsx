import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, won, wonShort } from "./api.ts";
import type { Overview } from "./Data.tsx";
import { Avatar, CountUp, Icon, Sheet } from "./ui.tsx";

export type AssetKind = "real_estate" | "car" | "other";
export type Tenure = "own" | "jeonse" | "monthly";
export type AssetItem = { id: string; kind: AssetKind; name: string; value: number; tenure: Tenure | null; memo: string | null };
export type SectionId = "accounts" | "cards" | "loans" | "invest" | AssetKind;

const ACCOUNT_KIND: Record<string, string> = { bank: "입출금", savings: "저축", securities: "증권", other: "기타" };
const TENURE: Record<Tenure, string> = { own: "내 집", jeonse: "전세", monthly: "월세" };
// 종류마다 다른 말과 그림. 화면은 이 표만 보고 그린다.
const MANUAL: Record<AssetKind, { tab: string; icon: () => ReactNode; tone: string; hint: string; ask: ReactNode; add: string; namePlaceholder: string }> = {
  real_estate: {
    tab: "부동산", icon: Icon.home, tone: "blue", hint: "매매 · 전세 · 월세", add: "집 등록하기", namePlaceholder: "예: 우리 집, 전세 보증금",
    ask: <>시세 <b>?만원</b><i /> 보증금 <b>?만원</b></>,
  },
  car: {
    tab: "자동차", icon: Icon.car, tone: "teal", hint: "자동차 가지고 있다면", add: "자동차 등록하기", namePlaceholder: "예: 아반떼 2022년식",
    ask: <>내 차 시세 <b>?만원</b></>,
  },
  other: {
    tab: "기타", icon: Icon.gem, tone: "purple", hint: "금 · 코인 · 빌려준 돈", add: "자산 추가하기", namePlaceholder: "예: 금 10돈, 빌려준 돈",
    ask: <>은행에 없는 자산 <b>?만원</b></>,
  },
};

/** "내 자산 → 모두보기"로 들어오는 자산 상세. 종류별로 모아 보여 주고, 은행에 없는 자산을 직접 더한다. */
export function Assets({ o, start, onBack, onChanged }: { o: Overview; start: SectionId | null; onBack: () => void; onChanged: () => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const tabsBar = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<SectionId>("accounts");
  const [form, setForm] = useState<{ asset: AssetItem | null; kind: AssetKind } | null>(null);
  const jumping = useRef(false);

  const bank = o.accounts.filter((a) => a.kind !== "card" && a.kind !== "loan" && a.kind !== "securities");
  const cards = o.accounts.filter((a) => a.kind === "card");
  const brokerage = o.accounts.filter((a) => a.kind === "securities");
  const manual = (kind: AssetKind) => (o.assets ?? []).filter((a) => a.kind === kind);
  const sections: [SectionId, string][] = [
    ["accounts", "계좌"], ...(cards.length ? [["cards", "카드"] as [SectionId, string]] : []), ["loans", "대출"], ["invest", "투자"],
    ["real_estate", "부동산"], ["car", "자동차"], ["other", "기타"],
  ];
  const assetTotal = o.cash + o.investments + (o.property ?? 0);

  const jump = (id: SectionId, smooth = true) => {
    const box = scroller.current, target = box?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    if (!box || !target) return;
    setActive(id);
    // 옮겨 가는 동안에는 지나치는 구역 때문에 탭 표시가 오락가락하지 않게 한다.
    jumping.current = true;
    box.scrollTo({ top: target.offsetTop - 8, behavior: smooth ? "smooth" : "auto" });
    setTimeout(() => { jumping.current = false; }, smooth ? 500 : 0);
  };
  useEffect(() => { if (start) jump(start, false); /* 처음 한 번만 */ }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // 고른 탭이 탭 줄 밖에 있으면 보이는 곳으로 데려온다.
  useEffect(() => {
    tabsBar.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [active]);

  const onScroll = () => {
    const box = scroller.current;
    if (!box || jumping.current) return;
    const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
    let current: SectionId = sections[0][0];
    for (const el of box.querySelectorAll<HTMLElement>("[data-section]")) {
      if (el.offsetTop - 24 <= box.scrollTop) current = el.dataset.section as SectionId;
    }
    setActive(atEnd ? sections.at(-1)![0] : current);
  };

  return (
    <div className="view">
      <header className="top" style={{ paddingLeft: 6 }}>
        <button className="icon-btn" aria-label="뒤로" onClick={onBack}><Icon.back /></button>
        <h1>자산</h1>
        <button className="pill" onClick={() => setForm({ asset: null, kind: "real_estate" })}><Icon.plus />자산 추가</button>
      </header>
      <div className="total">
        <span>순자산</span>
        <strong><CountUp value={o.networth} format={won} /></strong>
        <small>자산 {wonShort(assetTotal)}{o.liabilities > 0 ? ` · 대출 ${wonShort(o.liabilities)}` : ""}</small>
      </div>
      <div className="tabs" role="tablist" aria-label="자산 종류" ref={tabsBar}>
        {sections.map(([id, name]) => <button key={id} role="tab" aria-selected={active === id} onClick={() => jump(id)}>{name}</button>)}
      </div>

      <div className="scroll" ref={scroller} onScroll={onScroll} style={{ position: "relative", paddingTop: 12 }}>
        <section className="card list" data-section="accounts">
          <div className="card-title">계좌<span className="more">{bank.length}개 · {wonShort(o.cash)}</span></div>
          {!bank.length && <p className="note" style={{ padding: "6px 0 12px" }}>아직 가져온 계좌가 없어요. 수집이 끝나면 여기에 나옵니다.</p>}
          {bank.map((a) => (
            <div className="row money" key={a.id}>
              <Avatar name={a.institution} />
              <div className="main"><div className="title">{won(a.balance)}</div><div className="sub">{a.name} · {ACCOUNT_KIND[a.kind] ?? a.kind}{a.number_tail ? ` · ${a.number_tail}` : ""}</div></div>
            </div>
          ))}
        </section>

        {cards.length > 0 && (
          <section className="card list" data-section="cards">
            <div className="card-title">카드<span className="more">{cards.length}개</span></div>
            {cards.map((a) => (
              <div className="row" key={a.id}>
                <Avatar name={a.institution} icon={<Icon.card />} />
                <div className="main"><div className="title">{a.name}</div><div className="sub">{a.institution}{a.number_tail ? ` · ${a.number_tail}` : ""}</div></div>
              </div>
            ))}
          </section>
        )}

        <section className="card list" data-section="loans">
          <div className="card-title">대출<span className="more">{o.loans.length ? `${o.loans.length}개 · ${wonShort(o.liabilities)}` : "없음"}</span></div>
          {!o.loans.length && <p className="note" style={{ padding: "6px 0 12px" }}>저장된 대출이 없어요. 채팅에서 "신용대출 300만원, 연 5.7%"처럼 말하면 적어 둡니다.</p>}
          {o.loans.map((l) => (
            <div className="row money" key={l.id}>
              <Avatar name={l.name} icon={<Icon.card />} tone="red" />
              <div className="main"><div className="title">{won(l.balance)}{l.rate != null && <span className="rate"> · {(l.rate * 100).toFixed(2)}%</span>}</div><div className="sub">{l.name}</div></div>
            </div>
          ))}
        </section>

        <section className="card list" data-section="invest">
          <div className="card-title">투자<span className="more">{wonShort(o.investments)}</span></div>
          {!brokerage.length && !o.holdings.length && <p className="note" style={{ padding: "6px 0 12px" }}>저장된 투자 자산이 없어요.</p>}
          {brokerage.map((a) => (
            <div className="row money" key={a.id}>
              <Avatar name={a.institution} icon={<Icon.chart />} tone="green" />
              <div className="main"><div className="title">{won(a.balance)}</div><div className="sub">{a.name} · 예수금</div></div>
            </div>
          ))}
          {o.holdings.map((h) => {
            const gain = h.avg_price && h.current_price ? (h.current_price / h.avg_price - 1) * 100 : null;
            return (
              <div className="row money" key={h.id}>
                <Avatar name={h.name} />
                <div className="main">
                  <div className="title">{won(h.value)}</div>
                  <div className="sub">{h.name} · {h.quantity}주{gain !== null && <span style={{ color: gain >= 0 ? "var(--bad)" : "var(--brand-text)" }}> {gain >= 0 ? "+" : ""}{gain.toFixed(1)}%</span>}</div>
                </div>
              </div>
            );
          })}
        </section>

        {(["real_estate", "car", "other"] as AssetKind[]).map((kind) => {
          const meta = MANUAL[kind], items = manual(kind), I = meta.icon;
          return (
            <section className="card" data-section={kind} key={kind}>
              {items.length ? (
                <>
                  <div className="card-title" style={{ paddingTop: 0 }}>{meta.tab}<span className="more">{wonShort(items.reduce((s, a) => s + a.value, 0))}</span></div>
                  {items.map((a) => (
                    <button className="row money" key={a.id} style={{ textAlign: "left" }} onClick={() => setForm({ asset: a, kind })}>
                      <Avatar name={a.name} icon={<I />} tone={meta.tone} />
                      <div className="main"><div className="title">{won(a.value)}</div><div className="sub">{a.name}{a.tenure ? ` · ${TENURE[a.tenure]}` : ""}{a.memo ? ` · ${a.memo}` : ""}</div></div>
                      <span className="chev"><Icon.chevron /></span>
                    </button>
                  ))}
                  <button className="btn block dashed" style={{ marginTop: 10 }} onClick={() => setForm({ asset: null, kind })}>{meta.tab} 추가하기</button>
                </>
              ) : (
                <>
                  <div className="hero-label">{meta.hint}</div>
                  <div className="ask-title">{meta.ask}</div>
                  <button className="btn block dashed" style={{ marginTop: 16 }} onClick={() => setForm({ asset: null, kind })}>{meta.add}</button>
                </>
              )}
            </section>
          );
        })}
      </div>

      {form && <AssetForm asset={form.asset} kind={form.kind} onClose={() => setForm(null)} onSaved={onChanged} />}
    </div>
  );
}

const digits = (s: string) => s.replace(/[^0-9]/g, "").replace(/^0+(?=\d)/, "").slice(0, 13);

/** 자산을 더하거나 고치는 시트. 금액은 원 단위로 넣고, 읽기 쉬운 말(8억 2,000만원)로 함께 보여 준다. */
function AssetForm({ asset, kind: startKind, onClose, onSaved }: { asset: AssetItem | null; kind: AssetKind; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<AssetKind>(asset?.kind ?? startKind);
  const [name, setName] = useState(asset?.name ?? "");
  const [tenure, setTenure] = useState<Tenure>(asset?.tenure ?? "own");
  const [amount, setAmount] = useState(asset ? String(asset.value) : "");
  const [memo, setMemo] = useState(asset?.memo ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const meta = MANUAL[kind];
  const value = Number(amount || 0);
  const amountLabel = kind === "real_estate" ? (tenure === "own" ? "지금 시세" : "돌려받을 보증금") : kind === "car" ? "지금 시세" : "금액";
  const ready = name.trim().length > 0 && amount.length > 0 && !busy;

  return (
    <Sheet title={asset ? "자산 고치기" : "자산 추가"} onClose={onClose}>{(close) => {
      const save = async () => {
        setBusy(true); setError("");
        try {
          await api("/assets", { body: { id: asset?.id, kind, name, value, tenure: kind === "real_estate" ? tenure : null, memo } });
          onSaved();
          close();
        } catch (e) { setError((e as Error).message); setBusy(false); }
      };
      const remove = async () => {
        if (!asset || !confirm(`"${asset.name}"을(를) 지울까요?`)) return;
        setBusy(true);
        try { await api(`/assets/${asset.id}`, { method: "DELETE" }); onSaved(); close(); } catch (e) { setError((e as Error).message); setBusy(false); }
      };
      return (
        <>
          <div className="seg" role="group" aria-label="자산 종류">
            {(Object.keys(MANUAL) as AssetKind[]).map((k) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{MANUAL[k].tab}</button>)}
          </div>
          {kind === "real_estate" && (
            <div className="seg" role="group" aria-label="집 구분" style={{ marginTop: 10 }}>
              {(Object.keys(TENURE) as Tenure[]).map((t) => <button key={t} aria-pressed={tenure === t} onClick={() => setTenure(t)}>{TENURE[t]}</button>)}
            </div>
          )}
          <label className="field"><span>이름</span>
            <input className="input" value={name} maxLength={40} placeholder={meta.namePlaceholder} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field"><span>{amountLabel}</span>
            <input className="input" inputMode="numeric" value={amount ? Number(amount).toLocaleString("ko-KR") : ""} placeholder="0" aria-describedby="asset-amount"
              onChange={(e) => setAmount(digits(e.target.value))} />
          </label>
          <p className="amount-read" id="asset-amount" aria-live="polite">{value > 0 ? wonShort(value) : "원 단위로 적어 주세요"}</p>
          <label className="field"><span>메모 (선택)</span>
            <input className="input" value={memo} maxLength={200} placeholder={kind === "real_estate" ? "예: 2027년 3월 만기" : ""} onChange={(e) => setMemo(e.target.value)} />
          </label>
          {error && <div className="err" style={{ marginTop: 12 }}>{error}</div>}
          <button className="btn primary block" style={{ marginTop: 18 }} disabled={!ready} onClick={() => void save()}>{busy ? "저장하는 중…" : "저장"}</button>
          {asset && <button className="btn block ghost" style={{ marginTop: 6, color: "var(--bad)" }} disabled={busy} onClick={() => void remove()}>이 자산 지우기</button>}
          <p className="note" style={{ marginTop: 14 }}>직접 적은 자산은 순자산에 더해집니다. 시세가 바뀌면 여기서 고쳐 주세요.</p>
        </>
      );
    }}</Sheet>
  );
}
