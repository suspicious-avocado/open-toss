import { useCallback, useEffect, useState } from "react";
import { api, won, wonShort } from "./api.ts";
import { HBars, Icon, SeriesChart, Sheet } from "./ui.tsx";

type Overview = {
  networth: number; cash: number; investments: number; liabilities: number; month: string;
  accounts: { id: string; institution: string; kind: string; name: string; number_tail: string | null; balance: number }[];
  holdings: { id: string; name: string; symbol: string | null; quantity: number; value: number; avg_price: number | null; current_price: number | null }[];
  loans: { id: string; name: string; balance: number; rate: number | null }[];
  monthly: { month: string; spend: number; income: number }[];
  byCategory: { name: string; amount: number }[];
  txnCount: number; pendingCount: number; lastSync: { finished_at: string; summary: string } | null;
};
type Txn = { id: string; occurred_at: string; amount: number; description: string; account: string; category_id: string; category: string; category_group: string; category_source: string };
type Category = { id: string; parentId: string | null; name: string; kind: string };
type Goal = {
  id: string; title: string; target_amount: number; target_date: string; monthly_saving: number | null; progress: number; monthsLeft: number; currentNetworth: number;
  plan: { title: string; type: string; monthlyAmount?: number; status?: string; detail?: string }[];
};

