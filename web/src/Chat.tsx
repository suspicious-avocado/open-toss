import { useCallback, useEffect, useRef, useState } from "react";
import { api, type AppState, type Engine, type Message, type Part } from "./api.ts";
import { Icon, Markdown, Sheet } from "./ui.tsx";
import type { Outbox } from "./App.tsx";

const TOOL_LABEL: Record<string, string> = {
  finance_overview: "자산 요약 확인", describe_data: "데이터 구조 확인", query_data: "데이터 조회", get_profile: "내 정보 확인", set_profile: "내 정보 기억",
  save_accounts: "계좌 저장", save_transactions: "거래내역 저장", save_holdings: "보유종목 저장", save_loans: "대출 저장", finish_sync: "수집 마무리",
  get_pending_classifications: "분류할 거래 확인", apply_classifications: "거래 자동 분류", set_transaction_category: "분류 변경", add_category: "분류 추가",
  simulate_runway: "생존 기간 계산", simulate_retirement: "은퇴 시뮬레이션", simulate_home_purchase: "주택 구매 시뮬레이션", simulate_goal: "목표 시뮬레이션",
  save_goal: "목표 저장", list_goals: "목표 확인", save_dashboard: "대시보드 만들기", list_dashboards: "대시보드 확인", delete_dashboard: "대시보드 삭제",
  save_alert: "알림 만들기", list_alerts: "알림 확인", delete_alert: "알림 삭제",
};
const label = (name: string) => TOOL_LABEL[name] ?? name;

const SUGGESTIONS: [string, string][] = [
  ["소비 분석", "이번 달 소비 내역 분석해 줘"],
  ["재무 인사이트", "지금 퇴사하면 몇 년 동안 생활할 수 있을까?"],
  ["목표 플랜", "3년 안에 15억짜리 아파트를 사고 싶어. 계획 세워 줘"],
  ["저축 계획", "매달 100만원씩 투자하려면 지금 속도로는 어떤 계획이 필요할까?"],
  ["소득 만들기", "목표 달성에 필요한 추가 소득과 내가 할 수 있는 부업을 제안해 줘"],
];

type Props = {
  state: AppState | null;
  sessionId: string | null;
  setSessionId: (id: string | null) => void;
  draft: string;
  setDraft: (s: string) => void;
  outbox: Outbox;
  onDataChanged: () => void;
  openBoard: (id: string) => void;
  refreshState: () => void;
};

