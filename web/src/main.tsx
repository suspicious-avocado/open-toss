import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./install.ts"; // 설치할 수 있다는 브라우저 신호를 놓치지 않게 가장 먼저 듣는다
import "./styles.css";

createRoot(document.getElementById("root")!).render(<App />);

// 서비스 워커는 HTTPS(또는 localhost)에서만 쓸 수 있다. 개발 서버에서는 화면이 낡지 않도록 등록하지 않는다.
// 브라우저는 서비스 워커가 붙어 있어야 설치할 수 있는 앱으로 보므로 기다리지 않고 바로 등록한다.
// 정적 데모는 보관할 것도 설치할 것도 없으므로 등록하지 않는다.
if (import.meta.env.PROD && !__STATIC_DEMO__ && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => { /* 없어도 앱은 동작한다 */ });
}
