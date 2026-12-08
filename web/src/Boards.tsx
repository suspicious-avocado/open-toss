import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { Avatar, Icon, Widget, type WidgetData } from "./ui.tsx";
import { BellButton } from "./Bell.tsx";
import { Empty } from "./Data.tsx";

type BoardRef = { id: string; title: string; widgetCount: number };
type Board = { id: string; title: string; widgets: WidgetData[] };

const IDEAS = [
  "이번 달 소비 한눈에 보는 대시보드 만들어 줘 (총 소비, 분류별, 일별 추이, 큰 지출 TOP 10)",
  "월별 소득·소비·저축률 추이 대시보드 만들어 줘",
  "투자 현황 대시보드 만들어 줘 (종목별 평가금액, 수익률, 순자산 추이)",
  "구독·고정비만 모아 보는 대시보드 만들어 줘",
];

export function Boards({ version, openId, setOpenId, ask }: { version: number; openId: string | null; setOpenId: (id: string | null) => void; ask: (prompt: string, sendNow?: boolean) => void }) {
  const [list, setList] = useState<BoardRef[] | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState("");

  useEffect(() => { api<BoardRef[]>("/dashboards").then(setList).catch((e) => setError(e.message)); }, [version]);
  useEffect(() => {
    setBoard(null);
    if (openId) api<Board>(`/dashboards/${openId}`).then(setBoard).catch(() => setOpenId(null));
  }, [openId, version, setOpenId]);

  if (openId) {
    return (
      <div className="view">
        <header className="top" style={{ paddingLeft: 6 }}>
          <button className="icon-btn" aria-label="목록으로" onClick={() => setOpenId(null)}><Icon.back /></button>
          <h1>{board?.title ?? ""}</h1>
          <button className="icon-btn" aria-label="대시보드 삭제" onClick={async () => {
            if (!confirm(`"${board?.title}" 대시보드를 삭제할까요?`)) return;
            await api(`/dashboards/${openId}`, { method: "DELETE" });
            setOpenId(null);
            setList(await api("/dashboards"));
          }}><Icon.trash /></button>
        </header>
        <div className="scroll">
          {board?.widgets.map((w, i) => <Widget key={i} w={w} />)}
          {board && <button className="btn weak block" style={{ marginTop: 16 }} onClick={() => ask(`"${board.title}" 대시보드를 고치고 싶어: `)}>채팅으로 고치기</button>}
        </div>
      </div>
    );
  }
  return (
    <div className="view">
      <header className="top">
        <h1>보드</h1>
        <button className="icon-btn" aria-label="새 대시보드" onClick={() => ask("이런 대시보드를 만들어 줘: ")}><Icon.plus /></button>
        <BellButton />
      </header>
      <div className="scroll">
        {error && <div className="err">{error}</div>}
        {list && !list.length && (
          <Empty title="나만의 대시보드를 만들어 보세요" body="보고 싶은 화면을 말로 설명하면 AI가 만들어 드려요. 데이터가 바뀌면 자동으로 갱신됩니다." action="채팅으로 만들기" onAction={() => ask("이런 대시보드를 만들어 줘: ")} />
        )}
        {list && list.length > 0 && (
          <div className="card list">
            {list.map((d) => (
              <button className="row" key={d.id} style={{ width: "100%", textAlign: "left" }} onClick={() => setOpenId(d.id)}>
                <Avatar name={d.title} icon={<Icon.chart />} />
                <div className="main"><div className="title">{d.title}</div><div className="sub">위젯 {d.widgetCount}개</div></div>
                <span className="chev"><Icon.chevron /></span>
              </button>
            ))}
          </div>
        )}
        <div className="section-title">바로 만들기</div>
        <div className="suggest" style={{ marginTop: 0 }}>
          {IDEAS.map((t) => <button key={t} onClick={() => ask(t, true)}>{t}</button>)}
        </div>
      </div>
    </div>
  );
}