const KIND: Record<string, string> = { bank: "입출금", savings: "저축", securities: "증권", other: "기타" };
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

  if (error) return <div className="view"><div className="scroll"><div className="err" style={{ marginTop: 16 }}>{error}</div></div></div>;
  if (!o) return <div className="view" />;
  const assetAccounts = o.accounts.filter((a) => a.kind !== "loan");
  const collectNow = async () => {
    setCollectMsg("");
    try { await api("/collect", { method: "POST" }); setCollectMsg("수집을 시작했습니다."); onChanged(); }
    catch (e) { setCollectMsg((e as Error).message); }
  };
  if (!assetAccounts.length && !o.loans.length) {
    return (
      <div className="view">
        <header className="top"><h1>내 자산</h1></header>
        <div className="empty">
          <h3>아직 가져온 데이터가 없어요</h3>
          기업은행 공동인증서로 계좌와 거래를 자동으로 가져옵니다. 설정에서 인증서 위치를 확인하세요.
          {mode === "live" && <div><button className="btn primary" onClick={() => void collectNow()}>지금 수집</button></div>}
          {collectMsg && <p className="small" style={{ marginTop: 10 }}>{collectMsg}</p>}
        </div>
      </div>
    );
  }

  const groups = [...new Set(cats.filter((c) => !c.parentId && c.kind !== "pending").map((c) => c.name))];
  return (
    <div className="view">
      <header className="top">
        <h1>내 자산</h1>
        {mode === "live" && <button className="pill" onClick={() => void collectNow()}>지금 수집</button>}
      </header>
      <div className="scroll">
        <div className="card">
          <div className="hero-label">순자산</div>
          <div className="hero">{won(o.networth)}</div>
          <div className="split">
            <div><div className="k">현금</div><div className="v">{wonShort(o.cash)}</div></div>
            <div><div className="k">투자</div><div className="v">{wonShort(o.investments)}</div></div>
            <div><div className="k">대출</div><div className="v">{wonShort(o.liabilities)}</div></div>
          </div>
          {o.lastSync && <p className="small muted" style={{ marginTop: 12 }}>마지막 수집 {new Date(o.lastSync.finished_at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</p>}
          {collectMsg && <p className="small" style={{ marginTop: 8 }}>{collectMsg}</p>}
        </div>

        {goals.length > 0 && <div className="section-title">목표</div>}
        {goals.map((g) => (
          <div className="card" key={g.id}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
              <strong style={{ flex: 1, fontSize: 16 }}>{g.title}</strong>
              <span className="small muted">{g.monthsLeft}개월 남음</span>
            </div>
            <div className="progress" role="progressbar" aria-valuenow={Math.round(g.progress * 100)} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${g.progress * 100}%` }} /></div>
            <div className="small muted">{wonShort(g.currentNetworth)} / {wonShort(g.target_amount)} · {Math.round(g.progress * 100)}%{g.monthly_saving ? ` · 월 ${wonShort(g.monthly_saving)} 계획` : ""}</div>
            {g.plan.length > 0 && <div style={{ marginTop: 10 }}>{g.plan.map((s, i) => (
              <div className="step" key={i}>
                <span className="tag">{STEP[s.type] ?? s.type}</span>
                <span style={{ flex: 1 }}>{s.title}{s.detail && <span className="muted small"><br />{s.detail}</span>}</span>
                {s.monthlyAmount ? <strong style={{ whiteSpace: "nowrap" }}>월 {wonShort(s.monthlyAmount)}</strong> : null}
              </div>
            ))}</div>}
            <button className="btn small" style={{ marginTop: 12 }} onClick={() => ask(`"${g.title}" 목표 진행 상황 점검하고 필요하면 계획을 다시 조정해 줘`, true)}>진행 점검하기</button>
          </div>
        ))}

        <div className="section-title">계좌</div>
        <div className="card" style={{ paddingBlock: 6 }}>
          {assetAccounts.map((a) => (
            <div className="row" key={a.id}>
              <div className="main"><div className="title">{a.name}</div><div className="sub">{a.institution} · {KIND[a.kind] ?? a.kind}{a.number_tail ? ` · ${a.number_tail}` : ""}</div></div>
              <div className="amt">{won(a.balance)}</div>
            </div>
          ))}
        </div>

        {o.holdings.length > 0 && <>
          <div className="section-title">보유종목</div>
          <div className="card" style={{ paddingBlock: 6 }}>
            {o.holdings.map((h) => {
              const gain = h.avg_price && h.current_price ? (h.current_price / h.avg_price - 1) * 100 : null;
              return (
                <div className="row" key={h.id}>
                  <div className="main"><div className="title">{h.name}</div><div className="sub">{h.quantity}주{gain !== null ? ` · 수익률 ${gain >= 0 ? "+" : ""}${gain.toFixed(1)}%` : ""}</div></div>
                  <div className="amt">{won(h.value)}</div>
                </div>
              );
            })}
          </div>
        </>}

        {o.loans.length > 0 && <>
          <div className="section-title">대출</div>
          <div className="card" style={{ paddingBlock: 6 }}>
            {o.loans.map((l) => (
              <div className="row" key={l.id}>
                <div className="main"><div className="title">{l.name}</div>{l.rate != null && <div className="sub">연 {(l.rate * 100).toFixed(2)}%</div>}</div>
                <div className="amt">{won(l.balance)}</div>
              </div>
            ))}
          </div>
        </>}

        <div className="section-title">월별 소비</div>
        <div className="card"><SeriesChart kind="bar" data={o.monthly.map((m) => ({ label: m.month, value: m.spend }))} /></div>

        <div className="section-title">{Number(o.month.slice(5))}월 분류별 소비</div>
        <div className="card">
          <HBars data={o.byCategory.map((c) => ({ label: c.name, value: c.amount }))} onPick={(group) => setFilter({ q: "", group })} />
        </div>

        <div className="section-title">거래내역 {o.txnCount}건{o.pendingCount ? ` · 분류 대기 ${o.pendingCount}건` : ""}</div>
        <input className="input" type="search" placeholder="가맹점·적요 검색" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} aria-label="거래 검색" />
        <div className="chips" style={{ marginTop: 8 }}>
          <button className={`chip${!filter.group && !filter.pending ? " on" : ""}`} onClick={() => setFilter({ q: filter.q })}>전체</button>
          {o.pendingCount > 0 && <button className={`chip${filter.pending ? " on" : ""}`} onClick={() => setFilter({ q: filter.q, pending: true })}>분류 대기</button>}
          {groups.map((g) => <button key={g} className={`chip${filter.group === g ? " on" : ""}`} onClick={() => setFilter({ q: filter.q, group: g })}>{g}</button>)}
        </div>
        <div className="card" style={{ paddingBlock: 6, marginTop: 4 }}>
          {!txns.length && <p className="muted small" style={{ padding: "14px 0" }}>조건에 맞는 거래가 없습니다.</p>}
          {txns.map((t) => (
            <button className="row" key={t.id} style={{ width: "100%", textAlign: "left" }} onClick={() => setEditing(t)}>
              <div className="main">
                <div className="title">{t.description}</div>
                <div className="sub">{t.occurred_at.slice(5)} · {t.account}</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div className={`amt${t.amount > 0 ? " in" : ""}`}>{t.amount > 0 ? "+" : ""}{won(t.amount)}</div>
                <span className={`tag${t.category_source === "pending" ? " pending" : ""}`} style={{ marginTop: 3, display: "inline-block" }}>{t.category}</span>
              </div>
            </button>
          ))}
        </div>
      </div>

      {editing && (
        <Sheet title="분류 바꾸기" onClose={() => setEditing(null)}>
          <p className="small muted" style={{ marginBottom: 12 }}>
            {editing.description} · {won(editing.amount)}<br />직접 정한 분류는 같은 적요의 다음 거래와 자동 분류 예시에 반영됩니다.
          </p>
          {cats.filter((c) => c.kind !== "pending").map((c) => (
            <button key={c.id} className="row" style={{ width: "100%", textAlign: "left", paddingLeft: c.parentId ? 18 : 0 }}
              onClick={async () => {
                await api(`/transactions/${editing.id}`, { method: "PATCH", body: { categoryId: c.id } });
                setEditing(null);
                setO(await api("/overview"));
                void loadTxns();
              }}>
              <span className="main title" style={{ fontWeight: c.parentId ? 400 : 600 }}>{c.name}</span>
              {c.id === editing.category_id && <span className="muted">현재</span>}
            </button>
          ))}
        </Sheet>
      )}
    </div>
  );
}

export function Empty({ title, body, action, onAction }: { title: string; body: string; action: string; onAction: () => void }) {
  return <div className="empty"><h3>{title}</h3>{body}<div><button className="btn primary" onClick={onAction}><Icon.plus />{action}</button></div></div>;
}
