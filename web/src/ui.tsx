// 공용 UI 조각: 아이콘, 시트, 스위치, 마크다운, 차트.
import { Fragment, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { num, won, wonShort } from "./api.ts";

const I = (d: string) => () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
export const Icon = {
  chat: I("M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17A2.5 2.5 0 0 1 4 14.5z"),
  wallet: I("M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3M4 7.5V17a2.5 2.5 0 0 0 2.5 2.5H20V8H6.5A2.5 2.5 0 0 1 4 7.5zM16 14h.5"),
  // 보드: 둥근 정사각형 네 칸. 칸 사이를 넉넉히 띄워, 고른 탭에서 선이 굵어져도 칸끼리 붙지 않는다.
  board: I("M5.5 4h3A1.5 1.5 0 0 1 10 5.5v3A1.5 1.5 0 0 1 8.5 10h-3A1.5 1.5 0 0 1 4 8.5v-3A1.5 1.5 0 0 1 5.5 4zM15.5 4h3A1.5 1.5 0 0 1 20 5.5v3A1.5 1.5 0 0 1 18.5 10h-3A1.5 1.5 0 0 1 14 8.5v-3A1.5 1.5 0 0 1 15.5 4zM5.5 14h3A1.5 1.5 0 0 1 10 15.5v3A1.5 1.5 0 0 1 8.5 20h-3A1.5 1.5 0 0 1 4 18.5v-3A1.5 1.5 0 0 1 5.5 14zM15.5 14h3A1.5 1.5 0 0 1 20 15.5v3A1.5 1.5 0 0 1 18.5 20h-3A1.5 1.5 0 0 1 14 18.5v-3A1.5 1.5 0 0 1 15.5 14z"),
  bell: I("M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"),
  gear: I("M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1.5-2-3.5-2.3.9a7 7 0 0 0-1.7-1L14.5 4h-5l-.5 2.9a7 7 0 0 0-1.7 1L5 7 3 10.500 5 12l-2 1.5 2 3.5 2.3-.9a7 7 0 0 0 1.7 1l.5 2.9h5l.5-2.9a7 7 0 0 0 1.7-1l2.3.9 2-3.500z"),
  plus: I("M12 5v14M5 12h14"),
  list: I("M5 7h14M5 12h14M5 17h14"),
  send: I("M12 19V5M6 11l6-6 6 6"),
  stop: I("M7 7h10v10H7z"),
  close: I("M6 6l12 12M18 6L6 18"),
  back: I("M15 5l-7 7 7 7"),
  trash: I("M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"),
  chevron: I("M9 5l7 7-7 7"),
  phone: I("M8.500 3h7A1.500 1.500 0 0 1 17 4.500v15a1.500 1.500 0 0 1-1.500 1.500h-7A1.500 1.500 0 0 1 7 19.500v-15A1.500 1.500 0 0 1 8.500 3zM11 18h2"),
  bank: I("M4 9.500 12 5l8 4.500M5.500 10v7M10 10v7M14 10v7M18.500 10v7M4 19h16"),
  chart: I("M5 19V11M10 19V5M15 19v-6M20 19V9"),
  coin: I("M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM9.500 10l2.500 5 2.500-5M9 13h6"),
  card: I("M4 7.500A1.500 1.500 0 0 1 5.500 6h13A1.500 1.500 0 0 1 20 7.500v9a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 16.500zM4 10h16"),
  arrowDown: I("M12 5v14M6 13l6 6 6-6"),
  file: I("M7 3.500h7l4 4V19a1.500 1.500 0 0 1-1.500 1.500h-9.500A1.500 1.500 0 0 1 5.500 19V5A1.500 1.500 0 0 1 7 3.500zM14 3.500V8h4"),
  mic: I("M12 4a2.500 2.500 0 0 1 2.500 2.500v5a2.500 2.500 0 0 1-5 0v-5A2.500 2.500 0 0 1 12 4zM6.500 11.500a5.500 5.500 0 0 0 11 0M12 17v3"),
  chevronDown: I("M6 9l6 6 6-6"),
  sparkle: I("M11 4l1.700 4.300L17 10l-4.300 1.700L11 16l-1.700-4.300L5 10l4.300-1.700zM18 14.500l.900 2.100 2.100.900-2.100.900-.900 2.100-.900-2.100-2.100-.900 2.100-.900z"),
  external: I("M13 5h6v6M19 5l-8 8M10 7H6.500A1.500 1.500 0 0 0 5 8.500v9A1.500 1.500 0 0 0 6.500 19h9a1.500 1.500 0 0 0 1.500-1.500V14"),
  image: I("M5.500 5h13A1.500 1.500 0 0 1 20 6.500v11a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 17.500v-11A1.500 1.500 0 0 1 5.500 5zM4 16l4.500-4.500 3.500 3.500 3-3 5 5M9 9.500h.01"),
  copy: I("M9 9h10v11H9zM5 15V4h10"),
  sendNow: I("M20 4L4 11l6 2.500L12.500 20zM10 13.500L20 4"),
  install: I("M12 4v10M8 10.500l4 4 4-4M5 18.500h14"),
  home: I("M4 11l8-6 8 6v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z"),
  car: I("M6 17v2M18 17v2M4 17h16v-4.500l-2-5.500H6l-2 5.500zM7.500 14h.01M16.500 14h.01"),
  gem: I("M6 4h12l3 5-9 11L3 9zM3 9h18M9 4l-1 5 4 11 4-11-1-5"),
  share: I("M12 15V4M8 8l4-4 4 4M6 12v6.500A1.500 1.500 0 0 0 7.500 20h9a1.500 1.500 0 0 0 1.500-1.500V12"),
  more: I("M12 6v.01M12 12v.01M12 18v.01"),
  // 가맹점 유형 (marks.tsx에서 분류마다 하나씩 쓴다)
  utensils: I("M7 3v6.5a2 2 0 0 0 4 0V3M9 3v18M17 21V3c-1.5.8-2.5 2.5-2.5 5v6H17"),
  cup: I("M5 9h11v6a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM16 10.5h1.500a2.5 2.5 0 0 1 0 5H16M8 3v2.5M12 3v2.5"),
  bowl: I("M4 11.5h16a8 8 0 0 1-4.5 7.200V20h-7v-1.300A8 8 0 0 1 4 11.5zM7 8l12-4"),
  cart: I("M3.5 5h2.200l2.300 10h9.600l1.900-7H6.800M9.5 19.5h.01M16.5 19.5h.01"),
  store: I("M4 9.5 5.5 5h13L20 9.5M4 9.5V19h16V9.5M4 9.5a2.670 2.670 0 0 0 5.330 0 2.670 2.670 0 0 0 5.340 0 2.670 2.670 0 0 0 5.330 0M10 19v-4.5h4V19"),
  bus: I("M6 4.5h12A1.5 1.5 0 0 1 19.5 6v10.5h-15V6A1.5 1.5 0 0 1 6 4.5zM4.5 11.5h15M7 16.5V19M17 16.5V19M8 14h.01M16 14h.01"),
  fuel: I("M5 20V6a1.5 1.5 0 0 1 1.5-1.5h6A1.5 1.5 0 0 1 14 6v14M4 20h11M5 10.5h9M14 13h1.500a1.5 1.5 0 0 1 1.5 1.5v2a1.5 1.5 0 0 0 3 0V9l-2.5-2.5"),
  bolt: I("M13 3 5.5 13.5H11L10 21l8-11h-5.500z"),
  bag: I("M5.5 8h13l1 12h-15zM9 8V7a3 3 0 0 1 6 0v1"),
  box: I("M4 8l8-4 8 4v8.500l-8 4-8-4zM4 8l8 4 8-4M12 12v8.500"),
  shirt: I("M8.5 4 4 6.5 5.5 10 8 9v11h8V9l2.5 1L20 6.5 15.5 4a3.5 3.5 0 0 1-7 0z"),
  play: I("M5.5 5h13A1.5 1.5 0 0 1 20 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5v-11A1.5 1.5 0 0 1 5.5 5zM10.5 9.5v5l4-2.5z"),
  cross: I("M9.5 4h5v5.500H20v5h-5.500V20h-5v-5.500H4v-5h5.500z"),
  ticket: I("M4 7h16v3.500a1.5 1.5 0 0 0 0 3V17H4v-3.500a1.5 1.5 0 0 0 0-3zM14 7v2M14 11v2M14 15v2"),
  suitcase: I("M5.5 8h13A1.5 1.5 0 0 1 20 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5v-8A1.5 1.5 0 0 1 5.5 8zM9 8V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M4 13h16"),
  book: I("M5 5.5A1.5 1.5 0 0 1 6.5 4H19v13H6.500A1.5 1.5 0 0 0 5 18.5zM5 18.5A1.5 1.5 0 0 0 6.5 20H19v-3"),
  percent: I("M6 18 18 6M7.5 9.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM16.5 18.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"),
  shield: I("M12 3.5l7 2.5v5.500c0 4.200-2.800 7.300-7 9-4.200-1.700-7-4.800-7-9V6zM9 12l2.200 2.200L15 10.5"),
  receipt: I("M6 3.5h12v17l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5-2 1.5zM9 8.5h6M9 12.5h6"),
  gift: I("M4 9h16v4H4zM5.5 13v7h13v-7M12 9v11M12 9c-1-3-2.200-4.500-3.800-4.500a2.250 2.250 0 0 0 0 4.500zM12 9c1-3 2.200-4.500 3.800-4.500a2.250 2.250 0 0 1 0 4.500z"),
  tag: I("M4 4h7.500l8.500 8.500-7.500 7.500L4 11.5zM8.5 8.5h.01"),
  undo: I("M9 6 5 10l4 4M5 10h9a4.5 4.5 0 0 1 0 9h-2"),
  swap: I("M5 8.5h13M14.5 5 18 8.5 14.5 12M19 15.5H6M9.5 12 6 15.5 9.5 19"),
};

export const Mark = () => (
  <img className="mark" src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" />
);

const TONES = ["blue", "teal", "green", "orange", "purple", "red"];
/**
 * 이름 첫 글자(또는 label)를 넣은 둥근 네모. 색을 주지 않으면 같은 이름은 늘 같은 색이 된다.
 * solid는 색을 가득 채운 모양으로, 금융사 표시에 쓴다.
 */
export function Avatar({ name, icon, tone, label, solid, small, logo }: { name: string; icon?: ReactNode; tone?: string; label?: string; solid?: boolean; small?: boolean; logo?: string }) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  const color = tone ?? TONES[hash % TONES.length];
  return (
    <span className={`avatar${solid ? " solid" : ""}${small ? " sm" : ""}`} data-tone={color} style={{ "--tone": `var(--c-${color})` } as CSSProperties} aria-hidden="true">
      {icon ?? label ?? [...name.trim()][0] ?? "·"}
      {logo && <Logo src={logo} />}
    </span>
  );
}

