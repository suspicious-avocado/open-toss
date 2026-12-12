import { chartText } from "../../src/core/chat-chart.ts";
import { ChatChart, AnswerDetails } from "./ChatChart.tsx";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, openEvents, type AppState, type AskAnswer, type Message, type Part, type QueueItem, type StreamEvent, type UploadInfo } from "./api.ts";
import { AskCard, patchAsk } from "./Ask.tsx";
import { Composer } from "./Composer.tsx";
import { installOffered, installOrGuide, watchInstall } from "./install.ts";
import { APARTMENT_QUESTION, DEMO_NOTICE } from "./static-demo/labels.ts";
import { SUGGESTIONS } from "./suggestions.ts";
import { Icon, Mark, Markdown, Sheet } from "./ui.tsx";
import { LinkCards } from "./LinkCards.tsx";
import type { Outbox } from "./App.tsx";

const TOOL_LABEL: Record<string, string> = {
  finance_overview: "자산 요약 확인", describe_data: "데이터 구조 확인", query_data: "데이터 조회", get_profile: "내 정보 확인", set_profile: "내 정보 기억",
  save_accounts: "계좌 저장", save_transactions: "거래내역 저장", save_holdings: "보유종목 저장", save_loans: "대출 저장", finish_sync: "수집 마무리",
  get_pending_classifications: "분류할 거래 확인", apply_classifications: "거래 자동 분류", set_transaction_category: "분류 변경", add_category: "분류 추가",
  simulate_runway: "생존 기간 계산", simulate_retirement: "은퇴 시뮬레이션", simulate_home_purchase: "주택 구매 시뮬레이션", simulate_goal: "목표 시뮬레이션",
  save_goal: "목표 저장", list_goals: "목표 확인", save_dashboard: "대시보드 만들기", list_dashboards: "대시보드 확인", delete_dashboard: "대시보드 삭제",
  save_alert: "알림 만들기", list_alerts: "알림 확인", delete_alert: "알림 삭제",
  save_routine: "루틴 만들기", list_routines: "루틴 확인", delete_routine: "루틴 삭제",
  borrowing_snapshot: "대출 여건 확인", simulate_borrowing: "빌리는 경로 계산", web_search: "웹에서 찾아보는 중", web_read: "페이지 읽는 중",
  real_estate_regions: "지역 이름 확인하는 중", real_estate_trades: "실거래가 찾아보는 중", simulate_home_financing: "집 살 자금 계획 계산",
  ask_user: "물어볼 내용 정리", show_cards: "카드로 정리하는 중", find_insights: "발견 찾는 중",
};
// http 주소에서는 crypto.randomUUID를 쓸 수 없어 직접 만든다. 같은 메시지를 두 번 받지 않게 하는 번호다.
const newClientId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
type ToolPart = Extract<Part, { type: "tool" }>;
/** 진행 표시에 쓸 말. 서버가 정해 준 말(어느 검색 엔진인지 등)이 있으면 그것을 쓴다. */
const label = (t: ToolPart) => t.label ?? TOOL_LABEL[t.name] ?? t.name;
/** 말 뒤에 검색어나 읽는 사이트를 붙인다. 무엇이 바깥으로 나갔는지 사용자가 볼 수 있다. */
const step = (t: ToolPart) => (t.detail ? `${label(t)} · ${t.detail}` : label(t));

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
  const [history, setHistory] = useState<{ id: string; title: string; engine: string; unread: number }[] | null>(null);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [queueOpen, setQueueOpen] = useState(true);
  const [, refreshInstall] = useState(0);
  useEffect(() => watchInstall(() => refreshInstall((n) => n + 1)), []);
  const scroller = useRef<HTMLDivElement>(null);
  const liveRef = useRef<Part[]>([]); // 지금 받고 있는 답. 끝나는 순간 대화 목록으로 옮겨 깜빡임 없이 이어 보여 준다
  const stick = useRef(true);
  const activeEngine = state?.settings.engine ?? "claude";

  const load = useCallback(async (id: string) => {
    const s = await api<{ messages: Message[]; running: boolean }>(`/sessions/${id}`);
    setMessages(s.messages);
  }, []);

  // 질문 카드의 상태가 바뀌면(답함·직접 답함·질문이 바뀜) 그 카드가 어디에 있든 찾아 바꾼다.
  const applyAsk = useCallback((e: Omit<Extract<StreamEvent, { type: "ask" }>, "type">) => {
    liveRef.current = patchAsk(liveRef.current, e);
    setLiveParts((parts) => patchAsk(parts, e));
    setMessages((list) => list.map((m) => { const parts = patchAsk(m.parts, e); return parts === m.parts ? m : { ...m, parts }; }));
  }, []);

  // 대화의 실시간 이벤트. 실행은 서버에서 계속되므로 다시 접속하면 진행 중인 답을 이어 받는다.
  useEffect(() => {
    setMessages([]); setLiveParts([]); setRunning(false); setError(""); setQueue([]);
    if (!sessionId) return;
    void load(sessionId).catch(() => setSessionId(null));
    return openEvents(sessionId, (e) => {
      if (e.type === "snapshot") { setRunning(e.running); setLiveParts(e.parts); liveRef.current = e.parts; setQueue(e.queue ?? []); setStartedAt(e.startedAt ?? null); }
      else if (e.type === "parts") { setRunning(true); setLiveParts(e.parts); liveRef.current = e.parts; setStartedAt(e.startedAt ?? null); }
      else if (e.type === "queue") { setQueue(e.queue); void load(sessionId); }
      // 카드로 보낸 답은 내 말풍선으로 남는다. 다른 화면에서 답했어도 여기에 보이게 대화를 다시 받는다.
      else if (e.type === "ask") { applyAsk(e); if (e.status === "answered") void load(sessionId); }
      else if (e.type === "data_changed") onDataChanged();
      else if (e.type === "done") {
        // 받던 답을 그 자리에 그대로 두고, 서버에 저장된 내용은 뒤에서 받아 바꿔 끼운다.
        const finished = liveRef.current;
        liveRef.current = [];
        if (finished.length) setMessages((m) => [...m, { id: `done-${Date.now()}`, role: "assistant", parts: finished }]);
        setRunning(false); setLiveParts([]);
        void load(sessionId); onDataChanged(); refreshState();
      }
    });
  }, [sessionId, load, applyAsk, onDataChanged, refreshState, setSessionId]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, liveParts, running]);

  async function send(text: string, files: UploadInfo[] = []) {
    setError("");
    try {
      let id = sessionId;
      if (!id) {
        id = (await api<{ id: string }>("/sessions", { body: { engine: activeEngine } })).id;
        setSessionId(id);
        // 새 대화의 이벤트 구독이 붙을 시간을 준다.
        await new Promise((r) => setTimeout(r, 150));
      }
      stick.current = true;
      // 답하는 중에 보낸 메시지는 서버가 줄을 세워 두었다가 차례대로 보낸다.
      if (!running) {
        setMessages((m) => [...m, { id: `local-${Date.now()}`, role: "user", parts: [...files.map((f): Part => ({ type: "file", id: f.id, name: f.name, kind: f.kind })), { type: "text", text }] }]);
        setRunning(true);
        setStartedAt(Date.now());
      }
      await api(`/sessions/${id}/messages`, { body: { text, engine: activeEngine, clientId: newClientId(), attachments: files.map((f) => f.id) } });
    } catch (e) {
      setRunning(false);
      setError((e as Error).message);
    }
  }

  // 질문 카드의 답을 보낸다. 서버가 질문마다 한 줄로 적어 여느 메시지처럼 에이전트에게 건넨다.
  const answer = useCallback(async (askId: string, answers: AskAnswer[]) => {
    if (!sessionId) return;
    stick.current = true;
    try {
      const res = await api<{ status: string; answers: AskAnswer[] }>(`/sessions/${sessionId}/asks/${askId}`, { body: { answers, engine: activeEngine } });
      applyAsk({ askId, status: "answered", answers: res.answers });
      if (res.status === "started") { setRunning(true); setStartedAt(Date.now()); }
    } finally {
      // 받지 못했어도 대화를 다시 받는다. 다른 화면에서 이미 답했거나 닫힌 카드면 그 모습으로 바뀐다.
      void load(sessionId).catch(() => {});
    }
  }, [sessionId, activeEngine, applyAsk, load]);

  // 다른 탭에서 넘어온 요청은 한 번만 보낸다.
  const sent = useRef(0);
  useEffect(() => {
    if (!outbox || outbox.nonce === sent.current) return;
    sent.current = outbox.nonce;
    void send(outbox.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outbox]);

  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    void send(text);
  };

  const empty = !messages.length && !running;
  return (
    <div className="view">
      <header className="top">
        <h1><Mark />open-toss</h1>
        {installOffered() && <button className="icon-btn" aria-label="홈 화면에 추가" title="홈 화면에 추가" onClick={() => void installOrGuide()}><Icon.install /></button>}
        <button className="icon-btn" aria-label="대화 목록" onClick={async () => setHistory(await api("/sessions"))}><Icon.list /></button>
        <button className="icon-btn" aria-label="새 대화" onClick={() => setSessionId(null)}><Icon.plus /></button>
      </header>

      <div className="chat-scroll" key={sessionId ?? "new"} ref={scroller} onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}>
        {empty && (
          <div className="welcome">
            <h2>무엇이든 물어보세요.</h2>
            <p>{__STATIC_DEMO__ ? DEMO_NOTICE : state?.mode === "demo" ? "지금은 데모 모드입니다. 가짜 데이터로 분석과 목표를 볼 수 있어요." : collectLine(state)}</p>
            <div className="suggest">
              {(__STATIC_DEMO__ ? [APARTMENT_QUESTION, ...SUGGESTIONS] : SUGGESTIONS).map(([kind, text]) => (
                <button key={text} onClick={() => void send(text)}><small>{kind}</small>{text}</button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          // 순서대로 쌓이기만 하므로 자리 번호를 열쇠로 쓴다. 서버가 번호를 새로 매겨도 같은 말풍선이 다시 나타나는 것처럼 깜빡이지 않는다.
          <MessageView key={i} m={m} openBoard={openBoard} live={false} onAnswer={answer}
            onResume={!running && i === messages.length - 1 && sessionId ? () => { setRunning(true); void api(`/sessions/${sessionId}/resume`, { method: "POST" }).catch((e) => { setRunning(false); setError(e.message); }); } : undefined} />
        )).concat(running ? [
          ...(startedAt ? [<Elapsed key="elapsed" since={startedAt} />] : []),
          <MessageView key={messages.length} m={{ id: "live", role: "assistant", parts: liveParts }} openBoard={openBoard} live onAnswer={answer} />,
        ] : [])}
        {error && <div className="err" style={{ marginTop: 14 }}>{error}</div>}
      </div>

      {queue.length > 0 && (
        <div className="queue-panel">
          <button className="queue-head" aria-expanded={queueOpen} onClick={() => setQueueOpen(!queueOpen)}>
            <strong>대기 중</strong><span>· {queue.length}</span><span className={`chev${queueOpen ? " up" : ""}`}><Icon.chevronDown /></span>
          </button>
          {queueOpen && queue.map((q) => (
            <div className="queue-item" key={q.id}>
              <div className="main">
                <div className="who">나{q.files > 0 && <><Icon.file />{q.files}</>}</div>
                <div className="what">{q.text}</div>
              </div>
              <button className="icon-btn" aria-label="지금 보내기" title="하던 답을 멈추고 지금 보내기" onClick={() => sessionId && void api(`/sessions/${sessionId}/queue/${q.id}/now`, { method: "POST" })}><Icon.sendNow /></button>
              <button className="icon-btn" aria-label="기다리는 메시지 지우기" onClick={() => sessionId && void api(`/sessions/${sessionId}/queue/${q.id}`, { method: "DELETE" })}><Icon.close /></button>
            </div>
          ))}
        </div>
      )}

      <Composer draft={draft} setDraft={setDraft} running={running} state={state} refreshState={refreshState}
        onSend={(text, files) => void send(text, files)} onStop={() => sessionId && void api(`/sessions/${sessionId}/stop`, { method: "POST" })} />

      {history && (
        <Sheet title="대화 목록" onClose={() => setHistory(null)}>{(close) => <>
          {!history.length && <p className="muted small">아직 대화가 없습니다.</p>}
          {history.map((h) => (
            <div className="row" key={h.id}>
              <button className="main" style={{ textAlign: "left" }} onClick={() => { setSessionId(h.id); close(); }}>
                <div className="title">{h.unread ? <span className="dot new" style={{ display: "inline-block", marginRight: 7, verticalAlign: "middle" }} aria-label="안 읽음" /> : null}{h.title}</div>
                <div className="sub">{h.engine === "claude" ? "Claude" : "Codex"}</div>
              </button>
              <button className="icon-btn" aria-label={`${h.title} 삭제`} onClick={async () => {
                await api(`/sessions/${h.id}`, { method: "DELETE" });
                if (h.id === sessionId) setSessionId(null);
                setHistory(await api("/sessions"));
              }}><Icon.trash /></button>
            </div>
          ))}
        </>}</Sheet>
      )}
    </div>
  );
}

