import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type AppState, type Session } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { Connect } from "./Connect.tsx";
import { Data } from "./Data.tsx";
import { InstallSheet } from "./InstallSheet.tsx";
import { Boards } from "./Boards.tsx";
import { Alerts } from "./Alerts.tsx";
import { AlertsContext } from "./Bell.tsx";
import { Settings } from "./Settings.tsx";
import { DEMO_INSTALL_LABEL, DEMO_REPO_URL } from "./static-demo/labels.ts";
import { paintChrome } from "./theme.ts";
import { Icon } from "./ui.tsx";

// 아래 메뉴는 네 칸: 홈(내 자산), 채팅, 보드, 설정. 알림은 화면 오른쪽 위의 종 버튼으로 연다.
type Tab = "home" | "chat" | "boards" | "settings";
const TABS: [Tab, string, () => React.ReactNode][] = [
  ["home", "홈", Icon.home], ["chat", "채팅", Icon.chat], ["boards", "보드", Icon.board], ["settings", "설정", Icon.gear],
];
export type Outbox = { text: string; nonce: number } | null;

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [offline, setOffline] = useState("");
  const [pairError, setPairError] = useState("");
  const [tab, setTab] = useState<Tab>("home");
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [state, setState] = useState<AppState | null>(null);
  const [sessionId, setSessionIdRaw] = useState<string | null>(() => localStorage.getItem("ot.session"));
  const [draft, setDraft] = useState("");
  const [outbox, setOutbox] = useState<Outbox>(null);
  const [version, setVersion] = useState(0); // 데이터가 바뀔 때마다 올려 각 탭이 다시 읽게 한다
  const [boardId, setBoardId] = useState<string | null>(null);
  const [fatal, setFatal] = useState("");
  const [themeTick, setThemeTick] = useState(0);

  const setSessionId = useCallback((id: string | null) => {
    setSessionIdRaw(id);
    if (id) localStorage.setItem("ot.session", id); else localStorage.removeItem("ot.session");
  }, []);
  const loadSession = useCallback(async () => {
    try { setSession(await api<Session>("/session")); setOffline(""); }
    catch (e) { setOffline((e as Error).message); }
  }, []);
  const refreshState = useCallback(() => {
    api<AppState>("/state").then((s) => { setState(s); setFatal(""); }).catch((e) => {
      // 컴퓨터에서 이 기기를 끊었으면 연결 화면으로 돌아간다.
      if (e instanceof ApiError && e.status === 401) void loadSession();
      else setFatal(e.message);
    });
  }, [loadSession]);
  const onDataChanged = useCallback(() => setVersion((v) => v + 1), []);

  // QR로 들어왔으면 주소 뒤(#pair=…)의 연결 코드를 이 기기의 열쇠로 바꾼다.
  // 열려 있는 화면에 연결 주소를 붙여 넣은 경우에도 같은 일을 한다.
  useEffect(() => {
    const enter = async () => {
      const code = location.hash.match(/[#&]pair=([A-Za-z0-9-]+)/)?.[1];
      if (code) {
        // 코드는 한 번만 쓰이므로 주소창과 방문 기록에 남기지 않는다.
        history.replaceState(null, "", location.pathname + location.search);
        const current = await api<Session>("/session").catch(() => null);
        if (current && !current.role) await api("/pair/claim", { body: { code } }).catch((e) => setPairError((e as Error).message));
      }
      await loadSession();
    };
    const onHash = () => { if (location.hash.includes("pair=")) void enter(); };
    void enter();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [loadSession]);

  const connected = !!session?.role;
  useEffect(() => {
    if (!connected) return;
    refreshState();
    const t = setInterval(refreshState, 3000);
    return () => clearInterval(t);
  }, [connected, refreshState]);

  // 위쪽 상태 표시줄 색을 지금 화면 바탕에 맞춘다. 기기의 밝기 설정이 바뀌어도 따라간다.
  const plain = !connected || (tab === "chat" && !alertsOpen);
  useEffect(() => {
    const paint = () => paintChrome(plain ? "card" : "page");
    paint();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", paint);
    return () => media.removeEventListener("change", paint);
  }, [plain, themeTick]);

  useEffect(() => {
    const back = () => setAlertsOpen(false);
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  /** 다른 탭에서 채팅으로 넘기기. sendNow면 바로 보내고, 아니면 입력창에 채워 둔다. */
  const ask = useCallback((prompt: string, sendNow = false) => {
    setAlertsOpen(false);
    setTab("chat");
    if (!sendNow) return setDraft(prompt);
    setOutbox({ text: prompt, nonce: Date.now() });
  }, []);

  if (!session) {
    return (
      <div className="app plain">
        {offline && (
          <div className="empty" style={{ marginTop: "18vh" }}>
            <h3>컴퓨터에 연결할 수 없어요</h3>
            {offline}
            <div><button className="btn primary" onClick={() => void loadSession()}>다시 시도</button></div>
          </div>
        )}
      </div>
    );
  }
  if (!session.role) {
    return <div className="app plain"><Connect initialError={pairError} onPaired={() => { setPairError(""); void loadSession(); }} /></div>;
  }

  const badge = state?.unread ?? 0;
  const openAlerts = () => {
    // 폰의 뒤로 가기로 알림 화면만 닫히도록 방문 기록을 한 칸 쌓는다.
    history.pushState({ ot: "alerts" }, "");
    setAlertsOpen(true);
  };
  const showChat = tab === "chat" && !alertsOpen;
  return (
    <AlertsContext.Provider value={{ unread: badge, open: openAlerts }}>
    <div className={`app${plain ? " plain" : ""}`}>
      {/* 정적 데모: 어느 화면에서든 설치 안내로 갈 수 있는 작은 줄을 맨 위에 둔다. */}
      {__STATIC_DEMO__ && (
        <a className="demo-link" href={DEMO_REPO_URL} target="_blank" rel="noopener noreferrer">
          <span className="tag blue">데모</span>{DEMO_INSTALL_LABEL}<Icon.chevron />
        </a>
      )}
      {fatal && <div className="err" style={{ margin: 12 }}>{fatal}</div>}
      <div className="view plain" hidden={!showChat} style={!showChat ? { display: "none" } : undefined}>
        <Chat state={state} sessionId={sessionId} setSessionId={setSessionId} draft={draft} setDraft={setDraft} outbox={outbox}
          onDataChanged={onDataChanged} refreshState={refreshState} openBoard={(id) => { setBoardId(id); setTab("boards"); }} />
      </div>
      {alertsOpen && <Alerts version={version} ask={ask} refreshState={refreshState} onBack={() => history.back()} />}
      {!alertsOpen && tab === "home" && <Data version={version} ask={ask} onChanged={onDataChanged} mode={state?.mode ?? "live"} />}
      {!alertsOpen && tab === "boards" && <Boards version={version} openId={boardId} setOpenId={setBoardId} ask={ask} />}
      {!alertsOpen && tab === "settings" && <Settings state={state} session={session} refreshState={refreshState} onThemeChanged={() => setThemeTick((n) => n + 1)} onLeft={() => void loadSession()} />}
      {/* 정적 데모는 홈 화면에 추가하라고 권하지 않는다. */}
      {!__STATIC_DEMO__ && <InstallSheet />}
      <nav className="nav" aria-label="주 메뉴">
        {TABS.map(([id, name, I]) => (
          <button key={id} aria-current={tab === id && !alertsOpen ? "page" : undefined} onClick={() => { setAlertsOpen(false); setTab(id); }}>
            <I />{name}
            {id === "home" && tab !== "home" && badge > 0 && !alertsOpen && <span className="badge">{badge}</span>}
            {id === "chat" && tab !== "chat" && (state?.unreadChats ?? 0) > 0 && <span className="badge">{state!.unreadChats}</span>}
          </button>
        ))}
      </nav>
    </div>
    </AlertsContext.Provider>
  );
}