// 받지 못한 로고는 이 화면이 열려 있는 동안 다시 묻지 않는다.
const missingLogos = new Set<string>();
/** 글자 표시 위에 겹쳐 올리는 로고 그림. 다 받으면 서서히 나타나고, 없으면 글자 표시가 그대로 남는다. */
function Logo({ src }: { src: string }) {
  const [state, setState] = useState<"loading" | "ready" | "missing">(missingLogos.has(src) ? "missing" : "loading");
  if (state === "missing") return null;
  return (
    <span className={`logo${state === "ready" ? " ready" : ""}`}>
      <img src={src} alt="" onLoad={() => setState("ready")} onError={() => { missingLogos.add(src); setState("missing"); }} />
    </span>
  );
}

/** 서버가 계산한 QR 무늬(행마다 0·1 문자열)를 그린다. 스캔이 되도록 늘 흰 바탕에 검은 무늬로 둔다. */
export function QrCode({ rows, label }: { rows: string[]; label: string }) {
  const n = rows.length;
  const d = rows.map((row, y) => [...row].map((cell, x) => (cell === "1" ? `M${x} ${y}h1v1h-1z` : "")).join("")).join("");
  return <div className="qr"><svg viewBox={`-1 -1 ${n + 2} ${n + 2}`} role="img" aria-label={label} shapeRendering="crispEdges"><path d={d} fill="#000" /></svg></div>;
}

