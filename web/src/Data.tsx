import { useCallback, useEffect, useRef, useState } from "react";
import { api, won, wonShort } from "./api.ts";
import { Assets, type AssetItem, type SectionId } from "./Assets.tsx";
import { BellButton } from "./Bell.tsx";
import { Cards, type CardUsage } from "./Cards.tsx";
import { CategoryMark, InstitutionMark, TxnMark } from "./marks.tsx";
import { Avatar, CountUp, HBars, Icon, PairChart, PairLegend, Sheet, Skeleton } from "./ui.tsx";
import { ImportCard } from "./Import.tsx";
import { FirstAnalysis, firstAnalysisDue, InsightHomeCard, InsightsView, useInsights } from "./Insights.tsx";

export type Overview = {
  networth: number; cash: number; investments: number; liabilities: number; property: number; month: string;
  assets: AssetItem[];
  accounts: { id: string; institution: string; kind: string; name: string; number_tail: string | null; balance: number }[];
  holdings: { id: string; name: string; symbol: string | null; quantity: number; value: number; avg_price: number | null; current_price: number | null }[];
  loans: { id: string; institution: string | null; name: string; balance: number; rate: number | null }[];
  monthly: { month: string; spend: number; income: number }[];
  byCategory: { name: string; amount: number }[];
  cardUsage: CardUsage;
  txnCount: number; pendingCount: number; lastSync: { finished_at: string; summary: string } | null;
};
type Txn = { id: string; occurred_at: string; amount: number; description: string; account: string; category_id: string; category: string; category_group: string; category_source: string };
type Category = { id: string; parentId: string | null; name: string; kind: string };
type Goal = {
  id: string; title: string; target_amount: number; target_date: string; monthly_saving: number | null; progress: number; monthsLeft: number; currentNetworth: number;
  plan: { title: string; type: string; monthlyAmount?: number; status?: string; detail?: string }[];
};

const KIND: Record<string, string> = { bank: "입출금", savings: "저축", securities: "증권", other: "기타" };
const TXN_PAGE = 30;
const STEP: Record<string, string> = { save: "저축", invest: "투자", loan: "대출", income: "소득", spend: "절감", other: "기타" };

