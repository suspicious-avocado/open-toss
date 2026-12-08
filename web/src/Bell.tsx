import { createContext, useContext } from "react";
import { Icon } from "./ui.tsx";

/** 알림 화면을 여는 방법과 안 읽은 알림 수. App이 내려 준다. */
export const AlertsContext = createContext<{ unread: number; open: () => void }>({ unread: 0, open: () => {} });

/** 화면 오른쪽 위의 종 모양 버튼. 안 읽은 알림이 있으면 빨간 점이 붙는다. */
export function BellButton() {
  const { unread, open } = useContext(AlertsContext);
  return (
    <button className="icon-btn bell" aria-label={unread > 0 ? `알림 ${unread}개 안 읽음` : "알림"} onClick={open}>
      <Icon.bell />
      {unread > 0 && <span className="bell-dot" aria-hidden="true" />}
    </button>
  );
}