/** 움직임을 줄이라고 설정한 기기인지. 그러면 숫자 올리기 같은 연출을 건너뛴다. */
export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** 닫히는 움직임에 걸리는 시간. styles.css의 --t 와 같게 둔다. */
const LEAVE_MS = 200;

/**
 * 닫을 때 바로 사라지지 않고 내려가는 움직임을 보여 준 뒤 닫는다.
 * 돌려주는 close를 부르면 leaving이 참이 되고, 움직임이 끝난 뒤 onClose가 불린다.
 */
export function useLeaving(onClose: () => void) {
  const [leaving, setLeaving] = useState(false);
  const done = useRef(onClose);
  done.current = onClose;
  const close = () => {
    if (leaving) return;
    if (reducedMotion()) return done.current();
    setLeaving(true);
    // 같은 부품이 다시 열릴 수 있으므로 닫은 뒤에는 표시를 되돌려 둔다.
    setTimeout(() => { done.current(); setLeaving(false); }, LEAVE_MS);
  };
  return { leaving, close };
}

/** 아래에서 올라오는 시트. 안에서 닫아야 하면 children을 함수로 주고 받은 close를 부른다. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode | ((close: () => void) => ReactNode) }) {
  const { leaving, close } = useLeaving(onClose);
  return (
    <div className={`sheet-back${leaving ? " leaving" : ""}`} onClick={close}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={close} aria-label="닫기"><Icon.close /></button>
        </div>
        <div className="sheet-body">{typeof children === "function" ? children(close) : children}</div>
      </div>
    </div>
  );
}

/**
 * 옆으로 넘기는 줄을 마우스로 끌어서 넘기게 한다. 손가락으로 미는 것은 브라우저가 원래 해 준다.
 * 끄는 동안에는 자리 맞춤(scroll-snap)을 풀어 손을 따라오게 하고, 놓으면 가장 가까운 칸으로 부드럽게 맞춘다.
 * 조금이라도 끌었으면 누른 것으로 치지 않는다(칸이 버튼이나 링크여도 열리지 않는다).
 */
