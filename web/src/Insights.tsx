import { useEffect, useMemo, useRef, useState } from "react";
import { insightKey, type Insight, type InsightChart, type InsightReport } from "../../src/core/insights.ts";
import { api, won, wonShort } from "./api.ts";
import { ImportCard } from "./Import.tsx";
import { Icon, reducedMotion, roundedTop, Sheet, useDragScroll, useLeaving } from "./ui.tsx";

export type { InsightReport } from "../../src/core/insights.ts";

// 어느 발견을 이미 봤는지와 첫 분석 화면을 봤는지는 기기마다 기억한다 (없어도 화면은 그대로 돈다).
const SEEN = "ot.insights.seen", FIRST = "ot.insights.first";
const readSeen = (): string[] => { try { return JSON.parse(localStorage.getItem(SEEN) ?? "[]") as string[]; } catch { return []; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* 저장할 수 없는 브라우저 */ } };
const aiRunning = (report: InsightReport | null) => report?.ai?.state === "running";
/** 첫 분석 화면을 띄울 때인지: 아직 본 적이 없고, 발견이 있거나 AI가 지금 찾고 있을 때. */
export const firstAnalysisDue = (report: InsightReport | null) => {
  try { return !!report && (report.insights.length > 0 || aiRunning(report)) && !localStorage.getItem(FIRST); } catch { return false; }
};

/** 발견을 받아 온다. 데이터가 바뀔 때(version)마다 다시 받고, AI가 찾는 동안에는 끝날 때까지 몇 초마다 다시 물어본다. */
export function useInsights(version: number): { report: InsightReport | null; reload: () => void } {
  const [report, setReport] = useState<InsightReport | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => { api<InsightReport>("/insights").then(setReport).catch(() => setReport(null)); }, [version, tick]);
  useEffect(() => {
    if (!aiRunning(report)) return;
    const timer = setTimeout(() => setTick((n) => n + 1), 4_000);
    return () => clearTimeout(timer);
  }, [report]);
  return { report, reload: () => setTick((n) => n + 1) };
}

const period = (r: InsightReport) => (r.days >= 60 ? `최근 ${Math.round(r.days / 30)}달` : `최근 ${r.days}일`);
const value = (chart: InsightChart, v: number) => (chart.format === "percent" ? `${Math.round(v)}%` : chart.format === "number" ? (Math.round(v * 10) / 10).toLocaleString("ko-KR") : wonShort(v));

/** 눈에 띄게 할 막대만 진하게 칠한 작은 막대 그림. full이면 이름표와 값을 함께 적는다. */
function HotBars({ chart, full }: { chart: InsightChart; full?: boolean }) {
  const W = full ? 320 : 72, H = full ? 132 : 44, padT = full ? 20 : 2, padB = full ? 20 : 0;
  const max = Math.max(...chart.values, 1);
  const step = W / chart.values.length, barW = Math.min(full ? 30 : 9, step * 0.68);
  const y = (v: number) => padT + (H - padT - padB) * (1 - Math.max(0, v) / max);
  return (
    <svg className={`chart${full ? "" : " find-mini"}`} viewBox={`0 0 ${W} ${H}`} role="img"
      aria-label={chart.labels.map((l, i) => `${l} ${value(chart, chart.values[i])}`).join(", ")}>
      {full && <line className="grid" x1={0} x2={W} y1={H - padB} y2={H - padB} />}
      {chart.values.map((v, i) => {
        const hot = chart.hot.includes(i), x = step * i + step / 2, top = y(v), h = Math.max(1, H - padB - top);
        return (
          <g key={i}>
            <path className={`bar${hot ? "" : " dim"}`} d={roundedTop(x - barW / 2, top, barW, h, true)} />
            {full && hot && <text className="find-value" x={x} y={top - 6} textAnchor="middle">{value(chart, v)}</text>}
            {full && <text x={x} y={H - 5} textAnchor="middle">{chart.labels[i]}</text>}
          </g>
        );
      })}
    </svg>
  );
}

/**
 * 홈 맨 위의 카드. 발견을 한 장에 하나씩 보여 주고 좌우로 밀어 넘긴다. 누르면 발견 화면에서 그 발견이 열린다.
 * 아래 점은 지금 몇 번째인지 알려 주고, 마우스로 쓸 때는 점을 눌러 넘긴다.
 */
