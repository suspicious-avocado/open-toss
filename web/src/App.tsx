import { useCallback, useEffect, useState } from "react";
import { api, type AppState, type Approval } from "./api.ts";
import { Chat, ApprovalCard } from "./Chat.tsx";
import { Data } from "./Data.tsx";
import { Boards } from "./Boards.tsx";
import { Alerts } from "./Alerts.tsx";
import { Settings } from "./Settings.tsx";
import { Icon } from "./ui.tsx";

type Tab = "chat" | "data" | "boards" | "alerts" | "settings";
const TABS: [Tab, string, () => React.ReactNode][] = [
  ["chat", "채팅", Icon.chat], ["data", "내 자산", Icon.wallet], ["boards", "보드", Icon.board], ["alerts", "알림", Icon.bell], ["settings", "설정", Icon.gear],
];
export type Outbox = { text?: string; preset?: "sync"; nonce: number } | null;

export function App() {
  const [tab, setTab] = useState<Tab>("chat");
  const [state, setState] = useState<AppState | null>(null);
  const [sessionId, setSessionIdRaw] = useState<string | null>(() => localStorage.getItem("ot.session"));
  const [draft, setDraft] = useState("");
  const [outbox, setOutbox] = useState<Outbox>(null);
  const [version, setVersion] = useState(0); // 데이터가 바뀔 때마다 올려 각 탭이 다시 읽게 한다
  const [boardId, setBoardId] = useState<string | null>(null);
  const [fatal, setFatal] = useState("");

  const setSessionId = useCallback((id: string | null) => {
    setSessionIdRaw(id);
    if (id) localStorage.setItem("ot.session", id); else localStorage.removeItem("ot.session");
  }, []);
  const refreshState = useCallback(() => {
    api<AppState>("/state").then((s) => { setState(s); setFatal(""); }).catch((e) => setFatal(e.message));
  }, []);
  const onDataChanged = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    refreshState();
    const t = setInterval(refreshState, 3000);
    return () => clearInterval(t);
  }, [refreshState]);

  /** 다른 탭에서 채팅으로 넘기기. sendNow면 바로 보내고, 아니면 입력창에 채워 둔다. */
  const ask = useCallback((prompt: string, sendNow = false) => {
    setTab("chat");
    if (!sendNow) return setDraft(prompt);
    setOutbox(prompt === "__sync__" ? { preset: "sync", nonce: Date.now() } : { text: prompt, nonce: Date.now() });
  }, []);

  const badge = (state?.unread ?? 0) + (state?.pendingApprovals ?? 0);
  return (
    <div className="app">
      {fatal && <div className="err" style={{ margin: 12 }}>서버에 연결할 수 없습니다: {fatal}</div>}
      <div className="view" hidden={tab !== "chat"} style={tab !== "chat" ? { display: "none" } : undefined}>
        <Chat state={state} sessionId={sessionId} setSessionId={setSessionId} draft={draft} setDraft={setDraft} outbox={outbox}
          onDataChanged={onDataChanged} refreshState={refreshState} openBoard={(id) => { setBoardId(id); setTab("boards"); }} />
      </div>
      {tab === "data" && <Data version={version} ask={ask} />}
      {tab === "boards" && <Boards version={version} openId={boardId} setOpenId={setBoardId} ask={ask} />}
      {tab === "alerts" && <Alerts version={version} ask={ask} refreshState={refreshState} pending={<PendingApprovals count={state?.pendingApprovals ?? 0} />} />}
      {tab === "settings" && <Settings state={state} refreshState={refreshState} />}
      <nav className="nav" aria-label="주 메뉴">
        {TABS.map(([id, name, I]) => (
          <button key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
            <I />{name}
            {id === "alerts" && badge > 0 && <span className="badge">{badge}</span>}
          </button>
        ))}
      </nav>
    </div>
  );
}

/** 대화에 묶이지 않은(외부 AI가 요청한) 것을 포함해 대기 중인 승인을 모두 보여 준다. */
function PendingApprovals({ count }: { count: number }) {
  const [list, setList] = useState<Approval[]>([]);
  useEffect(() => { api<Approval[]>("/approvals").then((a) => setList(a.filter((x) => x.status === "pending"))).catch(() => {}); }, [count]);
  if (!list.length) return null;
  return (
    <>
      <div className="section-title" style={{ marginTop: 6 }}>승인 대기</div>
      {list.map((a) => <div key={a.id} style={{ marginBottom: 10 }}><ApprovalCard id={a.id} /></div>)}
    </>
  );
}