function MessageView({ m, openBoard, live, onResume, onAnswer }: { m: Message; openBoard: (id: string) => void; live: boolean; onResume?: () => void; onAnswer: (askId: string, answers: AskAnswer[]) => Promise<void> }) {
  if (m.role === "user") {
    const files = m.parts.filter((p): p is Extract<Part, { type: "file" }> => p.type === "file");
    return (
      <div className="msg user">
        {files.length > 0 && (
          <div className="sent-files">
            {files.map((f) => f.kind === "image"
              ? <a key={f.id} href={`/api/uploads/${f.id}`} target="_blank" rel="noreferrer"><img src={`/api/uploads/${f.id}`} alt={f.name} loading="lazy" /></a>
              : <a key={f.id} className="sent-file" href={`/api/uploads/${f.id}`} target="_blank" rel="noreferrer"><Icon.file /><span>{f.name}</span></a>)}
          </div>
        )}
        <div className="bubble">{m.parts.map((p) => (p.type === "text" ? p.text : "")).join("")}</div>
      </div>
    );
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
        if (g.type === "chart") return <ChatChart key={i} data={g} />;
        if (g.type === "text" && g.summary) return live ? <Markdown key={i} text={g.summary} /> : <AnswerDetails key={i} summary={g.summary} text={g.text} />;
        if (g.type === "text") return <Markdown key={i} text={g.text} />;
        if (g.type === "tools") return <Activity key={i} items={g.items} active={live && i === groups.length - 1} />;
        if (g.type === "approval") return <p key={i} className="small muted">이전 대화의 실행 요청입니다. 송금과 주문은 이 앱에서 실행하지 않습니다.</p>;
        if (g.type === "dashboard") {
          return <button key={i} className="link-card" style={{ margin: "10px 0" }} onClick={() => openBoard(g.dashboardId)}><span className="avatar" style={{ width: 32, height: 32, borderRadius: 10 }}><Icon.chart /></span><span>{g.title}</span><span>열기</span></button>;
        }
        // 카드는 번호로 알아본다. 답이 끝나 대화 목록으로 옮겨져도 고르던 내용이 그대로 남는다.
        if (g.type === "ask") return <AskCard key={g.askId} part={g} onAnswer={onAnswer} />;
        if (g.type === "cards") return <LinkCards key={i} cards={g.cards} />;
        if (g.type === "error") return <div key={i} className="err" style={{ margin: "10px 0" }}>{g.text}</div>;
        if (g.type === "note") return <p key={i} className="note-line">{g.text}</p>;
        if (g.type === "cut") {
          return (
            <div key={i} className="banner" style={{ margin: "10px 0" }}>
              <span style={{ flex: 1 }}>서버가 다시 켜지면서 답이 여기서 끊겼어요.</span>
              {onResume && <button className="btn small" onClick={onResume}>이어서 하기</button>}
            </div>
          );
        }
        return null;
      })}
      {live && (!groups.length || groups.at(-1)?.type === "text") && <div className="activity"><span className="spin" />작업 중…</div>}
      {!live && m.parts.some((p) => p.type === "text" || p.type === "chart") && <CopyButton text={m.parts.map((p) => (p.type === "text" ? p.text : p.type === "chart" ? chartText(p) : "")).filter(Boolean).join("\n\n").trim()} />}
    </div>
  );
}

