import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import { Icon, Switch } from "./ui.tsx";

type Notification = { id: string; title: string; body: string; created_at: string; read: number };
type Alert = { id: string; name: string; op: string; threshold: number; message: string; enabled: number; last_value: number | null; last_state: number };

const IDEAS = [
  "이번 달 식비가 50만원 넘으면 알려 줘",
  "통장 잔액이 100만원 아래로 내려가면 알려 줘",
  "이번 달 소비가 지난달 같은 기간보다 20% 넘게 많으면 알려 줘",
];

export function Alerts({ version, ask, refreshState, pending }: { version: number; ask: (prompt: string, sendNow?: boolean) => void; refreshState: () => void; pending?: ReactNode }) {
  const [notes, setNotes] = useState<Notification[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [n, a] = await Promise.all([api<Notification[]>("/notifications"), api<Alert[]>("/alerts")]);
      setNotes(n); setAlerts(a); setError("");
      if (n.some((x) => !x.read)) { await api("/notifications/read", { method: "POST" }); refreshState(); }
    } catch (e) { setError((e as Error).message); }
  }, [refreshState]);
  useEffect(() => { void load(); }, [load, version]);

  return (
    <div className="view">
      <header className="top">
        <h1>알림</h1>
        <button className="icon-btn" aria-label="새 알림 조건" onClick={() => ask("이런 조건일 때 알려 줘: ")}><Icon.plus /></button>
      </header>
      <div className="scroll">
        {error && <div className="err">{error}</div>}
        {pending}
        {notes.length > 0 && (
          <div className="card" style={{ paddingBlock: 6 }}>
            {notes.map((n) => (
              <div className="row" key={n.id} style={{ alignItems: "flex-start" }}>
                <div className="main">
                  <div className="title" style={{ whiteSpace: "normal" }}>{n.title}</div>
                  <div className="small" style={{ color: "var(--ink-2)", marginTop: 3, lineHeight: 1.45 }}>{n.body}</div>
                  <div className="sub">{new Date(n.created_at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</div>
                </div>
                {!n.read && <span className="dot on" style={{ marginTop: 8 }} aria-label="새 알림" />}
              </div>
            ))}
          </div>
        )}
        {!notes.length && <p className="muted small" style={{ padding: "12px 4px" }}>아직 울린 알림이 없습니다.</p>}

        <div className="section-title">알림 조건</div>
        {alerts.length > 0 ? (
          <div className="card" style={{ paddingBlock: 6 }}>
            {alerts.map((a) => (
              <div className="row" key={a.id}>
                <div className="main">
                  <div className="title">{a.name}</div>
                  <div className="sub">현재 {a.last_value == null ? "–" : Math.round(a.last_value).toLocaleString("ko-KR")} · 기준 {a.op} {a.threshold.toLocaleString("ko-KR")}{a.last_state ? " · 조건 충족 중" : ""}</div>
                </div>
                <Switch on={!!a.enabled} label={`${a.name} 켜기`} onChange={async (v) => { await api(`/alerts/${a.id}`, { method: "PATCH", body: { enabled: v } }); void load(); }} />
                <button className="icon-btn" aria-label={`${a.name} 삭제`} onClick={async () => { if (confirm(`"${a.name}" 알림을 삭제할까요?`)) { await api(`/alerts/${a.id}`, { method: "DELETE" }); void load(); } }}><Icon.trash /></button>
              </div>
            ))}
          </div>
        ) : <p className="muted small" style={{ padding: "0 4px 4px" }}>조건을 말로 설명하면 AI가 만들어 드려요. 데이터를 가져올 때마다 확인합니다.</p>}

        <div className="section-title">바로 만들기</div>
        <div className="suggest" style={{ marginTop: 0 }}>
          {IDEAS.map((t) => <button key={t} onClick={() => ask(t, true)}>{t}</button>)}
        </div>
      </div>
    </div>
  );
}