export function InsightHomeCard({ report, onOpen }: { report: InsightReport | null; onOpen: (id?: string) => void }) {
  const fresh = useMemo(() => { const seen = readSeen(); return report?.insights.filter((i) => !seen.includes(insightKey(i))).length ?? 0; }, [report]);
  const row = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  useDragScroll(row, !!report?.txnCount);
  if (!report || !report.txnCount) return null;
  const n = report.insights.length, running = aiRunning(report), byAi = report.source === "ai";
  const summary = running ? "AI가 다시 찾고 있어요" : `${byAi ? "AI가 내 돈에서 찾은" : "내 돈에 대해 발견한"} ${n}가지`;
  // 발견이 아직 없을 때: AI가 찾는 중이면 그렇게 말하고, 아니면 무엇을 하면 되는지 말한다.
  const slides: { id?: string; tag: string; title: string; detail: string }[] = n
    ? report.insights.map((i) => ({ id: i.id, tag: fresh ? `새 발견 ${fresh}` : `발견 ${n}`, title: i.title, detail: i.detail || summary }))
    : running ? [{ tag: "AI 분석 중", title: "AI가 내 거래를 읽고 있어요", detail: "보통 1~2분 걸려요. 끝나면 여기에 보여 드릴게요" }]
    : report.ai?.state === "failed" ? [{ tag: "발견", title: "AI가 발견을 만들지 못했어요", detail: "눌러서 다시 찾아 달라고 할 수 있어요" }]
    : [{ tag: "발견", title: "내 거래에서 몰랐던 사실을 찾아볼까요?", detail: "AI가 거래를 읽고 한 줄씩 알려 줘요" }];
  const go = (k: number) => row.current?.scrollTo({ left: k * row.current.clientWidth, behavior: reducedMotion() ? "auto" : "smooth" });
  return (
    <div className="card find-home">
      <div className="find-slides" ref={row} onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))}>
        {slides.map((s, k) => (
          <button className="find-slide" key={s.id ?? "none"} onClick={() => onOpen(s.id)} aria-label={slides.length > 1 ? `${slides.length}가지 중 ${k + 1}번째 발견: ${s.title}` : undefined}>
            <div className="main">
              <span className={`tag${fresh || (running && !n) ? " blue" : ""}`}><Icon.sparkle />{s.tag}</span>
              <div className="find-title">{s.title}</div>
              <div className="find-detail">{s.detail}</div>
            </div>
            {running && !n ? <span className="spin find-spin" /> : <span className="btn small weak">보기</span>}
          </button>
        ))}
      </div>
      {slides.length > 1 && (
        <div className="find-dots">
          {slides.map((s, k) => <button key={s.id} className={k === at ? "on" : ""} aria-label={`${k + 1}번째 발견 보기`} aria-current={k === at} onClick={() => go(k)} />)}
        </div>
      )}
    </div>
  );
}

const foundAt = (at: string) => new Date(at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });

