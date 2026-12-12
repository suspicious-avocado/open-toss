import { useId, useState } from "react";
import { chartText, type ChartPart, type RunwayChart } from "../../src/core/chat-chart.ts";
import { futureValue } from "../../src/core/simulate.ts";
import { num, wonShort, won } from "./api.ts";
import { CountUp, Markdown, SeriesChart, Sheet } from "./ui.tsx";

function period(months: number) {
  const years = Math.floor(months / 12);
  return years ? `${years}년${months % 12 ? ` ${months % 12}개월` : ""}` : `${months}개월`;
}

function Runway({ data }: { data: RunwayChart }) {
  const id = useId();
  const { assets, expense, months, rate, income, comparison: alt } = data;
  const end = alt?.months ?? months;
  const x = (month: number) => 6 + 308 * month / end;
  // 시뮬레이션과 같이 매달 말에 수입과 지출을 반영한다. 소진 월에는 잔액을 0으로 표시한다.
  function curve(stop: number, cut = 0) {
    const values = Array.from({ length: stop + 1 }, (_, i) => {
      const balance = i === stop ? 0 : futureValue(assets, income - expense + cut, rate, i);
      return `${x(i)},${118 - 94 * Math.max(0, Math.min(1, balance / assets))}`;
    });
    return "M" + values.join(" L");
  }
  const main = curve(months);
  return <>
    <div className="cc-title">퇴사 후 생활 가능 기간</div>
    <div className="cc-total">
      <strong>약 <CountUp value={months} format={v => period(Math.round(v))} /></strong>
      {alt && alt.months > months && <span>절약하면 +{alt.months - months}개월</span>}
    </div>
    <svg className="cc-plot" viewBox="0 0 320 142" role="img" aria-label={chartText(data)}>
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="var(--chart)" stopOpacity=".35" />
          <stop offset="1" stopColor="var(--chart)" stopOpacity=".03" />
        </linearGradient>
      </defs>
      {[24, 71, 118].map(y => <path key={y} d={`M6 ${y}H314`} stroke="var(--ink-4)" strokeOpacity=".37" strokeDasharray={y === 118 ? undefined : "3 4"} />)}
      <text x="6" y="14">{wonShort(assets)}</text>
      <text x="6" y="137">지금</text>
      {end > 2 && <text x={x(Math.floor(end / 2))} y="137" textAnchor="middle">{Math.floor(end / 2)}개월</text>}
      <text x="314" y="137" textAnchor="end">{end}개월</text>
      <path className="cc-area" d={`${main} H6 Z`} fill={`url(#${id})`} />
      <path className="cc-line" d={main} pathLength="1" stroke="var(--chart)" />
      <circle className="cc-dot" cx={x(months)} cy="118" r="4.5" fill="var(--chart)" />
      {alt && <>
        <path className="cc-line cc-alt" d={curve(alt.months, alt.cut)} pathLength="1" stroke="var(--c-teal)" />
        <circle className="cc-dot cc-alt" cx={x(end)} cy="118" r="4.5" fill="var(--c-teal)" />
      </>}
    </svg>
    <div className="cc-row"><span>월 {won(expense)} 지출</span><b>{months}개월</b></div>
    {alt && <div className="cc-row cc-alt"><span>월 {won(alt.cut)} 절약 시</span><b>{alt.months}개월</b></div>}
    <div className="cc-note">월 소득 {won(income)} · 실질 연수익률 {num(rate * 100)}% 가정<br />세금과 건강보험료 변화는 제외했어요.</div>
  </>;
}

export function ChatChart({ data }: { data: ChartPart }) {
  const [open, setOpen] = useState(false);
  if (data.kind === "runway") return <section className="cc"><Runway data={data} /></section>;
  const { points, kind, unit } = data;
  const max = Math.max(...points.map(p => p.value), 0);
  const min = Math.min(...points.map(p => p.value), 0);
  const span = max - min || 1;
  return <section className="cc">
    <div className="cc-title">{data.title}</div>
    {kind === "line" ? <>
      <div className="cc-total"><strong>{num(points.at(-1)!.value)}{unit}</strong><span>{points.at(-1)!.label}</span></div>
      <SeriesChart data={points} kind="line" format={unit === "원" ? "won" : unit === "%" ? "percent" : "number"} />
      <button className="btn small weak" onClick={() => setOpen(true)}>전체 수치 보기</button>
      {open && <Sheet title={data.title} onClose={() => setOpen(false)}>
        {points.map(p => <div className="cc-values" key={p.label}><span>{p.label}</span><b>{num(p.value)}{unit}</b></div>)}
      </Sheet>}
    </> : points.map(({ label, value }) => (
      <div key={label} className="cc-bar">
        <div className="cc-values"><span>{label}</span><b><CountUp value={value} format={v => Number.isInteger(value) ? num(Math.round(v)) : num(v)} />{unit}</b></div>
        <div className="cc-track"><i className={value < 0 ? "negative" : ""} style={{
          left: `${(Math.min(0, value) - min) / span * 100}%`, width: `${Math.abs(value) / span * 100}%`,
        }} /></div>
      </div>
    ))}
  </section>;
}

/** 긴 계산 과정이 있는 답변은 짧은 결론과 함께 원문을 따로 열어 볼 수 있다. */
export function AnswerDetails({ text, summary }: { text: string; summary: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <Markdown text={summary} />
    <button className="btn small weak" onClick={() => setOpen(true)}>계산 근거 보기</button>
    {open && <Sheet title="계산 근거" onClose={() => setOpen(false)}><Markdown text={text} /></Sheet>}
  </>;
}
