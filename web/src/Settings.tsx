import { useCallback, useEffect, useState } from "react";
import { api, type AppState, type Autostart, type Device, type Endpoint, type PhoneStatus, type Run, type Session } from "./api.ts";
import { BellButton } from "./Bell.tsx";
import { ImportCard } from "./Import.tsx";
import { canPromptInstall, installOffered, installOrGuide, isStandalone, watchInstall } from "./install.ts";
import { DEMO_UNAVAILABLE } from "./static-demo/labels.ts";
import { getTheme, setTheme, type Theme } from "./theme.ts";
import { Avatar, Icon, QrCode, Sheet, Skeleton, Switch } from "./ui.tsx";

type Props = { state: AppState | null; session: Session; refreshState: () => void; onThemeChanged: () => void; onLeft: () => void };

export function Settings({ state, session, refreshState, onThemeChanged, onLeft }: Props) {
  const [copied, setCopied] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [msg, setMsg] = useState("");
  const [theme, setThemeState] = useState<Theme>(getTheme);
  if (!state) return <Skeleton title="설정" />;
  const s = state.settings;
  const collect = state.collect;
  const owner = session.role === "owner";
  const patch = async (body: Partial<AppState["settings"]>) => { await api("/settings", { method: "PATCH", body }); refreshState(); };
  const mcpUrl = state.externalMcp ? `${location.origin}${state.externalMcp.path}` : "";
  const collectLabel = collect.state === "running" ? "수집 중" : collect.configured ? "인증서 준비됨" : "인증서 없음";
  const pickTheme = (t: Theme) => { setTheme(t); setThemeState(t); onThemeChanged(); };

  return (
    <div className="view">
      <header className="top"><h1>설정</h1><BellButton /></header>
      <div className="scroll">
        <div className="card">
          <div className="card-title" style={{ paddingTop: 0 }}>화면</div>
          <div className="seg" role="group" aria-label="화면 테마">
            <button aria-pressed={theme === "system"} onClick={() => pickTheme("system")}>기기 설정</button>
            <button aria-pressed={theme === "light"} onClick={() => pickTheme("light")}>밝게</button>
            <button aria-pressed={theme === "dark"} onClick={() => pickTheme("dark")}>어둡게</button>
          </div>
        </div>

        <AppCard />
        {owner ? <PhoneCard /> : <ThisDevice session={session} onLeft={onLeft} />}
        {owner && state.mode === "live" && <AutostartCard />}

        <div className="card">
          <div className="card-title" style={{ paddingTop: 0 }}>자동 수집</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className={`dot${collect.configured && collect.state !== "error" ? " on" : ""}`} />
            <strong>{state.mode === "demo" ? "데모 모드" : collectLabel}</strong>
          </div>
          <p className="note" style={{ marginTop: 8 }}>
            {state.mode === "demo"
              ? "데모 모드는 가짜 데이터만 보여 주고 은행에는 접속하지 않습니다."
              : collect.state === "error"
                ? (collect.error ?? "마지막 수집에 실패했습니다. 다음 주기까지 다시 로그인하지 않습니다.")
                : collect.summary ?? "서버가 켜져 있으면 3시간마다 최근 3일을 겹쳐 수집합니다. 기관마다 로그인은 한 번입니다."}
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

        <section className="card" aria-label="금융기관 연결">
          <div className="card-title" style={{ paddingTop: 0 }}>금융기관 연결</div>
          <div className="row" style={{ paddingTop: 2 }}>
            <Avatar name="IBK기업은행" icon={<Icon.bank />} tone="blue" />
            <div className="main"><div className="title">IBK기업은행</div><div className="sub">공동인증서 · 오픈뱅킹 연결 계좌</div></div>
          </div>
          <p className="note">
            개인 공동인증서로 기업은행과 오픈뱅킹에 연결된 계좌를 읽습니다. 인증서는 이 컴퓨터의 <code>~/.open-toss/ibk-npki</code>에 두고, 비밀번호는 운영체제의 비밀 보관소(macOS 키체인, Windows 자격 보호)에 둡니다. 터미널에서 <code>npm run secret -- set ibk-cert</code>로 넣습니다.
          </p>
          {collect.passwordSource === "file" && (
            <p className="note-line">
              인증서 비밀번호가 아직 평문 파일(<code>ibk-cert.json</code>)에 있습니다. 터미널에서 <code>npm run secret -- migrate ibk-cert</code>를 실행하면 비밀 보관소로 옮기고 파일을 지웁니다.
            </p>
          )}
          <div className="row">
            <Avatar name="현대카드" icon={<Icon.card />} tone="blue" />
            <div className="main"><div className="title">현대카드</div><div className="sub">같은 공동인증서 · 승인 내역</div></div>
          </div>
          <p className="note">
            같은 인증서로 현대카드 승인 내역도 읽습니다. 카드번호는 끝 네 자리만 보관하고, 승인 금액은 현금 잔액에 넣지 않습니다. 은행의 카드 결제대금 출금은 이체로 분류하면 소비가 두 번 잡히지 않습니다.
          </p>
          <details className="ibk-certificate">
            <summary>공동인증서 등록 · 로그인</summary>
            <p className="note">
              다른 기관에서 발급한 공동인증서는 IBK 인증센터의 ‘타행/타기관인증서등록’에서 등록하세요.
              이미 등록한 인증서는 로그인 화면에서 사용할 수 있습니다.
            </p>
            <div>
              <a className="btn small weak" href="https://mybank.ibk.co.kr/uib/jsp/guest/cer/cer00/cer0000/CCER000000_i.jsp?APLY_EFNC_MENU_ID=P1400000003&amp;SCRE_ID=CCER000000_i&amp;MENU_DIV=GNB"
                target="_blank" rel="noopener noreferrer">IBK 인증센터 열기 ↗</a>
              <a className="btn small" href="https://mybank.ibk.co.kr/uib/jsp/guest/main/p_certi_one_login.jsp?chkMenuId=Y"
                target="_blank" rel="noopener noreferrer">IBK 로그인 열기 ↗</a>
            </div>
          </details>
        </section>

        <ImportCard />

        <div className="card">
          <div className="card-title" style={{ paddingTop: 0 }}>AI 구독</div>
          <div className="seg" role="group" aria-label="기본 AI 엔진">
            <button aria-pressed={s.engine === "claude"} onClick={() => void patch({ engine: "claude" })}>Claude</button>
            <button aria-pressed={s.engine === "codex"} onClick={() => void patch({ engine: "codex" })}>Codex (ChatGPT)</button>
          </div>
          <p className="note" style={{ marginTop: 12 }}>
            open-toss를 켠 컴퓨터에 로그인된 {s.engine === "claude" ? "Claude Code" : "Codex CLI"} 구독을 그대로 씁니다. API 키는 필요 없습니다.
            로그인이 안 되어 있으면 터미널에서 <code>{s.engine === "claude" ? "claude" : "codex login"}</code>을 실행하세요.
          </p>
          <label className="field"><span>모델 (비우면 기본값)</span>
            <input className="input" placeholder="기본 모델" defaultValue={s.engine === "claude" ? s.claudeModel : s.codexModel} key={s.engine}
              onBlur={(e) => void patch(s.engine === "claude" ? { claudeModel: e.target.value } : { codexModel: e.target.value })} />
          </label>
        </div>

        <div className="card">
          <div className="card-title" style={{ paddingTop: 0 }}>에이전트가 알아서 하는 일</div>
          <div className="row" style={{ paddingTop: 2 }}>
            <div className="main">
              <div className="title" style={{ whiteSpace: "normal" }}>수집한 거래 자동 분류와 발견</div>
              <div className="sub" style={{ whiteSpace: "normal", lineHeight: 1.45 }}>새 거래가 들어오면 묻지 않고 분류하고, 일주일에 한 번까지 홈의 발견을 새로 찾습니다. 거래 내용이 AI로 전송돼요. 분류 작업은 분류 도구만, 발견 작업은 조회와 발견 올리기만 쓸 수 있어요.</div>
            </div>
            <Switch on={s.autoClassify} label="수집한 거래 자동 분류와 발견" onChange={(v) => void patch({ autoClassify: v })} />
          </div>
          <div className="row">
            <div className="main">
              <div className="title" style={{ whiteSpace: "normal" }}>한도에 걸리면 다른 AI로 이어 가기</div>
              <div className="sub" style={{ whiteSpace: "normal", lineHeight: 1.45 }}>고른 AI가 구독 사용량 한도에 걸리면 다른 쪽으로 넘겨 답을 마칩니다. 넘긴 이유는 대화에 적어 둬요.</div>
            </div>
            <Switch on={s.engineFailover} label="한도에 걸리면 다른 AI로 이어 가기" onChange={(v) => void patch({ engineFailover: v })} />
          </div>
          <div className="row">
            <div className="main">
              <div className="title" style={{ whiteSpace: "normal" }}>웹에서 찾아보기</div>
              <div className="sub" style={{ whiteSpace: "normal", lineHeight: 1.45 }}>
                {s.webResearchLocked ? "환경 변수로 꺼 두었습니다. " : ""}금리·상품을 물으면 이 컴퓨터의 Chrome으로 네이버·구글에서 찾아보고, 집값을 물으면 국토교통부 실거래가를 조회합니다. 검색어와 조회하는 지역은 그 사이트로 나갑니다.
              </div>
            </div>
            {/* 환경 변수(OPEN_TOSS_WEB=off)로 꺼 둔 동안에는 설정과 상관없이 꺼져 있고, 화면에서 켤 수 없다. */}
            <Switch on={s.webResearch && !s.webResearchLocked} disabled={s.webResearchLocked} label="웹에서 찾아보기" onChange={(v) => void patch({ webResearch: v })} />
          </div>
          <Activity />
        </div>

        {__STATIC_DEMO__ && (
          <div className="card">
            <div className="card-title" style={{ paddingTop: 0 }}>다른 AI에서 쓰기 (MCP)</div>
            <p className="note">ChatGPT, Claude 앱 등 MCP를 지원하는 AI에 주소 하나를 커넥터로 추가하면 같은 도구를 쓸 수 있습니다. {DEMO_UNAVAILABLE}</p>
          </div>
        )}
        {state.externalMcp && (
          <div className="card">
            <div className="card-title" style={{ paddingTop: 0 }}>다른 AI에서 쓰기 (MCP)</div>
            <p className="note">ChatGPT, Claude 앱 등 MCP를 지원하는 AI에 아래 주소를 커넥터로 추가하면 같은 도구 {state.externalMcp.toolCount}개를 쓸 수 있습니다. 주소에 접속 토큰이 들어 있으니 공유하지 마세요.</p>
            <div className="codebox mono" style={{ marginTop: 12 }}>{mcpUrl}</div>
            <button className="btn small" style={{ marginTop: 10 }} onClick={async () => { await navigator.clipboard.writeText(mcpUrl); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "복사했어요" : "주소 복사"}</button>
            <div className="row" style={{ marginTop: 12, paddingBottom: 0, borderTop: "1px solid var(--line)" }}>
              <div className="main">
                <div className="title" style={{ whiteSpace: "normal" }}>외부 AI에 기록 허용</div>
                <div className="sub" style={{ whiteSpace: "normal", lineHeight: 1.45 }}>끄면 조회와 시뮬레이션만 열립니다. 송금이나 주문은 어느 쪽이든 실행하지 않습니다.</div>
              </div>
              <Switch on={s.externalMcpWrite} label="외부 AI에 기록 허용" onChange={(v) => void patch({ externalMcpWrite: v })} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const RUN_STATUS: Record<Run["status"], string> = { pending: "대기", running: "진행 중", completed: "완료", failed: "실패", interrupted: "끊김", stopped: "중단", skipped: "건너뜀" };
const RUN_TRIGGER: Record<string, string> = { user: "채팅", queue: "채팅", resume: "채팅", failover: "AI 전환", event: "수집 후", schedule: "예약", manual: "직접 실행" };

/** 에이전트가 최근에 한 일. 사용자 없이 돈 작업과 실패한 이유를 여기서 본다. */
function Activity() {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const load = () => void api<Run[]>("/runs").then(setRuns).catch(() => {});
  return (
    <details className="ibk-certificate" onToggle={(e) => { if (e.currentTarget.open) load(); }}>
      <summary>최근 활동</summary>
      {runs && !runs.length && <p className="note">아직 기록이 없습니다.</p>}
      {runs?.map((r) => (
        <div className="run-row" key={r.id}>
          <span className={`tag${r.status === "failed" || r.status === "interrupted" ? " pending" : r.status === "running" ? " blue" : ""}`}>{RUN_STATUS[r.status]}</span>
          <span className="what">
            <div>{r.title}</div>
            <div className="small muted">
              {RUN_TRIGGER[r.trigger] ?? r.trigger}{r.engine ? ` · ${r.engine === "claude" ? "Claude" : "Codex"}` : ""}{r.toolCalls ? ` · 도구 ${r.toolCalls}번` : ""} · {when(r.createdAt)}
            </div>
            {(r.error || (r.kind === "job" && r.summary)) && <div className="small muted" style={{ whiteSpace: "normal" }}>{r.error ?? r.summary}</div>}
          </span>
        </div>
      ))}
    </details>
  );
}

/** 주인 화면: 컴퓨터에 로그인하면 서버가 저절로 켜지게 한다. */
function AutostartCard() {
  const [auto, setAuto] = useState<Autostart | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api<Autostart>("/autostart").then(setAuto).catch(() => {}); }, []);
  if (!auto?.supported) return null;
  return (
    <div className="card">
      <div className="row" style={{ padding: 0 }}>
        <div className="main">
          <div className="title" style={{ whiteSpace: "normal" }}>로그인하면 자동 실행</div>
          <div className="sub" style={{ whiteSpace: "normal", lineHeight: 1.45 }}>
            {auto.managed ? "지금 자동 실행으로 켜져 있어요. " : ""}이 컴퓨터에 로그인하면 open-toss가 저절로 켜집니다. 폰에서 늘 쓰려면 켜 두세요. 바꾼 설정은 다음 로그인부터 적용돼요.
          </div>
        </div>
        <Switch on={auto.enabled} label="로그인하면 자동 실행" onChange={async (enabled) => {
          setError("");
          try { setAuto(await api<Autostart>("/autostart", { method: "PATCH", body: { enabled } })); } catch (e) { setError((e as Error).message); }
        }} />
      </div>
      {error && <div className="err" style={{ marginTop: 12 }}>{error}</div>}
    </div>
  );
}

/** 홈 화면에 추가. 바로 설치할 수 있으면 브라우저의 설치 창을, 아니면 누르는 순서를 보여 준다. */
function AppCard() {
  const [, refresh] = useState(0);
  useEffect(() => watchInstall(() => refresh((n) => n + 1)), []);
  if (!installOffered()) return null;
  // 설치가 안 될 때 어디서 막혔는지 이 줄로 알 수 있다.
  const checks = [
    window.isSecureContext ? "HTTPS 연결" : "HTTPS 아님(바로 설치 불가)",
    !("serviceWorker" in navigator) ? "서비스 워커 미지원" : navigator.serviceWorker.controller ? "화면 보관 켜짐" : "화면 보관 준비 중",
    canPromptInstall() ? "바로 설치 가능" : "브라우저의 설치 신호 아직 없음",
  ];
  return (
    <div className="card">
      <button className="row" style={{ textAlign: "left", paddingBlock: 2 }} onClick={() => void installOrGuide()}>
        <Avatar name="앱" icon={<Icon.install />} tone="blue" />
        <div className="main">
          <div className="title">홈 화면에 추가</div>
          <div className="sub" style={{ whiteSpace: "normal" }}>앱처럼 한 번에 열고 화면을 넓게 써요</div>
        </div>
        <span className="chev"><Icon.chevron /></span>
      </button>
      <p className="note" style={{ marginTop: 10 }}>{checks.join(" · ")}</p>
    </div>
  );
}

const KIND_LABEL: Record<Endpoint["kind"], string> = { "tailscale-https": "Tailscale · HTTPS", tailscale: "Tailscale", lan: "같은 Wi-Fi (암호화 없음)" };
const SOURCE_LABEL: Record<NonNullable<Device["lastSource"]>, string> = { tailnet: "Tailscale", private: "같은 Wi-Fi", loopback: "이 컴퓨터", public: "인터넷" };
const when = (iso: string) => new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 주인 화면: 폰 연결 코드 만들기와 연결된 기기 관리. */
function PhoneCard() {
  const [phone, setPhone] = useState<PhoneStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => api<PhoneStatus>("/phone").then(setPhone).catch((e) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  const act = async (path: string, init: { method?: string; body?: unknown }) => {
    setError("");
    try { setPhone(await api<PhoneStatus>(path, init)); return true; } catch (e) { setError((e as Error).message); return false; }
  };
  if (!phone) return <div className="card"><div className="card-title" style={{ padding: 0 }}>폰에서 쓰기</div>{error && <div className="err" style={{ marginTop: 12 }}>{error}</div>}</div>;

  const secure = phone.endpoints.some((e) => e.secure);
  const status = !phone.access ? "꺼져 있어요. 지금은 이 컴퓨터에서만 열립니다."
    : phone.endpoints.length ? `${KIND_LABEL[phone.endpoints[0].kind]} 주소로 연결할 수 있어요.`
      : "Tailscale 주소를 찾지 못했어요.";
  return (
    <div className="card">
      <div className="card-title" style={{ paddingTop: 0 }}>폰에서 쓰기</div>
      <div className="row" style={{ paddingTop: 2 }}>
        <Avatar name="폰" icon={<Icon.phone />} tone={phone.access && phone.endpoints.length ? "green" : "blue"} />
        <div className="main"><div className="title">아이폰 · 안드로이드</div><div className="sub" style={{ whiteSpace: "normal" }}>{status}</div></div>
        {/* 정적 데모에는 연결할 컴퓨터가 없다. 코드 화면을 열지 않고 안내만 보여 준다. */}
        <button className="btn small weak" onClick={async () => { const made = await act("/phone/offer", { body: {} }); if (made || !__STATIC_DEMO__) setOpen(true); }}>폰 연결하기</button>
      </div>
      {!phone.tailscale && !phone.hostPinned && (
        <p className="note" style={{ marginTop: 4 }}>이 컴퓨터와 폰에 Tailscale을 설치하고 같은 계정으로 로그인해 주세요. 폰은 Tailscale을 거쳐서만 이 컴퓨터에 닿습니다.</p>
      )}
      {phone.access && phone.endpoints.length > 0 && !secure && (
        <p className="note" style={{ marginTop: 4 }}>
          지금 주소는 http라서 안드로이드에서는 바로가기로만 추가됩니다. 이 컴퓨터에서 <code>tailscale serve --bg {location.port || "8787"}</code>를 실행하면 https 주소가 생겨 정식 앱으로 설치할 수 있어요.
        </p>
      )}
      {error && <div className="err" style={{ marginTop: 12 }}>{error}</div>}

      {phone.devices.length > 0 && <div style={{ marginTop: 10, paddingTop: 6, borderTop: "1px solid var(--line)" }}>
        {phone.devices.map((d) => (
          <div className="row" key={d.id}>
            <Avatar name={d.name} icon={<Icon.phone />} tone="teal" />
            <div className="main">
              <div className="title">{d.name}</div>
              <div className="sub">{d.lastSeenAt ? `마지막 접속 ${when(d.lastSeenAt)}` : "아직 접속 없음"}{d.lastSource ? ` · ${SOURCE_LABEL[d.lastSource]}` : ""}</div>
            </div>
            <button className="btn small" onClick={() => {
              const name = prompt("기기 이름", d.name)?.trim();
              if (name && name !== d.name) void act(`/devices/${d.id}`, { method: "PATCH", body: { name } });
            }}>이름</button>
            <button className="btn small" onClick={() => { if (confirm(`"${d.name}" 연결을 끊을까요? 이 기기는 바로 접속할 수 없게 됩니다.`)) void act(`/devices/${d.id}`, { method: "DELETE" }); }}>끊기</button>
          </div>
        ))}
      </div>}

      {phone.access && !phone.hostPinned && (
        <div className="row" style={{ marginTop: 4, paddingBottom: 0, borderTop: "1px solid var(--line)" }}>
          <div className="main">
            <div className="title" style={{ whiteSpace: "normal" }}>폰 접속 받기</div>
            <div className="sub" style={{ whiteSpace: "normal", lineHeight: 1.45 }}>끄면 이 컴퓨터 안에서만 열립니다. 연결해 둔 기기는 다시 켤 때까지 접속하지 못해요.</div>
          </div>
          <Switch on={phone.access} label="폰 접속 받기" onChange={(v) => void act("/phone", { method: "PATCH", body: { access: v } })} />
        </div>
      )}

      {open && <PairSheet phone={phone} setPhone={setPhone} onClose={() => { setOpen(false); void load(); }} />}
    </div>
  );
}

/** 연결 코드와 QR. 폰이 코드를 쓰면 코드가 사라지고 기기 목록에 올라온다. */
function PairSheet({ phone, setPhone, onClose }: { phone: PhoneStatus; setPhone: (p: PhoneStatus) => void; onClose: () => void }) {
  const [pick, setPick] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  const [startCount] = useState(phone.devices.length);
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      void api<PhoneStatus>("/phone").then(setPhone).catch(() => {});
    }, 2000);
    return () => clearInterval(t);
  }, [setPhone]);

  const offer = phone.offer;
  const joined = phone.devices.length > startCount ? phone.devices.at(-1) : null;
  const link = offer?.links[Math.min(pick, offer.links.length - 1)];
  const left = offer ? Math.max(0, Math.floor((offer.expiresAt - now) / 1000)) : 0;
  const renew = async () => setPhone(await api<PhoneStatus>("/phone/offer", { body: { fresh: true } }));

  return (
    <Sheet title="폰 연결하기" onClose={onClose}>{(close) => <>
      {joined ? (
        <div className="empty" style={{ padding: "24px 8px 8px" }}>
          <h3>{joined.name} 연결됐어요</h3>
          이제 폰에서 open-toss를 쓸 수 있어요. 폰 브라우저 메뉴의 ‘홈 화면에 추가’로 앱처럼 꺼내 쓰세요.
          <div><button className="btn primary block" onClick={close}>확인</button></div>
        </div>
      ) : !offer ? (
        <div className="empty" style={{ padding: "24px 8px 8px" }}>
          <h3>코드 시간이 지났어요</h3>
          <div><button className="btn primary block" onClick={() => void renew()}>새 코드 만들기</button></div>
        </div>
      ) : !link ? (
        <p className="note" style={{ padding: "8px 0 4px" }}>폰에 알려 줄 주소가 없습니다. 이 컴퓨터에서 Tailscale을 켠 뒤 다시 열어 주세요. 폰에도 Tailscale이 켜져 있어야 합니다.</p>
      ) : (
        <>
          <p className="note">폰에서 Tailscale을 켜고 카메라로 QR을 찍으세요. 이미 앱을 열어 뒀다면 아래 코드를 입력해도 됩니다.</p>
          <QrCode rows={link.qr} label="폰 연결 QR 코드" />
          <div className="mono" style={{ textAlign: "center", fontSize: 22, fontWeight: 700, letterSpacing: "0.08em", marginTop: 16 }}>{offer.code}</div>
          <p className="small muted" style={{ textAlign: "center", marginTop: 6 }}>{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} 남음 · 한 번만 쓸 수 있어요</p>

          {offer.links.length > 1 && <div style={{ marginTop: 18 }}>
            {offer.links.map((l, i) => (
              <button className="addr" key={l.url} aria-pressed={i === pick} onClick={() => setPick(i)}>
                <span className="main">
                  <strong style={{ fontSize: 14 }}>{KIND_LABEL[l.kind]}{i === 0 ? " · 권장" : ""}</strong>
                  <span className="url mono muted" style={{ display: "block", marginTop: 2 }}>{l.url}</span>
                </span>
              </button>
            ))}
          </div>}
          {offer.links.length === 1 && <div className="codebox mono" style={{ marginTop: 18, textAlign: "center" }}>{link.url}</div>}

          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button className="btn small" style={{ flex: 1 }} onClick={async () => { await navigator.clipboard.writeText(link.link); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "복사했어요" : "연결 주소 복사"}</button>
            <button className="btn small" style={{ flex: 1 }} onClick={() => void renew()}>새 코드</button>
          </div>
          <p className="note" style={{ marginTop: 16 }}>
            연결한 뒤 <strong>아이폰</strong>은 Safari의 공유 → ‘홈 화면에 추가’, <strong>안드로이드</strong>는 Chrome 메뉴 → ‘홈 화면에 추가’(또는 ‘앱 설치’)를 누르면 앱처럼 열립니다.
            홈 화면 앱이 다시 연결을 물으면 여기서 새 코드를 만들어 입력하세요.
          </p>
        </>
      )}
    </>}</Sheet>
  );
}

/** 연결된 폰에서 보는 화면: 이 기기의 상태와 연결 끊기. */
function ThisDevice({ session, onLeft }: { session: Session; onLeft: () => void }) {
  const standalone = isStandalone();
  return (
    <div className="card">
      <div className="card-title" style={{ paddingTop: 0 }}>이 기기</div>
      <div className="row" style={{ paddingTop: 2 }}>
        <Avatar name="폰" icon={<Icon.phone />} tone="green" />
        <div className="main">
          <div className="title">{session.device?.name ?? "연결된 기기"}</div>
          <div className="sub">{standalone ? "홈 화면 앱으로 실행 중" : "연결됨"}{window.isSecureContext ? " · HTTPS" : ""}</div>
        </div>
        <button className="btn small" onClick={async () => {
          if (!confirm("이 기기의 연결을 끊을까요? 다시 쓰려면 컴퓨터에서 새 연결 코드를 만들어야 합니다.")) return;
          await api("/session/leave", { method: "POST" });
          onLeft();
        }}>연결 끊기</button>
      </div>
      <p className="note" style={{ marginTop: 8 }}>다른 기기를 연결하거나 끊는 일은 open-toss를 켠 컴퓨터의 설정에서 합니다.</p>
    </div>
  );
}