export function Chat({ state, sessionId, setSessionId, draft, setDraft, outbox, onDataChanged, openBoard, refreshState }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [liveParts, setLiveParts] = useState<Part[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState<{ id: string; title: string; engine: string }[] | null>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const activeEngine = engine ?? state?.settings.engine ?? "claude";

  const load = useCallback(async (id: string) => {
    const s = await api<{ messages: Message[]; running: boolean }>(`/sessions/${id}`);
    setMessages(s.messages);
  }, []);

  // 대화의 실시간 이벤트. 실행은 서버에서 계속되므로 다시 접속하면 진행 중인 답을 이어 받는다.
  useEffect(() => {
    setMessages([]); setLiveParts([]); setRunning(false); setError("");
    if (!sessionId) return;
    void load(sessionId).catch(() => setSessionId(null));
    const es = new EventSource(`/api/sessions/${sessionId}/events`);
    es.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === "snapshot") { setRunning(e.running); setLiveParts(e.parts); }
      else if (e.type === "parts") { setRunning(true); setLiveParts(e.parts); }
      else if (e.type === "data_changed") onDataChanged();
      else if (e.type === "done") { setRunning(false); setLiveParts([]); void load(sessionId); onDataChanged(); refreshState(); }
    };
    return () => es.close();
  }, [sessionId, load, onDataChanged, refreshState, setSessionId]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, liveParts, running]);

  async function send(text: string) {
    setError("");
    try {
      let id = sessionId;
      if (!id) {
        id = (await api<{ id: string }>("/sessions", { body: { engine: activeEngine } })).id;
        setSessionId(id);
        // 새 대화의 이벤트 구독이 붙을 시간을 준다.
        await new Promise((r) => setTimeout(r, 150));
      }
      setMessages((m) => [...m, { id: `local-${Date.now()}`, role: "user", parts: [{ type: "text", text }] }]);
      setRunning(true);
      stick.current = true;
      await api(`/sessions/${id}/messages`, { body: { text, engine: activeEngine } });
    } catch (e) {
      setRunning(false);
      setError((e as Error).message);
    }
  }

  // 다른 탭에서 넘어온 요청은 한 번만 보낸다.
  const sent = useRef(0);
  useEffect(() => {
    if (!outbox || outbox.nonce === sent.current || running) return;
    sent.current = outbox.nonce;
    void send(outbox.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outbox]);

  const submit = () => {
    const text = draft.trim();
    if (!text || running) return;
    setDraft("");
    void send(text);
  };

  const empty = !messages.length && !running;
  return (
    <div className="view">
      <header className="top">
        <button className="icon-btn" aria-label="대화 목록" onClick={async () => setHistory(await api("/sessions"))}><Icon.list /></button>
        <h1>open-toss</h1>
        <button className="pill" onClick={() => setEngine(activeEngine === "claude" ? "codex" : "claude")} aria-label={`AI 엔진: ${activeEngine}. 눌러서 전환`}>
          {activeEngine === "claude" ? "Claude" : "Codex"}
        </button>
        <button className="icon-btn" aria-label="새 대화" onClick={() => setSessionId(null)}><Icon.plus /></button>
      </header>

      <div className="chat-scroll" ref={scroller} onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}>
        {empty && (
          <div className="welcome">
            <h2>무엇이든 물어보세요.</h2>
            <p>{state?.mode === "demo" ? "지금은 데모 모드입니다. 가짜 데이터로 분석과 목표를 볼 수 있어요." : collectLine(state)}</p>
            <div className="suggest">
              {SUGGESTIONS.map(([kind, text]) => (
                <button key={text} onClick={() => void send(text)}><small>{kind}</small>{text}</button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => <MessageView key={m.id} m={m} openBoard={openBoard} live={false} />)}
        {running && <MessageView m={{ id: "live", role: "assistant", parts: liveParts }} openBoard={openBoard} live />}
        {error && <div className="err" style={{ marginTop: 14 }}>{error}</div>}
      </div>

      <div className="composer">
        <textarea
          rows={1} value={draft} placeholder="메시지 보내기" aria-label="메시지"
          onChange={(e) => { setDraft(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(pointer: fine)").matches) { e.preventDefault(); submit(); } }}
        />
        {running
          ? <button className="send" aria-label="중단" onClick={() => sessionId && void api(`/sessions/${sessionId}/stop`, { method: "POST" })}><Icon.stop /></button>
          : <button className="send" aria-label="보내기" disabled={!draft.trim()} onClick={submit}><Icon.send /></button>}
      </div>

      {history && (
        <Sheet title="대화 목록" onClose={() => setHistory(null)}>
          {!history.length && <p className="muted small">아직 대화가 없습니다.</p>}
          {history.map((h) => (
            <div className="row" key={h.id}>
              <button className="main" style={{ textAlign: "left" }} onClick={() => { setSessionId(h.id); setHistory(null); }}>
                <div className="title">{h.title}</div>
                <div className="sub">{h.engine === "claude" ? "Claude" : "Codex"}</div>
              </button>
              <button className="icon-btn" aria-label={`${h.title} 삭제`} onClick={async () => {
                await api(`/sessions/${h.id}`, { method: "DELETE" });
                if (h.id === sessionId) setSessionId(null);
                setHistory(await api("/sessions"));
              }}><Icon.trash /></button>
            </div>
          ))}
        </Sheet>
      )}
    </div>
  );
}

function MessageView({ m, openBoard, live }: { m: Message; openBoard: (id: string) => void; live: boolean }) {
  if (m.role === "user") {
    return <div className="msg user"><div className="bubble">{m.parts.map((p) => (p.type === "text" ? p.text : "")).join("")}</div></div>;
  }
  // 연속된 도구 호출은 한 줄 활동 표시로 묶는다.
  const groups: (Part | { type: "tools"; items: Extract<Part, { type: "tool" }>[] })[] = [];
  for (const p of m.parts) {
    const last = groups.at(-1);
    if (p.type === "tool") {
      if (last?.type === "tools") last.items.push(p);
      else groups.push({ type: "tools", items: [p] });
    } else groups.push(p);
  }
  return (
    <div className="msg">
      {groups.map((g, i) => {
        if (g.type === "text") return <Markdown key={i} text={g.text} />;
        if (g.type === "tools") return <Activity key={i} items={g.items} active={live && i === groups.length - 1} />;
        if (g.type === "approval") return <p key={i} className="small muted">이전 대화의 실행 요청입니다. 송금과 주문은 이 앱에서 실행하지 않습니다.</p>;
        if (g.type === "dashboard") {
          return <button key={i} className="link-card" style={{ margin: "10px 0" }} onClick={() => openBoard(g.dashboardId)}><span>📊</span><span>{g.title}</span><span>열기 ›</span></button>;
        }
        if (g.type === "error") return <div key={i} className="err" style={{ margin: "10px 0" }}>{g.text}</div>;
        return null;
      })}
      {live && (!groups.length || groups.at(-1)?.type === "text") && <div className="activity"><span className="spin" />생각하는 중</div>}
    </div>
  );
}

function Activity({ items, active }: { items: Extract<Part, { type: "tool" }>[]; active: boolean }) {
  const [open, setOpen] = useState(false);
  const current = items.at(-1)!;
  const failed = items.filter((t) => t.status === "error").length;
  return (
    <>
      <button className="activity" onClick={() => setOpen(!open)} aria-expanded={open}>
        {active ? <span className="spin" /> : <span className="check">✓</span>}
        <span>{active ? `${label(current.name)}…` : items.length === 1 ? label(current.name) : `${label(items[0].name)} 외 ${items.length - 1}단계`}{failed ? ` · 실패 ${failed}` : ""}</span>
      </button>
      {open && <div className="activity-list">{items.map((t) => <div key={t.id}>{t.status === "error" ? "✕" : "·"} {label(t.name)}</div>)}</div>}
    </>
  );
}

function collectLine(state: AppState | null) {
  const collect = state?.collect;
  if (!collect?.configured) return "설정에 공동인증서를 두면 기업은행 거래가 자동으로 쌓입니다.";
  if (collect.state === "running") return "기업은행에서 거래를 수집하는 중입니다.";
  if (collect.state === "error") return collect.error ?? "마지막 수집에 실패했습니다.";
  return collect.summary ?? "기업은행 수집이 대기 중입니다.";
}