/** 홈에서 여는 발견 화면. 한 줄짜리 사실이 의외인 것부터 이어진다. AI에게 다시 찾아 달라고 할 수 있다. */
export function InsightsView({ report, start, onBack, ask, onRefresh }: { report: InsightReport; /** 들어오자마자 열어 줄 발견. */ start?: string; onBack: () => void; ask: (prompt: string, sendNow?: boolean) => void; onRefresh: () => Promise<void> }) {
  const [open, setOpen] = useState<Insight | null>(() => report.insights.find((i) => i.id === start) ?? null);
  const [error, setError] = useState("");
  const [asked, setAsked] = useState(false);
  // 화면을 열었으면 지금 있는 발견은 본 것으로 친다.
  useEffect(() => { store(SEEN, JSON.stringify(report.insights.map(insightKey))); }, [report]);
  const n = report.insights.length, running = aiRunning(report) || asked, byAi = report.source === "ai";
  useEffect(() => { if (aiRunning(report)) setAsked(false); }, [report]);
  // 같은 것이 필요한 항목은 한 줄로 묶는다.
  const needs = [...new Set(report.locked.map((l) => l.need))].map((need) => ({ need, labels: report.locked.filter((l) => l.need === need).map((l) => l.label) }));
  const refresh = async () => {
    setAsked(true);
    try { await onRefresh(); setError(""); } catch (e) { setError((e as Error).message); setAsked(false); }
  };
  return (
    <div className="view">
      <header className="top" style={{ paddingLeft: 6 }}>
        <button className="icon-btn" aria-label="뒤로" onClick={onBack}><Icon.back /></button>
        <h1>발견</h1>
      </header>
      <div className="scroll">
        <div className="find-lead">
          <h2>{n ? `${byAi ? "AI가 내 돈에서 찾은" : "내 돈에 대해 발견한"} ${n}가지` : running ? "AI가 내 거래를 읽고 있어요" : "아직 발견한 것이 없어요"}</h2>
          <p>거래 {report.txnCount.toLocaleString("ko-KR")}건 · {report.from} ~ {report.to}{byAi && report.ai?.at ? ` · ${foundAt(report.ai.at)}에 찾음` : ""}</p>
        </div>
        {report.ai?.state === "failed" && !running && <div className="err" style={{ marginBottom: 12 }}>{report.ai.error}</div>}
        {error && <div className="err" style={{ marginBottom: 12 }}>{error}</div>}
        {report.insights.map((i, at) => (
          <button className="card find-card" key={i.id} onClick={() => setOpen(i)}>
            <div className="find-row">
              <div>
                <span className="find-no">{String(at + 1).padStart(2, "0")}</span>
                <div className="find-title">{i.title}</div>
                {i.detail && <div className="find-detail">{i.detail}</div>}
              </div>
              {i.chart && <HotBars chart={i.chart} />}
            </div>
          </button>
        ))}
        {/* 정적 데모에는 AI를 부를 서버가 없다. */}
        {!__STATIC_DEMO__ && (
          <button className="btn weak block" style={{ marginTop: 16 }} disabled={running} onClick={() => void refresh()}>
            {running ? <><span className="spin" />AI가 찾고 있어요. 1~2분 걸려요</> : byAi ? "AI에게 다시 찾아 달라고 하기" : "AI에게 찾아 달라고 하기"}
          </button>
        )}
        {needs.length > 0 && (
          <>
            <div className="section-title">내역이 더 쌓이면 볼 수 있어요</div>
            <div className="card list">
              {needs.map((k) => (
                <div className="row" key={k.need}>
                  <div className="main">
                    <div className="title" style={{ whiteSpace: "normal" }}>{k.labels.join(", ")}</div>
                    <div className="sub" style={{ whiteSpace: "normal" }}>{k.need}이 필요해요</div>
                  </div>
                </div>
              ))}
            </div>
            {/* 지난 내역을 파일로 넣으면 기다리지 않고 바로 볼 수 있다. 정적 데모에는 넣을 서버가 없다. */}
            {!__STATIC_DEMO__ && <div style={{ marginTop: 12 }}><ImportCard /></div>}
          </>
        )}
        <p className="small muted find-note">
          {byAi
            ? "문장은 AI가 쓰고, 문장 속 숫자는 이 컴퓨터가 원장에서 다시 계산해 채워요. AI가 찾는 동안에는 거래 내용이 설정에서 고른 AI로 전송됩니다."
            : __STATIC_DEMO__ ? "데모의 발견은 AI 없이 가짜 거래로 계산한 것이에요." : "지금 보이는 발견은 AI 없이 이 컴퓨터에서 계산한 것이에요. AI에게 찾아 달라고 하면 거래 내용이 설정에서 고른 AI로 전송됩니다."}
          {" "}발견을 누르면 어떻게 계산했는지와 근거가 된 거래를 볼 수 있어요.
        </p>
      </div>
      {open && (
        <Sheet title={`발견 ${String(report.insights.indexOf(open) + 1).padStart(2, "0")}`} onClose={() => setOpen(null)}>{(close) => <>
          <div className="find-title big">{open.title}</div>
          {open.detail && <div className="find-detail">{open.detail}</div>}
          {open.chart && <div style={{ marginTop: 16 }}><HotBars chart={open.chart} full /></div>}
          <div className="find-how">{open.how}</div>
          {open.evidence.length > 0 && (
            <>
              <div className="section-title" style={{ marginInline: 0 }}>근거가 된 거래 {open.evidenceCount.toLocaleString("ko-KR")}건{open.evidenceCount > open.evidence.length ? ` 중 ${open.evidence.length}건` : ""}</div>
              {open.evidence.map((t) => (
                <div className="row" key={t.id}>
                  <div className="main"><div className="title">{t.description}</div><div className="sub">{[t.occurred_at.slice(5), t.category].filter(Boolean).join(" · ")}</div></div>
                  <div className="amt">{won(t.amount)}</div>
                </div>
              ))}
            </>
          )}
          <button className="btn primary block" style={{ marginTop: 18 }} onClick={() => { const prompt = open.ask; close(); ask(prompt, true); }}>이어서 물어보기</button>
        </>}</Sheet>
      )}
    </div>
  );
}