function Activity({ items, active }: { items: ToolPart[]; active: boolean }) {
  const [open, setOpen] = useState(false);
  const current = items.at(-1)!;
  const failed = items.filter((t) => t.status === "error").length;
  // 하는 중이거나 한 단계뿐이면 그 단계의 검색어·사이트까지 보여 준다. 긴 검색어는 한 줄에서 끝을 줄인다.
  const single = active || items.length === 1;
  return (
    <>
      <button className="activity" onClick={() => setOpen(!open)} aria-expanded={open}>
        {active ? <span className="spin" /> : <span className="check">✓</span>}
        <span className={single && current.detail ? "clip" : undefined}>{active ? `${step(current)}…` : single ? step(current) : `${label(items[0])} 외 ${items.length - 1}단계`}{failed ? ` · 실패 ${failed}` : ""}</span>
      </button>
      {open && <div className="activity-list">{items.map((t) => <div key={t.id} className={t.detail ? "clip" : undefined}>{t.status === "error" ? "✕" : "·"} {step(t)}</div>)}</div>}
    </>
  );
}

function collectLine(state: AppState | null) {
  const collect = state?.collect;
  if (!collect?.configured) return "설정에 공동인증서를 두면 은행 거래와 현대카드 승인이 자동으로 쌓입니다.";
  if (collect.state === "running") return "은행과 카드에서 거래를 수집하는 중입니다.";
  if (collect.state === "error") return collect.error ?? "마지막 수집에 실패했습니다.";
  return collect.summary ?? "은행 수집이 대기 중입니다.";
}

/** 답을 만드는 데 걸리고 있는 시간. 1초마다 올라간다. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const sec = Math.max(0, Math.floor((now - since) / 1000));
  return <p className="elapsed">{sec >= 60 ? `${Math.floor(sec / 60)}분 ${sec % 60}초` : `${sec}초`} 작업 중</p>;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button className="msg-action" aria-label="답 복사" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1400); } catch { /* 복사를 막아 둔 브라우저에서는 조용히 넘어간다 */ }
    }}>{copied ? <span className="small">복사했어요</span> : <Icon.copy />}</button>
  );
}
