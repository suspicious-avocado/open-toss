import { useEffect, useState } from "react";
import { canPromptInstall, isInAppBrowser, isSamsungInternet, isStandalone, onOpenInstall, platform, promptInstall, snooze, snoozed, wasInstalled, watchInstall } from "./install.ts";
import { Icon, Mark, useLeaving } from "./ui.tsx";

/**
 * 브라우저로 들어온 사람에게 홈 화면에 추가하라고 권하는 아래쪽 시트.
 * 바로 설치할 수 있는 브라우저에서는 버튼 한 번으로 설치 창을 띄우고, 아이폰처럼 그럴 수 없는 곳에서는 누르는 순서를 보여 준다.
 */
export function InstallSheet() {
  const [, refresh] = useState(0);
  const [open, setOpen] = useState(false);
  const [forced, setForced] = useState(false); // 설정에서 직접 연 경우에는 "나중에"를 눌렀어도 보여 준다
  const [busy, setBusy] = useState(false);
  const os = platform();

  useEffect(() => {
    // 화면이 자리 잡은 뒤에 올린다.
    const timer = setTimeout(() => setOpen(true), 1200);
    // 브라우저의 설치 신호는 한참 뒤에 올 수도 있다. 오면 닫아 둔 안내도 설치 버튼과 함께 다시 올린다.
    const unwatch = watchInstall(() => { refresh((n) => n + 1); if (canPromptInstall()) setOpen(true); });
    const unopen = onOpenInstall(() => { setForced(true); setOpen(true); });
    return () => { clearTimeout(timer); unwatch(); unopen(); };
  }, []);

  const ready = canPromptInstall();
  const kind = ready ? "direct" : "manual";
  const inApp = !ready && isInAppBrowser();
  const { leaving, close: leave } = useLeaving(() => { setOpen(false); setForced(false); });
  if (!open || isStandalone() || wasInstalled()) return null;
  // 폰·태블릿에는 늘 권하고, 컴퓨터에서는 바로 설치할 수 있을 때만 권한다.
  if (!forced && (snoozed(kind) || (os === "other" && !ready))) return null;
  const close = () => { snooze(kind); leave(); };

  return (
    <div className={`sheet-back${leaving ? " leaving" : ""}`} onClick={close}>
      <div className="sheet install" role="dialog" aria-label="홈 화면에 추가" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-body" style={{ paddingTop: 22 }}>
          <span className="install-mark"><Mark /></span>
          <h2>홈 화면에 추가하고 더 편하게 사용해 보세요</h2>
          <p className="note" style={{ marginTop: 8, fontSize: 15 }}>앱처럼 한 번에 열리고, 주소창 없이 화면을 넓게 씁니다.</p>

          {inApp && <p className="note" style={{ marginTop: 14, fontSize: 15 }}>지금 열린 곳은 다른 앱 안의 브라우저라 홈 화면에 추가할 수 없어요. 메뉴에서 <strong>다른 브라우저로 열기</strong>를 눌러 Chrome·삼성 인터넷·Safari로 연 뒤 다시 시도해 주세요.</p>}
          {!ready && !inApp && os === "ios" && (
            <ol className="install-steps">
              <li><span className="avatar"><Icon.share /></span><span>화면 아래(또는 위)의 <strong>공유</strong> 버튼을 누르고</span></li>
              <li><span className="avatar"><Icon.plus /></span><span><strong>홈 화면에 추가</strong>를 고르면 끝이에요</span></li>
            </ol>
          )}
          {!ready && !inApp && os !== "ios" && isSamsungInternet() && (
            <ol className="install-steps">
              <li><span className="avatar"><Icon.arrowDown /></span><span>주소창 옆의 <strong>설치(⤓)</strong> 아이콘을 누르거나</span></li>
              <li><span className="avatar"><Icon.list /></span><span>아래 <strong>메뉴(≡)</strong> → <strong>현재 페이지 추가</strong> → <strong>홈 화면</strong>을 고르면 끝이에요</span></li>
            </ol>
          )}
          {!ready && !inApp && os !== "ios" && !isSamsungInternet() && (
            <ol className="install-steps">
              <li><span className="avatar"><Icon.more /></span><span>브라우저 <strong>메뉴(⋮)</strong>를 열고</span></li>
              <li><span className="avatar"><Icon.plus /></span><span><strong>앱 설치</strong> 또는 <strong>홈 화면에 추가</strong>를 고르면 끝이에요</span></li>
            </ol>
          )}
          {!ready && !inApp && os !== "ios" && window.isSecureContext && <p className="note" style={{ marginTop: 12 }}>잠시 뒤 브라우저가 준비되면 이 안내에 바로 설치 버튼이 나타나요.</p>}

          {ready ? (
            <button className="btn primary block" style={{ marginTop: 22 }} disabled={busy} onClick={async () => {
              setBusy(true);
              const done = await promptInstall().catch(() => false);
              setBusy(false);
              if (done) leave();
            }}>홈 화면에 추가</button>
          ) : (
            <button className="btn primary block" style={{ marginTop: 22 }} onClick={close}>확인했어요</button>
          )}
          <button className="btn block ghost" style={{ marginTop: 8 }} onClick={close}>나중에</button>
        </div>
      </div>
    </div>
  );
}
