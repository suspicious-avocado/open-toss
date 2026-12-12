import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { envOf, evaluateBlock, isCalcBlock, type AppFormat, type AppInput, type CalcBlock } from "../../src/core/apps.ts";
import { api, won, wonShort } from "./api.ts";
import { Avatar, Icon, Sheet, Widget, type WidgetData } from "./ui.tsx";
import { BellButton } from "./Bell.tsx";
import { Empty } from "./Data.tsx";

// 보드: 미니앱을 모아 두는 곳. 미니앱은 SQL 위젯(대시보드)에 사용자가 바꾸는 입력값과 계산 조각을 더한 것이다.
// 기본 미니앱은 "미니앱 추가"에서 바로 더하고, 그 밖의 것은 채팅으로 만들어 달라고 한다.
type Look = { about?: string | null; icon?: string | null; tone?: string | null };
type BoardRef = Look & { id: string; title: string; widgetCount: number; template?: string | null; interactive?: boolean };
type BoardInput = Omit<AppInput, "value"> & { /** 지금 값. 사용자가 정하지 않았으면 기본값이고, 계산할 수 없으면 null. */ value: number | null; set: boolean };
// 옛 대시보드에는 values와 inputs가 없다.
type Board = Look & { id: string; title: string; values?: Record<string, number | null>; inputs?: BoardInput[]; widgets: (WidgetData | CalcBlock)[] };
type Template = Look & { template: string; title: string };

const IDEAS = [
  "전세 대출 이자와 월세를 견주는 미니앱 만들어 줘",
  "분류별 예산을 정하고 얼마나 썼는지 보는 미니앱 만들어 줘",
  "월별 소득·소비·저축률 추이 대시보드 만들어 줘",
  "투자 현황 대시보드 만들어 줘 (종목별 평가금액, 수익률, 순자산 추이)",
];
const ICONS: Record<string, () => ReactNode> = Icon as never;
const Mark = ({ item }: { item: Look & { title: string } }) => {
  const I = (item.icon && ICONS[item.icon]) || Icon.chart;
  return <Avatar name={item.title} icon={<I />} tone={item.tone ?? undefined} />;
};

/** 개월 수를 읽기 좋게. 100년이 넘으면 끝이 없는 것으로 본다. */
const monthsText = (v: number) => {
  if (v >= 1200) return "계속 버틸 수 있어요";
  if (v < 1) return "한 달 미만";
  const m = Math.floor(v);
  return m >= 12 ? `${Math.floor(m / 12)}년${m % 12 ? ` ${m % 12}개월` : ""}` : `${m}개월`;
};
const show = (v: number, format: AppFormat | undefined, short = false) =>
  format === "months" ? monthsText(v) : format === "percent" ? `${Math.round(v * 10) / 10}%` : format === "number" ? (Math.round(v * 100) / 100).toLocaleString("ko-KR") : short ? wonShort(Math.round(v)) : won(Math.round(v));