const STEP_MS = 520, AI_STEP_MS = 7_000;

/**
 * 첫 분석 화면. 발견이 처음 생길 때 한 번 화면을 덮는다.
 * AI가 찾는 중이면 끝날 때까지 기다리는 화면이고(단계는 대략의 흐름이며 마지막 단계는 실제로 끝나야 체크된다), 끝나면 몇 가지를 찾았는지 알린다.
 * AI 없이 계산한 발견만 있을 때는 계산이 이미 끝나 있으므로 짧게 보여 주고 넘어간다. 움직임 줄이기를 켠 기기에서는 차례로 보여 주지 않는다.
 * onDone(open, seen): open이면 발견 화면을 열고, seen이면 다시 띄우지 않는다(기다리다 나갔으면 seen이 아니다).
 */
export function FirstAnalysis({ report, onDone }: { report: InsightReport; onDone: (open: boolean) => void }) {
  const running = aiRunning(report), byAi = running || report.source === "ai";
  const count = report.txnCount.toLocaleString("ko-KR");
  const steps = byAi
    ? [`거래 ${count}건 읽기`, "돈 쓰는 습관 살펴보기", "눈에 띄는 점 고르기", "숫자를 원장에서 다시 계산하기"]
    : [`거래 ${count}건 확인`, "소비 분류별로 나누기", "매달 나가는 결제 찾기", "요일과 월급날 습관 보기", "남기는 돈과 버틸 수 있는 기간 계산"];
  const [at, setAt] = useState(() => (reducedMotion() && !running ? steps.length : 0));
  const goTo = useRef(false); // 닫히는 움직임이 끝난 뒤 발견 화면을 열지
  const { leaving, close } = useLeaving(() => onDone(goTo.current));
  // AI가 찾는 동안에는 마지막 단계에서 기다린다. 끝나면 남은 단계를 빠르게 마저 체크한다.
  const limit = running ? steps.length - 1 : steps.length;
  useEffect(() => {
    if (at >= limit) return;
    const timer = setTimeout(() => setAt(at + 1), running ? AI_STEP_MS : reducedMotion() ? 0 : STEP_MS);
    return () => clearTimeout(timer);
  }, [at, limit, running]);
  const done = !running && at >= steps.length, n = report.insights.length;
  const leave = (open: boolean) => { if (done) store(FIRST, "1"); goTo.current = open; close(); };
  return (
    <div className={`first${leaving ? " leaving" : ""}`} role="dialog" aria-label="첫 분석">
      <div className="first-body">
        <h2 key={done ? "done" : "busy"}>{!done ? (byAi ? "AI가 내 거래를 읽고 있어요" : "내 금융 생활을 분석하고 있어요") : n ? `${byAi ? "AI가 " : ""}내 돈에서 ${n}가지를 발견했어요` : "이번에는 발견을 만들지 못했어요"}</h2>
        <p>{byAi ? "거래 내용이 설정에서 고른 AI로 전송돼요. 문장은 AI가 쓰고, 숫자는 이 컴퓨터가 원장에서 다시 계산해 채웁니다." : "지금은 AI 없이 이 컴퓨터에서 계산한 결과예요."}{running ? " 보통 1~2분 걸려요." : ""}</p>
        <div className="first-steps" aria-live="polite">
          {steps.map((label, i) => (
            <div key={label} className={i < at ? "done" : i === at ? "doing" : ""}>
              <span className="tick">{i < at ? "✓" : ""}</span>{label}
            </div>
          ))}
        </div>
      </div>
      <div className="first-foot">
        {done && n > 0 && <button className="btn primary block" onClick={() => leave(true)}>발견 보러 가기</button>}
        <button className="btn block first-skip" onClick={() => leave(false)}>{done ? (n ? "나중에 볼게요" : "닫기") : "기다리지 않고 둘러보기"}</button>
      </div>
    </div>
  );
}
