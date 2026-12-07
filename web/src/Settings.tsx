import { useState } from "react";
import { api, type AppState } from "./api.ts";
import { Switch } from "./ui.tsx";

export function Settings({ state, refreshState }: { state: AppState | null; refreshState: () => void }) {
  const [copied, setCopied] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [msg, setMsg] = useState("");
  if (!state) return <div className="view" />;
  const s = state.settings;
  const collect = state.collect;
  const patch = async (body: Partial<AppState["settings"]>) => { await api("/settings", { method: "PATCH", body }); refreshState(); };
  const mcpUrl = `${location.origin}${state.externalMcp.path}`;
  const collectLabel = collect.state === "running" ? "수집 중" : collect.configured ? "인증서 준비됨" : "인증서 없음";

  return (
    <div className="view">
      <header className="top"><h1>설정</h1></header>
      <div className="scroll">
        <div className="section-title" style={{ marginTop: 6 }}>기업은행 수집</div>
        <div className="card">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className={`dot${collect.configured && collect.state !== "error" ? " on" : ""}`} />
            <strong>{state.mode === "demo" ? "데모 모드" : collectLabel}</strong>
          </div>
          <p className="small muted" style={{ marginTop: 8, lineHeight: 1.5 }}>
            {state.mode === "demo"
              ? "데모 모드는 가짜 데이터만 보여 주고 은행에는 접속하지 않습니다."
              : collect.state === "error"
                ? (collect.error ?? "마지막 수집에 실패했습니다. 다음 주기까지 다시 로그인하지 않습니다.")
                : collect.summary ?? "서버가 켜져 있으면 3시간마다 최근 3일을 겹쳐 수집합니다. 한 번에 로그인은 한 번입니다."}
          </p>
          {state.mode === "live" && (
            <button className="btn small" style={{ marginTop: 14 }} disabled={collecting || collect.state === "running"} onClick={async () => {
              setCollecting(true); setMsg("");
              try {
                const res = await api<{ started: boolean }>("/collect", { method: "POST" });
                setMsg(res.started ? "수집을 시작했습니다." : "이미 수집이 진행 중입니다.");
              } catch (e) { setMsg((e as Error).message); }
              setCollecting(false); refreshState();
            }}>{collect.state === "running" ? "수집 중…" : "지금 수집"}</button>
          )}
          {msg && <p className="small" style={{ marginTop: 10, color: "var(--ink-2)" }}>{msg}</p>}
        </div>

        <div className="section-title">금융기관 연결</div>
        <section className="card" aria-label="IBK기업은행">
          <strong>IBK기업은행</strong>
          <p className="small muted" style={{ marginTop: 8, lineHeight: 1.5 }}>
            개인 공동인증서로 기업은행과 오픈뱅킹에 연결된 계좌를 읽습니다. 인증서는 이 컴퓨터의 <code>~/.open-toss/ibk-npki</code>에 두고, 비밀번호는 <code>~/.open-toss/ibk-cert.json</code>에 둡니다. 파일은 소유자만 읽을 수 있어야 합니다.
          </p>
          <details className="ibk-certificate">
            <summary>공동인증서 등록 · 로그인</summary>
            <p className="small muted">
              다른 기관에서 발급한 공동인증서는 IBK 인증센터의 ‘타행/타기관인증서등록’에서 등록하세요.
              이미 등록한 인증서는 로그인 화면에서 사용할 수 있습니다.
            </p>
            <div>
              <a className="btn small primary" href="https://mybank.ibk.co.kr/uib/jsp/guest/cer/cer00/cer0000/CCER000000_i.jsp?APLY_EFNC_MENU_ID=P1400000003&amp;SCRE_ID=CCER000000_i&amp;MENU_DIV=GNB"
                target="_blank" rel="noopener noreferrer">IBK 인증센터 열기 ↗</a>
              <a className="btn small" href="https://mybank.ibk.co.kr/uib/jsp/guest/main/p_certi_one_login.jsp?chkMenuId=Y"
                target="_blank" rel="noopener noreferrer">IBK 로그인 열기 ↗</a>
            </div>
          </details>
        </section>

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

        <div className="section-title">다른 AI에서 쓰기 (MCP)</div>
        <div className="card">
          <p className="small" style={{ lineHeight: 1.5, color: "var(--ink-2)" }}>ChatGPT, Claude 앱 등 MCP를 지원하는 AI에 아래 주소를 커넥터로 추가하면 같은 도구 {state.externalMcp.toolCount}개를 쓸 수 있습니다. 주소에 접속 토큰이 들어 있으니 공유하지 마세요.</p>
          <div className="codebox mono" style={{ marginTop: 10 }}>{mcpUrl}</div>
          <button className="btn small" style={{ marginTop: 10 }} onClick={async () => { await navigator.clipboard.writeText(mcpUrl); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "복사했어요" : "주소 복사"}</button>
          <div className="row" style={{ marginTop: 8, borderTop: "1px solid var(--line)" }}>
            <div className="main">
              <div className="title" style={{ whiteSpace: "normal" }}>외부 AI에 기록 허용</div>
              <div className="small muted" style={{ marginTop: 3, lineHeight: 1.45 }}>끄면 조회와 시뮬레이션만 열립니다. 송금이나 주문은 어느 쪽이든 실행하지 않습니다.</div>
            </div>
            <Switch on={s.externalMcpWrite} label="외부 AI에 기록 허용" onChange={(v) => void patch({ externalMcpWrite: v })} />
          </div>
        </div>
      </div>
    </div>
  );
}