/** 계산 조각. 입력이 바뀔 때마다 화면에서 바로 다시 계산한 값을 받는다. */
function CalcCard({ block, result }: { block: CalcBlock; result: { value: number | null; goal?: number | null } }) {
  const { value, goal } = result;
  let body: ReactNode;
  if (value === null || (block.type === "meter" && goal == null)) body = <p className="muted small">위의 값을 넣거나 내역이 쌓이면 계산해요.</p>;
  else if (block.type === "result") body = <div className={`stat${value < 0 ? " minus" : ""}`}>{show(value, block.format)}</div>;
  else {
    const pct = goal! > 0 ? value / goal! : 0;
    body = (
      <>
        <div className="stat">{Math.round(pct * 100)}%</div>
        <div className="progress" role="progressbar" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${Math.max(0, Math.min(1, pct)) * 100}%` }} /></div>
        <div className="small muted">{show(value, block.format, true)} / {show(goal!, block.format, true)}</div>
      </>
    );
  }
  return (
    <div className="card">
      <div className="w-title">{block.title}</div>
      {body}
      {block.note && <p className="small muted" style={{ marginTop: 8 }}>{block.note}</p>}
    </div>
  );
}

/** 금액은 만원(또는 원) 단위로 적고 원으로 바꿔 돌려준다. */
const scaleOf = (i: BoardInput) => (i.kind === "amount" && i.unit !== "원" ? 10_000 : 1);
const unitOf = (i: BoardInput) => i.unit ?? (i.kind === "amount" ? "만원" : i.kind === "percent" ? "%" : "");
const typed = (v: number | null, scale: number) => (v === null ? "" : String(Math.round((v / scale) * 100) / 100));

/** 입력 하나. 밀어서 고르는 막대이거나 숫자를 적는 칸이다. 바꾸는 즉시 위로 알린다. */
function InputRow({ input, value, onChange, onReset }: { input: BoardInput; value: number | null; onChange: (v: number) => void; onReset: () => void }) {
  const scale = scaleOf(input), unit = unitOf(input);
  const [text, setText] = useState(() => typed(value, scale));
  // 기본값으로 되돌렸을 때처럼 바깥에서 값이 바뀌면 칸의 글도 맞춘다 (적고 있는 글과 같은 값이면 건드리지 않는다).
  useEffect(() => { setText((t) => (t.trim() && Number(t.replace(/,/g, "")) * scale === value ? t : typed(value, scale))); }, [value, scale]);
  const head = (
    <div className="app-input-head">
      <span>{input.label}</span>
      {input.slider && value !== null && <b>{(Math.round(value * 100) / 100).toLocaleString("ko-KR")}{unit}</b>}
      {input.set && <button className="app-reset" onClick={onReset}>기본값</button>}
    </div>
  );
  if (input.slider) {
    return (
      <div className="app-input">
        {head}
        <input className="range" type="range" aria-label={input.label} min={input.min} max={input.max} step={input.step ?? 1} value={value ?? input.min} onChange={(e) => onChange(Number(e.target.value))} />
        {input.help && <p className="small muted">{input.help}</p>}
      </div>
    );
  }
  return (
    <div className="app-input">
      {head}
      <label className="askq-input app-field">
        <input type="text" inputMode={input.kind === "amount" ? "numeric" : "decimal"} enterKeyHint="done" autoComplete="off" aria-label={input.label} value={text} placeholder="0"
          onChange={(e) => {
            const next = e.target.value.replace(/[^\d.,-]/g, "");
            setText(next);
            const n = Number(next.replace(/,/g, ""));
            if (next.trim() && Number.isFinite(n)) onChange(n * scale);
          }} />
        {unit && <span>{unit}</span>}
      </label>
      {/* 큰 금액은 읽기 어려우므로 억 단위부터 읽는 법을 함께 보여 준다. */}
      {input.kind === "amount" && value !== null && Math.abs(value) >= 100_000_000 && <p className="amount-read">{wonShort(value)}</p>}
      {input.help && <p className="small muted">{input.help}</p>}
    </div>
  );
}

/** 미니앱 하나의 화면. 입력을 바꾸면 계산 조각이 바로 따라 바뀌고, 바꾼 값은 조금 뒤에 서버에 적어 둔다. */
function BoardView({ board, onSaved }: { board: Board; onSaved: (b: Board) => void }) {
  const inputs = board.inputs ?? [];
  const [vals, setVals] = useState<Record<string, number | null>>(() => Object.fromEntries(inputs.map((i) => [i.key, i.value])));
  const [error, setError] = useState("");
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; patch: Record<string, number | null> } | null>(null);
  const send = async (patch: Record<string, number | null>) => {
    try { onSaved(await api<Board>(`/dashboards/${board.id}/inputs`, { method: "PATCH", body: patch })); setError(""); }
    catch (e) { setError((e as Error).message); }
  };
  // 밀거나 적는 동안에는 모아 두었다가 한 번에 보낸다. 화면을 떠날 때 남은 것은 바로 보낸다.
  const save = (key: string, value: number | null) => {
    const patch = { ...(waiting.current?.patch ?? {}), [key]: value };
    if (waiting.current) clearTimeout(waiting.current.timer);
    waiting.current = { patch, timer: setTimeout(() => { waiting.current = null; void send(patch); }, 500) };
  };
  useEffect(() => () => { if (waiting.current) { clearTimeout(waiting.current.timer); void send(waiting.current.patch); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // 서버가 돌려준 값(기본값으로 되돌린 뒤의 값 포함)으로 맞추되, 지금 바꾸고 있는 값은 그대로 둔다.
  useEffect(() => { setVals((v) => Object.fromEntries(inputs.map((i) => [i.key, waiting.current && i.key in waiting.current.patch ? v[i.key] : i.value]))); }, [board]); // eslint-disable-line react-hooks/exhaustive-deps

  const env = useMemo(() => {
    const known = Object.fromEntries(Object.entries(vals).filter((e): e is [string, number] => e[1] !== null));
    // 입력마다 지금 값을 넘기므로 기본값 계산은 일어나지 않는다.
    return envOf({ inputs: inputs as unknown as AppInput[] }, board.values ?? {}, known);
  }, [vals, board]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {board.about && <p className="app-about">{board.about}</p>}
      {inputs.length > 0 && (
        <div className="card app-inputs">
          {inputs.map((i) => (
            <InputRow key={i.key} input={i} value={vals[i.key] ?? null}
              onChange={(v) => { setVals((prev) => ({ ...prev, [i.key]: v })); save(i.key, v); }}
              onReset={() => save(i.key, null)} />
          ))}
          {error && <div className="err" style={{ marginTop: 10 }}>{error}</div>}
        </div>
      )}
      {board.widgets.map((w, i) => (isCalcBlock(w) ? <CalcCard key={i} block={w} result={evaluateBlock(w, env)} /> : <Widget key={i} w={w} />))}
    </>
  );
}

export function Boards({ version, openId, setOpenId, ask }: { version: number; openId: string | null; setOpenId: (id: string | null) => void; ask: (prompt: string, sendNow?: boolean) => void }) {
  const [list, setList] = useState<BoardRef[] | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [catalog, setCatalog] = useState<Template[] | null>(null);
  const [adding, setAdding] = useState("");
  const [error, setError] = useState("");

  useEffect(() => { api<BoardRef[]>("/dashboards").then(setList).catch((e) => setError(e.message)); }, [version]);
  useEffect(() => {
    setBoard(null);
    if (openId) api<Board>(`/dashboards/${openId}`).then(setBoard).catch(() => setOpenId(null));
  }, [openId, version, setOpenId]);
  const openCatalog = async () => {
    try { setCatalog(await api<Template[]>("/apps/catalog")); setError(""); } catch (e) { setError((e as Error).message); }
  };
  const add = async (template: string, close: () => void) => {
    setAdding(template);
    try {
      const made = await api<{ id: string }>("/dashboards", { body: { template } });
      setList(await api("/dashboards"));
      close();
      setOpenId(made.id);
    } catch (e) { setError((e as Error).message); }
    setAdding("");
  };

  if (openId) {
    return (
      <div className="view">
        <header className="top" style={{ paddingLeft: 6 }}>
          <button className="icon-btn" aria-label="목록으로" onClick={() => setOpenId(null)}><Icon.back /></button>
          <h1>{board?.title ?? ""}</h1>
          <button className="icon-btn" aria-label="미니앱 삭제" onClick={async () => {
            if (!confirm(`"${board?.title}"을(를) 보드에서 지울까요?`)) return;
            await api(`/dashboards/${openId}`, { method: "DELETE" });
            setOpenId(null);
            setList(await api("/dashboards"));
          }}><Icon.trash /></button>
        </header>
        <div className="scroll">
          {board && <BoardView key={board.id} board={board} onSaved={setBoard} />}
          {board && <button className="btn weak block" style={{ marginTop: 16 }} onClick={() => ask(`보드의 "${board.title}" 미니앱을 고치고 싶어: `)}>채팅으로 고치기</button>}
        </div>
      </div>
    );
  }
  return (
    <div className="view">
      <header className="top">
        <h1>보드</h1>
        <button className="pill" onClick={() => void openCatalog()}><Icon.plus />미니앱 추가</button>
        <BellButton />
      </header>
      <div className="scroll">
        {error && <div className="err">{error}</div>}
        {list && !list.length && (
          <Empty title="미니앱을 추가해 보세요" body="예산, 퇴사 시뮬레이터, 대출 계산기처럼 내 데이터로 바로 계산하는 작은 앱을 보드에 둘 수 있어요." action="미니앱 추가" onAction={() => void openCatalog()} />
        )}
        {list && list.length > 0 && (
          <div className="card list">
            {list.map((d) => (
              <button className="row" key={d.id} style={{ width: "100%", textAlign: "left" }} onClick={() => setOpenId(d.id)}>
                <Mark item={d} />
                <div className="main"><div className="title">{d.title}</div><div className="sub">{d.about ?? `위젯 ${d.widgetCount}개`}</div></div>
                <span className="chev"><Icon.chevron /></span>
              </button>
            ))}
          </div>
        )}
        <div className="section-title">AI에게 만들어 달라고 하기</div>
        <div className="suggest" style={{ marginTop: 0 }}>
          {IDEAS.map((t) => <button key={t} onClick={() => ask(t, true)}>{t}</button>)}
        </div>
      </div>
      {catalog && (
        <Sheet title="미니앱 추가" onClose={() => setCatalog(null)}>{(close) => <>
          {catalog.map((t) => {
            const mine = list?.find((d) => d.template === t.template);
            return (
              <div className="row" key={t.template}>
                <Mark item={t} />
                <div className="main"><div className="title">{t.title}</div><div className="sub" style={{ whiteSpace: "normal" }}>{t.about}</div></div>
                {mine
                  ? <button className="btn small" onClick={() => { close(); setOpenId(mine.id); }}>열기</button>
                  : <button className="btn small weak" disabled={!!adding} onClick={() => void add(t.template, close)}>{adding === t.template ? "추가 중" : "추가"}</button>}
              </div>
            );
          })}
          <button className="btn block" style={{ marginTop: 14 }} onClick={() => { close(); ask("이런 미니앱을 만들어 줘: "); }}>원하는 미니앱을 AI에게 설명하기</button>
        </>}</Sheet>
      )}
    </div>
  );
}