export function Data({ version, ask, onChanged, mode }: { version: number; ask: (prompt: string, sendNow?: boolean) => void; onChanged: () => void; mode: "demo" | "live" }) {
  const [o, setO] = useState<Overview | null>(null);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [txns, setTxns] = useState<Txn[]>([]);
  const [cats, setCats] = useState<Category[]>([]);
  const [filter, setFilter] = useState<{ group?: string; pending?: boolean; q: string }>({ q: "" });
  const [editing, setEditing] = useState<Txn | null>(null);
  const [error, setError] = useState("");
  const [collectMsg, setCollectMsg] = useState("");
  const [shown, setShown] = useState(TXN_PAGE);
  const [classifyMsg, setClassifyMsg] = useState("");
  // 상세 화면. 자산 상세는 어느 구역부터 보여 줄지 담고("all"은 맨 위부터), 카드 상세는 "cards", 발견은 "insights".
  const [detail, setDetail] = useState<SectionId | "all" | "cards" | "insights" | null>(null);
  // 발견: 거래에서 찾은 사실들. 처음 생겼을 때 한 번은 첫 분석 화면으로 알린다.
  const { report, reload: reloadInsights } = useInsights(version);
  const [firstRun, setFirstRun] = useState(false);
  const insightStart = useRef<string | undefined>(undefined); // 홈 카드에서 누른 발견. 발견 화면이 그것부터 연다
  const firstClosed = useRef(false); // 이번에 한 번 닫았으면(기다리다 나갔어도) 다시 덮지 않는다
  useEffect(() => { if (!__STATIC_DEMO__ && !firstClosed.current && firstAnalysisDue(report)) setFirstRun(true); }, [report]);
  const openDetail = (section: SectionId | "all" | "cards" | "insights") => {
    // 폰의 뒤로 가기로 상세 화면만 닫히도록 방문 기록을 한 칸 쌓는다.
    history.pushState({ ot: section === "cards" ? "cards" : "assets" }, "");
    setDetail(section);
  };
  useEffect(() => {
    const back = () => setDetail(null);
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  const txnTop = useRef<HTMLDivElement>(null);

  const loadTxns = useCallback(async () => {
    const p = new URLSearchParams({ limit: "120" });
    if (filter.group) p.set("group", filter.group);
    if (filter.pending) p.set("pending", "1");
    if (filter.q.trim()) p.set("q", filter.q.trim());
    setTxns(await api(`/transactions?${p}`));
  }, [filter]);

  useEffect(() => {
    Promise.all([api<Overview>("/overview"), api<Goal[]>("/goals"), api<Category[]>("/categories")])
      .then(([ov, g, c]) => { setO(ov); setGoals(g); setCats(c); setError(""); })
      .catch((e) => setError(e.message));
  }, [version]);
  useEffect(() => { void loadTxns().catch(() => {}); }, [loadTxns, version]);
  useEffect(() => setShown(TXN_PAGE), [filter]);

  if (error) return <div className="view"><div className="scroll"><div className="err" style={{ marginTop: 16 }}>{error}</div></div></div>;
  if (!o) return <Skeleton title="내 자산" />;
  if (detail === "insights" && report) {
    return <InsightsView report={report} start={insightStart.current} onBack={() => history.back()} ask={ask} onRefresh={async () => { await api("/insights/refresh", { method: "POST" }); reloadInsights(); }} />;
  }
  if (detail === "cards") return <Cards initial={o.cardUsage} version={version} onBack={() => history.back()} />;
  if (detail && detail !== "insights") return <Assets o={o} start={detail === "all" ? null : detail} onBack={() => history.back()} onChanged={onChanged} />;
  // 카드는 자산이 아니라 쓴 돈이므로 계좌 목록에 섞지 않고, 아래 "카드값" 줄과 카드 상세에서 따로 보여 준다.
  const assetAccounts = o.accounts.filter((a) => a.kind !== "loan" && a.kind !== "card");
  const cards = o.cardUsage.cards;
  const collectNow = async () => {
    setCollectMsg("");
    try { await api("/collect", { method: "POST" }); setCollectMsg("수집을 시작했습니다."); onChanged(); }
    catch (e) { setCollectMsg((e as Error).message); }
  };
  if (!assetAccounts.length && !cards.length && !o.loans.length) {
    return (
      <div className="view">
        <header className="top"><h1>내 자산</h1><BellButton /></header>
        <div className="empty">
          <h3>아직 가져온 데이터가 없어요</h3>
          공동인증서로 은행 계좌와 현대카드 승인을 자동으로 가져옵니다. 설정에서 인증서 위치를 확인하세요.
          {mode === "live" && <div><button className="btn primary" onClick={() => void collectNow()}>지금 수집</button></div>}
          {collectMsg && <p className="small" style={{ marginTop: 10 }}>{collectMsg}</p>}
        </div>
        {/* 인증서를 준비하기 전에도 내려받은 카드·은행 내역 파일 하나로 먼저 써 볼 수 있다. */}
        {mode === "live" && <div style={{ padding: "0 16px" }}><ImportCard /></div>}
      </div>
    );
  }

  const groups = [...new Set(cats.filter((c) => !c.parentId && c.kind !== "pending").map((c) => c.name))];
  const monthNo = Number(o.month.slice(5));
  const thisMonth = o.monthly.find((m) => m.month === o.month);
  return (
    <div className="view">
      <header className="top">
        <h1>{__STATIC_DEMO__ ? "내 자산 · 가상 데이터" : "내 자산"}</h1>
        {mode === "live" && <button className="pill" onClick={() => void collectNow()}>지금 수집</button>}
        <BellButton />
      </header>
      <div className="scroll">
        {/* 새 발견이 올라오면(찾은 때가 바뀌면) 카드를 새로 그려 나타나는 움직임을 다시 보여 준다. */}
        <InsightHomeCard key={report?.ai?.at ?? "rules"} report={report} onOpen={(id) => { insightStart.current = id; openDetail("insights"); }} />
        <div className="card">
          <div className="hero-label">순자산</div>
          <div className="hero"><CountUp value={o.networth} format={won} /></div>
          <div className={`split${o.property > 0 ? " four" : ""}`}>
            <div><div className="k">현금</div><div className="v">{wonShort(o.cash)}</div></div>
            <div><div className="k">투자</div><div className="v">{wonShort(o.investments)}</div></div>
            {o.property > 0 && <div><div className="k">부동산 등</div><div className="v">{wonShort(o.property)}</div></div>}
            <div><div className="k">대출</div><div className="v">{wonShort(o.liabilities)}</div></div>
          </div>
          {o.lastSync && <p className="small muted" style={{ marginTop: 14, textAlign: "center" }}>마지막 수집 {new Date(o.lastSync.finished_at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</p>}
          {collectMsg && <p className="small" style={{ marginTop: 8, textAlign: "center" }}>{collectMsg}</p>}
        </div>

        <div className="card list">
          {assetAccounts.map((a) => (
            <div className="row money" key={a.id}>
              <InstitutionMark name={a.institution} />
              <div className="main">
                <div className="title">{won(a.balance)}</div>
                <div className="sub">{a.name} · {KIND[a.kind] ?? a.kind}{a.number_tail ? ` · ${a.number_tail}` : ""}</div>
              </div>
            </div>
          ))}
          {o.loans.map((l) => (
            <div className="row money" key={l.id}>
              {l.institution ? <InstitutionMark name={l.institution} /> : <Avatar name={l.name} icon={<Icon.card />} tone="red" />}
              <div className="main"><div className="title">{won(l.balance)}</div><div className="sub">{l.name}{l.rate != null ? ` · 연 ${(l.rate * 100).toFixed(2)}%` : ""}</div></div>
              <span className="tag">대출</span>
            </div>
          ))}
          <div className="card-foot">
            <button onClick={() => openDetail("accounts")}>계좌</button>
            <button onClick={() => openDetail("invest")}>투자</button>
            <button onClick={() => openDetail("real_estate")}>부동산</button>
            <button className="all" onClick={() => openDetail("all")}>모두보기</button>
          </div>
        </div>

        {(thisMonth || cards.length > 0) && (
          <div className="card list">
            {thisMonth && (
              <div className="row money">
                <div className="main"><div className="title">{won(thisMonth.spend)}</div><div className="sub">{monthNo}월에 쓴 돈</div></div>
                <button className="btn small" onClick={() => ask("이번 달 소비 내역 분석해 줘", true)}>분석</button>
              </div>
            )}
            {cards.length > 0 && (
              <div className="row money">
                <div className="main"><div className="title">{won(o.cardUsage.total)}</div><div className="sub">{monthNo}월 카드값 · 카드 {cards.length}개</div></div>
                <button className="btn small" onClick={() => openDetail("cards")}>내역</button>
              </div>
            )}
            {thisMonth && (
              <div className="row money">
                <div className="main"><div className="title">{won(thisMonth.income)}</div><div className="sub">{monthNo}월에 들어온 돈</div></div>
                <button className="btn small" onClick={() => txnTop.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>내역</button>
              </div>
            )}
          </div>
        )}

        {goals.map((g) => (
          <div className="card" key={g.id}>
            <div className="card-title" style={{ paddingTop: 0 }}>
              <span style={{ flex: 1 }}>{g.title}</span>
              <span className="tag blue">{g.monthsLeft}개월 남음</span>
            </div>
            <div className="progress" role="progressbar" aria-valuenow={Math.round(g.progress * 100)} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${g.progress * 100}%` }} /></div>
            <div className="small muted">{wonShort(g.currentNetworth)} / {wonShort(g.target_amount)} · {Math.round(g.progress * 100)}%{g.monthly_saving ? ` · 월 ${wonShort(g.monthly_saving)} 계획` : ""}</div>
            {g.plan.length > 0 && <div style={{ marginTop: 10 }}>{g.plan.map((s, i) => (
              <div className="step" key={i}>
                <span className="tag" style={{ alignSelf: "flex-start" }}>{STEP[s.type] ?? s.type}</span>
                <span style={{ flex: 1 }}>{s.title}{s.detail && <span className="muted small"><br />{s.detail}</span>}</span>
                {s.monthlyAmount ? <strong style={{ whiteSpace: "nowrap" }}>월 {wonShort(s.monthlyAmount)}</strong> : null}
              </div>
            ))}</div>}
            <button className="btn small weak" style={{ marginTop: 14 }} onClick={() => ask(`"${g.title}" 목표 진행 상황 점검하고 필요하면 계획을 다시 조정해 줘`, true)}>진행 점검하기</button>
          </div>
        ))}

        {o.holdings.length > 0 && (
          <div className="card list">
            <div className="card-title">보유종목</div>
            {o.holdings.map((h) => {
              const gain = h.avg_price && h.current_price ? (h.current_price / h.avg_price - 1) * 100 : null;
              return (
                <div className="row" key={h.id}>
                  <Avatar name={h.name} />
                  <div className="main"><div className="title">{h.name}</div><div className="sub">{h.quantity}주</div></div>
                  <div style={{ textAlign: "right" }}>
                    <div className="amt">{won(h.value)}</div>
                    {gain !== null && <div className="small" style={{ marginTop: 3, color: gain >= 0 ? "var(--bad)" : "var(--brand-text)", fontVariantNumeric: "tabular-nums" }}>{gain >= 0 ? "+" : ""}{gain.toFixed(1)}%</div>}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="card">
          <div className="card-title" style={{ paddingTop: 0 }}>월별 수입·지출<PairLegend /></div>
          <PairChart data={o.monthly.map((m) => ({ label: m.month, income: m.income, spend: m.spend }))} />
        </div>

        <div className="card">
          <div className="card-title" style={{ paddingTop: 0 }}>{monthNo}월 분류별 소비</div>
          <HBars data={o.byCategory.map((c) => ({ label: c.name, value: c.amount }))} onPick={(group) => { setFilter({ q: "", group }); txnTop.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }} />
        </div>

        <div className="section-title" ref={txnTop} style={{ scrollMarginTop: 8, display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ flex: 1 }}>거래내역 {o.txnCount}건{o.pendingCount ? ` · 분류 대기 ${o.pendingCount}건` : ""}</span>
          {o.pendingCount > 0 && <button className="btn small weak" disabled={!!classifyMsg} onClick={async () => {
            try { await api("/jobs/classify", { method: "POST" }); setClassifyMsg("분류를 시작했어요"); } catch (e) { setClassifyMsg((e as Error).message); }
            setTimeout(() => { setClassifyMsg(""); onChanged(); }, 8000);
          }}>{classifyMsg || "자동 분류"}</button>}
        </div>
        <input className="input" type="search" placeholder="가맹점·적요 검색" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} aria-label="거래 검색" />
        <div className="chips" style={{ marginTop: 8 }}>
          <button className={`chip${!filter.group && !filter.pending ? " on" : ""}`} onClick={() => setFilter({ q: filter.q })}>전체</button>
          {o.pendingCount > 0 && <button className={`chip${filter.pending ? " on" : ""}`} onClick={() => setFilter({ q: filter.q, pending: true })}>분류 대기</button>}
          {groups.map((g) => <button key={g} className={`chip${filter.group === g ? " on" : ""}`} onClick={() => setFilter({ q: filter.q, group: g })}>{g}</button>)}
        </div>
        <div className="card list" style={{ marginTop: 4 }}>
          {!txns.length && <p className="muted small" style={{ padding: "14px 0" }}>조건에 맞는 거래가 없습니다.</p>}
          {txns.slice(0, shown).map((t) => (
            <button className="row" key={t.id} style={{ width: "100%", textAlign: "left" }} onClick={() => setEditing(t)}>
              <TxnMark txn={t} />
              <div className="main">
                <div className="title">{t.description}</div>
                <div className="sub">{t.occurred_at.slice(5)} · {t.account}</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div className={`amt${t.amount > 0 ? " in" : ""}`}>{t.amount > 0 ? "+" : ""}{won(t.amount)}</div>
                <span className={`tag${t.category_source === "pending" ? " pending" : ""}`} style={{ marginTop: 4, display: "inline-block" }}>{t.category}</span>
              </div>
            </button>
          ))}
          {txns.length > shown && <button className="btn small block" style={{ margin: "8px 0 6px" }} onClick={() => setShown(shown + TXN_PAGE)}>더 보기</button>}
        </div>
      </div>

      {firstRun && report && <FirstAnalysis report={report} onDone={(open) => { firstClosed.current = true; setFirstRun(false); if (open) { insightStart.current = undefined; openDetail("insights"); } }} />}
      {editing && (
        <Sheet title="분류 바꾸기" onClose={() => setEditing(null)}>{(close) => <>
          <p className="small muted" style={{ marginBottom: 12 }}>
            {editing.description} · {won(editing.amount)}<br />직접 정한 분류는 같은 적요의 다음 거래와 자동 분류 예시에 반영됩니다.
          </p>
          {cats.filter((c) => c.kind !== "pending").map((c) => (
            <button key={c.id} className="row" style={{ width: "100%", textAlign: "left", paddingLeft: c.parentId ? 26 : 8 }}
              onClick={async () => {
                await api(`/transactions/${editing.id}`, { method: "PATCH", body: { categoryId: c.id } });
                close();
                setO(await api("/overview"));
                void loadTxns();
              }}>
              <CategoryMark id={c.id} name={c.name} small />
              <span className="main title" style={{ fontWeight: c.parentId ? 400 : 600 }}>{c.name}</span>
              {c.id === editing.category_id && <span className="tag blue">현재</span>}
            </button>
          ))}
        </>}</Sheet>
      )}
    </div>
  );
}

export function Empty({ title, body, action, onAction }: { title: string; body: string; action: string; onAction: () => void }) {
  return <div className="empty"><h3>{title}</h3>{body}<div><button className="btn primary" onClick={onAction}><Icon.plus />{action}</button></div></div>;
}
