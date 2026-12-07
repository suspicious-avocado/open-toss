// 공용 UI 조각: 아이콘, 시트, 스위치, 마크다운, 차트.
import { useState, type ReactNode } from "react";
import { num, won, wonShort } from "./api.ts";

const I = (d: string) => () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
export const Icon = {
  chat: I("M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17A2.5 2.5 0 0 1 4 14.5z"),
  wallet: I("M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3M4 7.5V17a2.5 2.5 0 0 0 2.5 2.5H20V8H6.5A2.5 2.5 0 0 1 4 7.5zM16 14h.5"),
  board: I("M4 5h7v7H4zM13 5h7v4h-7zM13 11h7v8h-7zM4 14h7v5H4z"),
  bell: I("M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"),
  gear: I("M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1.5-2-3.5-2.3.9a7 7 0 0 0-1.7-1L14.5 4h-5l-.5 2.9a7 7 0 0 0-1.7 1L5 7 3 10.500 5 12l-2 1.5 2 3.5 2.3-.9a7 7 0 0 0 1.7 1l.5 2.9h5l.5-2.9a7 7 0 0 0 1.7-1l2.3.9 2-3.500z"),
  plus: I("M12 5v14M5 12h14"),
  list: I("M5 7h14M5 12h14M5 17h14"),
  send: I("M12 19V5M6 11l6-6 6 6"),
  stop: I("M7 7h10v10H7z"),
  close: I("M6 6l12 12M18 6L6 18"),
  back: I("M15 5l-7 7 7 7"),
  trash: I("M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"),
};

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="sheet-back" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기"><Icon.close /></button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

