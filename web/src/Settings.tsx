import { useState } from "react";
import { api, type AppState } from "./api.ts";
import { Switch } from "./ui.tsx";

export function Settings({ state, refreshState }: { state: AppState | null; refreshState: () => void }) {
  const [pair, setPair] = useState({ host: "", pairPort: "", code: "", port: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [copied, setCopied] = useState(false);
  if (!state) return <div className="view" />;
  const s = state.settings;
  const patch = async (body: Partial<AppState["settings"]>) => { await api("/settings", { method: "PATCH", body }); refreshState(); };
  const mcpUrl = `${location.origin}${state.externalMcp.path}`;

  return (
    <div className="view">
      <header className="top"><h1>설정</h1></header>
      <div className="scroll">
        <div className="section-title" style={{ marginTop: 6 }}>폰</div>
        <div className="card">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className={`dot${state.device.connected ? " on" : ""}`} />
            <strong>{state.device.connected ? state.device.model ?? "연결됨" : "연결 안 됨"}</strong>
          </div>
          {state.mode === "mock" && <p className="small muted" style={{ marginTop: 8, lineHeight: 1.5 }}>데모 모드입니다. 실제 폰을 쓰려면 서버를 <code>npm start</code>로 다시 켜세요.</p>}
          {state.device.detail && <p className="small" style={{ marginTop: 8, lineHeight: 1.5, color: "var(--ink-2)" }}>{state.device.detail}</p>}
          {state.device.connected && state.device.tossInstalled === false && <div className="err" style={{ marginTop: 10 }}>이 폰에 토스 앱이 설치되어 있지 않습니다.</div>}

          {state.mode === "adb" && !state.device.connected && (
            <>
              <p className="small muted" style={{ marginTop: 14, lineHeight: 1.6 }}>
                <strong style={{ color: "var(--ink)" }}>USB</strong>: 폰의 개발자 옵션에서 USB 디버깅을 켜고 케이블로 연결한 뒤, 폰에 뜨는 허용 창에서 허용을 누르세요.<br />
                <strong style={{ color: "var(--ink)" }}>무선</strong>: 개발자 옵션 › 무선 디버깅 › "페어링 코드로 기기 페어링"에 나온 값을 아래에 넣으세요.
              </p>
              <label className="field"><span>폰 IP 주소</span><input className="input" inputMode="decimal" placeholder="192.168.0.12" value={pair.host} onChange={(e) => setPair({ ...pair, host: e.target.value })} /></label>
              <div style={{ display: "flex", gap: 8 }}>
                <label className="field" style={{ flex: 1 }}><span>페어링 포트</span><input className="input" inputMode="numeric" value={pair.pairPort} onChange={(e) => setPair({ ...pair, pairPort: e.target.value })} /></label>
                <label className="field" style={{ flex: 1 }}><span>페어링 코드</span><input className="input" inputMode="numeric" value={pair.code} onChange={(e) => setPair({ ...pair, code: e.target.value })} /></label>
              </div>
              <label className="field"><span>연결 포트 (무선 디버깅 화면의 IP 주소 및 포트)</span><input className="input" inputMode="numeric" value={pair.port} onChange={(e) => setPair({ ...pair, port: e.target.value })} /></label>
              <button className="btn primary block" style={{ marginTop: 14 }} disabled={busy || !pair.host || !pair.port} onClick={async () => {
                setBusy(true); setMsg("");
                try { setMsg((await api<{ output: string }>("/device/pair", { body: pair })).output || "연결을 시도했습니다."); }
                catch (e) { setMsg((e as Error).message); }
                setBusy(false); refreshState();
              }}>{busy ? "연결 중…" : "연결하기"}</button>
              {msg && <p className="small" style={{ marginTop: 10, color: "var(--ink-2)", whiteSpace: "pre-wrap" }}>{msg}</p>}
            </>
          )}
          <button className="btn small" style={{ marginTop: 14 }} onClick={refreshState}>상태 새로 확인</button>
        </div>

        <div className="section-title">AI 구독</div>
        <div className="card">
          <div className="seg" role="group" aria-label="기본 AI 엔진">
            <button aria-pressed={s.engine === "claude"} onClick={() => void patch({ engine: "claude" })}>Claude</button>
            <button aria-pressed={s.engine === "codex"} onClick={() => void patch({ engine: "codex" })}>Codex (ChatGPT)</button>
          </div>
          <p className="small muted" style={{ marginTop: 10, lineHeight: 1.5 }}>
            이 컴퓨터에 로그인된 {s.engine === "claude" ? "Claude Code" : "Codex CLI"} 구독을 그대로 씁니다. API 키는 필요 없습니다.
            로그인이 안 되어 있으면 터미널에서 <code>{s.engine === "claude" ? "claude" : "codex login"}</code>을 실행하세요.
          </p>
          <label className="field"><span>모델 (비우면 기본값)</span>
            <input className="input" placeholder="기본 모델" defaultValue={s.engine === "claude" ? s.claudeModel : s.codexModel} key={s.engine}
              onBlur={(e) => void patch(s.engine === "claude" ? { claudeModel: e.target.value } : { codexModel: e.target.value })} />
          </label>
        </div>

        <div className="section-title">안전</div>
        <div className="card" style={{ paddingBlock: 6 }}>
          <div className="row">
            <div className="main">
              <div className="title" style={{ whiteSpace: "normal" }}>화면 인식 모드에서 탭 허용</div>
              <div className="small muted" style={{ marginTop: 3, lineHeight: 1.45 }}>화면 구조를 읽을 수 없는 화면에서는 무엇을 누르는지 확인할 수 없어 기본으로 막습니다. 켜면 승인 없이도 좌표로 누를 수 있습니다.</div>
            </div>
            <Switch on={s.allowBlindTaps} label="화면 인식 모드에서 탭 허용" onChange={(v) => void patch({ allowBlindTaps: v })} />
          </div>
        </div>
        <p className="small muted" style={{ padding: "10px 4px 0", lineHeight: 1.5 }}>
          송금·주문 같은 실행은 항상 앱에서 승인한 뒤에만 진행되고, 비밀번호·생체 인증은 에이전트가 입력하지 않습니다.
        </p>

        <div className="section-title">다른 AI에서 쓰기 (MCP)</div>
        <div className="card">
          <p className="small" style={{ lineHeight: 1.5, color: "var(--ink-2)" }}>ChatGPT, Claude 앱 등 MCP를 지원하는 AI에 아래 주소를 커넥터로 추가하면 같은 도구 {state.externalMcp.toolCount}개를 쓸 수 있습니다. 주소에 접속 토큰이 들어 있으니 공유하지 마세요.</p>
          <div className="codebox mono" style={{ marginTop: 10 }}>{mcpUrl}</div>
          <button className="btn small" style={{ marginTop: 10 }} onClick={async () => { await navigator.clipboard.writeText(mcpUrl); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "복사했어요" : "주소 복사"}</button>
          <div className="row" style={{ marginTop: 8, borderTop: "1px solid var(--line)" }}>
            <div className="main">
              <div className="title" style={{ whiteSpace: "normal" }}>외부 AI에 쓰기·폰 조작 허용</div>
              <div className="small muted" style={{ marginTop: 3, lineHeight: 1.45 }}>끄면 조회와 시뮬레이션만 열립니다. 켜도 실행은 이 앱에서 승인해야 합니다.</div>
            </div>
            <Switch on={s.externalMcpWrite} label="외부 AI에 쓰기와 폰 조작 허용" onChange={(v) => void patch({ externalMcpWrite: v })} />
          </div>
        </div>
      </div>
    </div>
  );
}