export function useDragScroll(ref: RefObject<HTMLElement | null>, /** 줄이 화면에 나타났는지. 나중에 그려지는 줄은 이 값이 바뀔 때 다시 붙인다. */ shown = true) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let down = false, moved = false, startX = 0, startLeft = 0, settle: ReturnType<typeof setTimeout> | undefined;
    const release = () => el.classList.remove("dragging");
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      down = true; moved = false; startX = e.clientX; startLeft = el.scrollLeft;
    };
    const onMove = (e: PointerEvent) => {
      if (!down) return;
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) < 6) return;
      if (!moved) { moved = true; clearTimeout(settle); el.classList.add("dragging"); }
      el.scrollLeft = startLeft - dx;
    };
    const onUp = () => {
      if (!down) return;
      down = false;
      if (!moved) return;
      // 칸마다 맞춰질 자리. 가장 가까운 칸으로 가되, 조금만 끌어도(30px) 끈 쪽의 옆 칸으로 넘어간다.
      const pad = parseFloat(getComputedStyle(el).scrollPaddingLeft) || 0, most = el.scrollWidth - el.clientWidth;
      const stops = [...el.children].map((c) => Math.max(0, Math.min(most, (c as HTMLElement).offsetLeft - el.offsetLeft - pad)));
      const nearest = (x: number) => stops.reduce((best, s, i) => (Math.abs(s - x) < Math.abs(stops[best] - x) ? i : best), 0);
      const from = nearest(startLeft), travelled = el.scrollLeft - startLeft;
      let to = nearest(el.scrollLeft);
      if (to === from && Math.abs(travelled) > 30) to = Math.max(0, Math.min(stops.length - 1, from + Math.sign(travelled)));
      el.scrollTo({ left: stops[to] ?? 0, behavior: reducedMotion() ? "auto" : "smooth" });
      // 다 옮겨 간 뒤에 자리 맞춤을 다시 켠다. 먼저 켜면 가까운 칸으로 뚝 끊겨 붙는다.
      settle = setTimeout(release, reducedMotion() ? 0 : 450);
    };
    const onClick = (e: MouseEvent) => {
      if (!moved) return;
      moved = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const noDrag = (e: Event) => e.preventDefault(); // 링크와 그림이 끌려 나오지 않게
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("click", onClick, true);
    el.addEventListener("dragstart", noDrag);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      clearTimeout(settle);
      release();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("click", onClick, true);
      el.removeEventListener("dragstart", noDrag);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [ref, shown]);
}