export const Switch = ({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) => (
  <button className="switch" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />
);

// ── 마크다운 (채팅 답변용 최소 구현: 문단, 목록, 제목, 표, 굵게, 코드) ──────
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((t, i) =>
    t.startsWith("**") && t.endsWith("**") ? <strong key={i}>{t.slice(2, -2)}</strong>
      : t.startsWith("`") && t.endsWith("`") ? <code key={i}>{t.slice(1, -1)}</code> : t,
  );
}
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function Markdown({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const heading = line.match(/^#{1,4}\s+(.*)/);
    if (heading) { out.push(<h3 key={i}>{inline(heading[1])}</h3>); i++; continue; }
    if (line.trim().startsWith("|") && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      const rows: string[][] = [];
      let j = i + 2;
      for (; j < lines.length && lines[j].trim().startsWith("|"); j++) rows.push(cells(lines[j]));
      out.push(
        <table key={i}><thead><tr>{head.map((h, k) => <th key={k}>{inline(h)}</th>)}</tr></thead>
          <tbody>{rows.map((r, k) => <tr key={k}>{r.map((c, m) => <td key={m}>{inline(c)}</td>)}</tr>)}</tbody></table>,
      );
      i = j; continue;
    }
    const bullet = /^\s*[-*•]\s+/, ordered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || ordered.test(line)) {
      const re = bullet.test(line) ? bullet : ordered;
      const items: string[] = [];
      let j = i;
      for (; j < lines.length && re.test(lines[j]); j++) items.push(lines[j].replace(re, ""));
      const lis = items.map((t, k) => <li key={k}>{inline(t)}</li>);
      out.push(re === bullet ? <ul key={i}>{lis}</ul> : <ol key={i}>{lis}</ol>);
      i = j; continue;
    }
    const para: string[] = [];
    let j = i;
    for (; j < lines.length && lines[j].trim() && !/^(#{1,4}\s|\s*[-*•]\s|\s*\d+[.)]\s|\s*\|)/.test(lines[j]); j++) para.push(lines[j]);
    if (j === i) { para.push(line); j++; }
    out.push(<p key={i}>{para.flatMap((l, k) => (k ? [<br key={`b${k}`} />, ...inline(l)] : inline(l)))}</p>);
    i = j;
  }
  return <div className="md">{out}</div>;
}

// ── 차트 ──────────────────────────────────────────────────────────────────
export type Fmt = "won" | "number" | "percent" | undefined;
export const fmt = (v: number, f: Fmt, short = false) =>
  f === "percent" ? `${num(v)}%` : f === "number" ? num(v) : short ? wonShort(v) : won(v);

type Point = { label: string; value: number };

/** 세로 막대(시간 흐름·소수 항목) 또는 선. 한 계열만 그리므로 범례 없이 제목이 계열을 설명한다. */
export function SeriesChart({ data, kind, format }: { data: Point[]; kind: "bar" | "line"; format?: Fmt }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <p className="muted small">표시할 데이터가 없습니다.</p>;
  const W = 320, H = 150, padL = 4, padR = 4, padT = 10, padB = 22;
  const max = Math.max(...data.map((d) => d.value), 0) || 1;
  const min = Math.min(...data.map((d) => d.value), 0);
  const span = max - min || 1;
  const step = (W - padL - padR) / data.length;
  const x = (i: number) => padL + step * i + step / 2;
  const y = (v: number) => padT + (H - padT - padB) * (1 - (v - min) / span);
  const barW = Math.min(28, step * 0.62);
  const every = Math.ceil(data.length / 6);
  return (
    <div className="chart-wrap" onPointerLeave={() => setHover(null)}>
      {hover !== null && (
        <div className="tip" style={{ left: `${(x(hover) / W) * 100}%`, top: `${(Math.min(y(data[hover].value), y(0)) / H) * 100}%` }}>
          {data[hover].label} · {fmt(data[hover].value, format)}
        </div>
      )}
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={data.map((d) => `${d.label} ${fmt(d.value, format)}`).join(", ")}>
        <line className="grid" x1={padL} x2={W - padR} y1={y(0)} y2={y(0)} />
        <text x={padL} y={padT + 2}>{fmt(max, format, true)}</text>
        {kind === "line" && <polyline className="line" points={data.map((d, i) => `${x(i)},${y(d.value)}`).join(" ")} />}
        {data.map((d, i) => {
          const top = Math.min(y(d.value), y(0)), h = Math.max(1, Math.abs(y(d.value) - y(0)));
          return (
            <g key={i}>
              {kind === "bar"
                ? <path className={`bar${hover !== null && hover !== i ? " dim" : ""}`} d={roundedTop(x(i) - barW / 2, top, barW, h, d.value >= 0)} />
                : (hover === i || data.length <= 12) && <circle className="pt" cx={x(i)} cy={y(d.value)} r={hover === i ? 5 : 3.5} />}
              {i % every === 0 && <text x={x(i)} y={H - 6} textAnchor="middle">{shortLabel(d.label)}</text>}
              <rect x={padL + step * i} y={0} width={step} height={H} fill="transparent" onPointerEnter={() => setHover(i)} onPointerDown={() => setHover(i)} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// 데이터 쪽 끝만 4px 둥글리고 기준선 쪽은 직각으로 둔다.
function roundedTop(x: number, y: number, w: number, h: number, up: boolean) {
  const r = Math.min(4, w / 2, h);
  return up
    ? `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`
    : `M${x},${y}V${y + h - r}Q${x},${y + h} ${x + r},${y + h}H${x + w - r}Q${x + w},${y + h} ${x + w},${y + h - r}V${y}Z`;
}
const shortLabel = (s: string) => (/^\d{4}-\d{2}$/.test(s) ? `${Number(s.slice(5))}월` : /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${Number(s.slice(5, 7))}/${Number(s.slice(8))}` : s.length > 6 ? s.slice(0, 5) + "…" : s);

/** 항목이 많은 범주 비교는 가로 막대 + 값 직접 표기. */
export function HBars({ data, format, onPick }: { data: Point[]; format?: Fmt; onPick?: (label: string) => void }) {
  if (!data.length) return <p className="muted small">표시할 데이터가 없습니다.</p>;
  const max = Math.max(...data.map((d) => Math.abs(d.value)), 1);
  return (
    <div>
      {data.map((d) => {
        const body = (
          <>
            <span>{d.label}</span>
            <span className="track"><span className="fill" style={{ width: `${(Math.abs(d.value) / max) * 100}%`, display: "block" }} /></span>
            <span className="v">{fmt(d.value, format, true)}</span>
          </>
        );
        return onPick
          ? <button className="hbar" key={d.label} onClick={() => onPick(d.label)}>{body}</button>
          : <div className="hbar" key={d.label}>{body}</div>;
      })}
    </div>
  );
}

export type WidgetData = { type: "stat" | "bar" | "line" | "table" | "progress"; title: string; format?: Fmt; note?: string; rows: Record<string, unknown>[]; error?: string };

export function Widget({ w }: { w: WidgetData }) {
  const cols = w.rows[0] ? Object.keys(w.rows[0]) : [];
  const points = w.rows.map((r) => ({ label: String(r[cols[0]] ?? ""), value: Number(r[cols[1]] ?? 0) }));
  const isTime = points.length > 0 && points.every((p) => /^\d{4}-\d{2}/.test(p.label));
  let body: ReactNode;
  if (w.error) body = <div className="err">이 위젯의 조회에 실패했습니다: {w.error}</div>;
  else if (!w.rows.length) body = <p className="muted small">아직 데이터가 없습니다.</p>;
  else if (w.type === "stat") body = <div className="stat">{fmt(Number(w.rows[0][cols[0]] ?? 0), w.format)}</div>;
  else if (w.type === "progress") {
    const cur = Number(w.rows[0][cols[0]] ?? 0), goal = Number(w.rows[0][cols[1]] ?? 0);
    const pct = goal > 0 ? Math.max(0, Math.min(1, cur / goal)) : 0;
    body = (
      <>
        <div className="stat">{Math.round(pct * 100)}%</div>
        <div className="progress" role="progressbar" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${pct * 100}%` }} /></div>
        <div className="small muted">{fmt(cur, w.format, true)} / {fmt(goal, w.format, true)}</div>
      </>
    );
  } else if (w.type === "line") body = <SeriesChart data={points} kind="line" format={w.format} />;
  else if (w.type === "bar") body = isTime || points.length <= 4 ? <SeriesChart data={points} kind="bar" format={w.format} /> : <HBars data={points} format={w.format} />;
  else {
    body = (
      <table className="wtable">
        <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{w.rows.slice(0, 50).map((r, i) => (
          <tr key={i}>{cols.map((c) => typeof r[c] === "number"
            ? <td key={c} className="n">{num(r[c] as number)}</td> : <td key={c}>{String(r[c] ?? "")}</td>)}</tr>
        ))}</tbody>
      </table>
    );
  }
  return (
    <div className="card">
      <div className="w-title">{w.title}</div>
      {body}
      {w.note && <p className="small muted" style={{ marginTop: 8 }}>{w.note}</p>}
    </div>
  );
}