/** 금액이 바뀌면 이전 값에서 새 값으로 부드럽게 올라간다. 처음 나타날 때도 같다. */
export function CountUp({ value, format }: { value: number; format: (n: number) => string }) {
  const [shown, setShown] = useState(() => (reducedMotion() ? value : 0));
  const from = useRef(shown);
  useEffect(() => {
    if (reducedMotion() || from.current === value) { from.current = value; return setShown(value); }
    const start = performance.now(), begin = from.current, span = 520;
    let frame = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / span);
      const eased = 1 - Math.pow(1 - p, 4); // 빠르게 다가가 천천히 멈춘다
      const next = begin + (value - begin) * eased;
      from.current = next;
      setShown(next);
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <>{format(shown)}</>;
}

/** 데이터를 받는 동안 보여 주는 자리 표시. 빈 화면이 번쩍 바뀌지 않게 한다. */
export function Skeleton({ title }: { title?: string }) {
  return (
    <div className="view" aria-busy="true">
      {title && <header className="top"><h1>{title}</h1></header>}
      <div className="scroll">
        {[132, 188, 104].map((h) => <div className="card skeleton" key={h} style={{ height: h }} />)}
      </div>
    </div>
  );
}

/** disabled: 화면에서 바꿀 수 없는 스위치. 흐리게 보이고 눌리지 않는다. */
export const Switch = ({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) => (
  <button className="switch" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />
);

// ── 마크다운 (채팅 답변용 최소 구현: 문단, 목록, 제목, 표, 굵게, 코드, 링크) ──
// 링크는 http·https 주소만 받고 새 창으로 연다. 열린 페이지가 이 앱의 창을 건드리거나 어디서 왔는지 알지 못하게 한다.
const OUT = { target: "_blank", rel: "noopener noreferrer" } as const;
const LINK = /^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/;
const BARE = /^https?:\/\//;
/** 주소를 읽기 좋게 보여 준다 (%EC%84… 대신 한글). */
const readable = (url: string) => { try { return decodeURI(url); } catch { return url; } };
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>"'`)\]]+)/g).map((t, i) => {
    if (t.startsWith("**") && t.endsWith("**")) return <strong key={i}>{inline(t.slice(2, -2))}</strong>;
    if (t.startsWith("`") && t.endsWith("`")) return <code key={i}>{t.slice(1, -1)}</code>;
    const link = LINK.exec(t);
    if (link) return <a key={i} href={link[2]} {...OUT}>{inline(link[1])}</a>;
    if (BARE.test(t)) {
      // 주소 바로 뒤에 붙은 문장 부호는 주소가 아니다.
      const url = t.replace(/[.,;:!?…]+$/u, "");
      return <Fragment key={i}><a href={url} {...OUT}>{readable(url)}</a>{t.slice(url.length)}</Fragment>;
    }
    return t;
  });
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
    // 한 줄에 링크만 있으면 누르기 쉬운 버튼으로 보여 준다.
    const only = para.length === 1 ? LINK.exec(para[0].trim()) : null;
    if (only) {
      out.push(<p key={i}><a className="btn small weak" href={only[2]} {...OUT}>{only[1]}<Icon.external /></a></p>);
      i = j; continue;
    }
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
export function SeriesChart({ data, kind, format, picked, onPick }: { data: Point[]; kind: "bar" | "line"; format?: Fmt; picked?: string; onPick?: (label: string) => void }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <p className="muted small">표시할 데이터가 없습니다.</p>;
  // 고를 수 있는 차트(onPick)는 고른 항목만 진하게 둔다. 손을 올리면 그 항목이 먼저다.
  const pickedAt = data.findIndex((d) => d.label === picked);
  const lit = hover ?? (pickedAt >= 0 ? pickedAt : null);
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
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role={onPick ? "group" : "img"} aria-label={onPick ? undefined : data.map((d) => `${d.label} ${fmt(d.value, format)}`).join(", ")}>
        <line className="grid" x1={padL} x2={W - padR} y1={y(0)} y2={y(0)} />
        <text x={padL} y={padT + 2}>{fmt(max, format, true)}</text>
        {kind === "line" && <polyline className="line" pathLength={1} points={data.map((d, i) => `${x(i)},${y(d.value)}`).join(" ")} />}
        {data.map((d, i) => {
          const top = Math.min(y(d.value), y(0)), h = Math.max(1, Math.abs(y(d.value) - y(0)));
          return (
            <g key={i}>
              {kind === "bar"
                ? <path className={`bar${lit !== null && lit !== i ? " dim" : ""}`} d={roundedTop(x(i) - barW / 2, top, barW, h, d.value >= 0)} />
                : (hover === i || data.length <= 12) && <circle className="pt" cx={x(i)} cy={y(d.value)} r={hover === i ? 5 : 3.5} />}
              {i % every === 0 && <text x={x(i)} y={H - 6} textAnchor="middle">{shortLabel(d.label)}</text>}
              <rect x={padL + step * i} y={0} width={step} height={H} fill="transparent" onPointerEnter={() => setHover(i)} onPointerDown={() => setHover(i)}
                {...(onPick && {
                  className: "pick", role: "button", tabIndex: 0, "aria-pressed": pickedAt === i, "aria-label": `${shortLabel(d.label)} ${fmt(d.value, format)}`,
                  onClick: () => onPick(d.label), onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(d.label); } },
                })} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export type Pair = { label: string; income: number; spend: number };
export const PAIR_NAMES = { income: "수입", spend: "지출" } as const;

/** 달마다 수입(파랑)과 지출(빨강)을 나란히 세운 막대. 두 계열이라 범례(`PairLegend`)를 제목 옆에 둔다. */
export function PairChart({ data, format }: { data: Pair[]; format?: Fmt }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <p className="muted small">표시할 데이터가 없습니다.</p>;
  // 두 막대가 왼쪽 끝까지 오므로 최댓값 글자와 겹치지 않게 위를 한 줄 비운다.
  const W = 320, H = 158, padL = 4, padR = 4, padT = 18, padB = 22;
  const all = data.flatMap((d) => [d.income, d.spend]);
  const max = Math.max(...all, 0) || 1;
  const min = Math.min(...all, 0);
  const span = max - min || 1;
  const step = (W - padL - padR) / data.length;
  const x = (i: number) => padL + step * i + step / 2;
  const y = (v: number) => padT + (H - padT - padB) * (1 - (v - min) / span);
  const gap = 2, barW = Math.min(16, (step * 0.7 - gap) / 2);
  const every = Math.ceil(data.length / 6);
  const bar = (i: number, v: number, left: number, out: boolean) => v !== 0 && (
    <path className={`bar${out ? " out" : ""}${hover !== null && hover !== i ? " dim" : ""}`}
      d={roundedTop(left, Math.min(y(v), y(0)), barW, Math.max(1, Math.abs(y(v) - y(0))), v >= 0)} />
  );
  const said = (d: Pair) => `${PAIR_NAMES.income} ${fmt(d.income, format)}, ${PAIR_NAMES.spend} ${fmt(d.spend, format)}`;
  return (
    <div className="chart-wrap" onPointerLeave={() => setHover(null)}>
      {hover !== null && (
        // 양 끝 달에서도 말풍선이 카드 밖으로 나가지 않게 가운데 자리를 안쪽으로 묶는다.
        <div className="tip rows" style={{ left: `clamp(64px, ${(x(hover) / W) * 100}%, calc(100% - 64px))`, top: `${(Math.min(y(data[hover].income), y(data[hover].spend), y(0)) / H) * 100}%` }}>
          <span>{data[hover].label}</span>
          <span>{PAIR_NAMES.income} {fmt(data[hover].income, format)}</span>
          <span>{PAIR_NAMES.spend} {fmt(data[hover].spend, format)}</span>
        </div>
      )}
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={data.map((d) => `${d.label} ${said(d)}`).join(", ")}>
        <line className="grid" x1={padL} x2={W - padR} y1={y(0)} y2={y(0)} />
        <text x={padL} y={11}>{fmt(max, format, true)}</text>
        {data.map((d, i) => (
          <g key={i}>
            {bar(i, d.income, x(i) - gap / 2 - barW, false)}
            {bar(i, d.spend, x(i) + gap / 2, true)}
            {i % every === 0 && <text x={x(i)} y={H - 6} textAnchor="middle">{shortLabel(d.label)}</text>}
            <rect x={padL + step * i} y={0} width={step} height={H} fill="transparent" onPointerEnter={() => setHover(i)} onPointerDown={() => setHover(i)} />
          </g>
        ))}
      </svg>
    </div>
  );
}

export const PairLegend = () => (
  <span className="legend"><span><i />{PAIR_NAMES.income}</span><span><i className="out" />{PAIR_NAMES.spend}</span></span>
);

// 데이터 쪽 끝만 4px 둥글리고 기준선 쪽은 직각으로 둔다.
export function roundedTop(x: number, y: number, w: number, h: number, up: boolean) {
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
