// 로그인 시 자동 실행을 켜고 끈다. macOS는 launchd, Windows는 작업 스케줄러를 쓴다.
//   npm run autostart -- on        등록하고 지금 서버를 켠다
//   npm run autostart -- off       등록을 지우고 자동 실행으로 켜진 서버를 끈다
//   npm run autostart -- restart   자동 실행으로 켜진 서버를 다시 켠다
//   npm run autostart              상태 보기
// (launch는 Windows에서 로그온할 때 작업 스케줄러가 부르는 명령이다. 직접 부를 일은 없다.)
import { resolve } from "node:path";
import {
  AUTOSTART_UNSUPPORTED, autostartPlace, autostartStatus, disableAutostart, enableAutostart, launchAutostartServer, restartAutostart,
} from "../src/server/autostart.ts";

const dataDir = resolve(process.env.OPEN_TOSS_DATA ?? "./data/main");
const command = process.argv[2] ?? "status";

try {
  if (command === "on") {
    await enableAutostart(dataDir, true);
    console.log(`자동 실행을 켰습니다. 서버가 지금 켜졌고, 다음부터는 로그인할 때 저절로 켜집니다.\n  등록한 곳    ${autostartPlace()}\n  데이터 폴더  ${dataDir}\n  기록        ${resolve(dataDir, "server.log")}`);
  } else if (command === "off") {
    await disableAutostart(true);
    console.log("자동 실행을 껐습니다. 자동 실행으로 켜진 서버도 껐습니다.");
  } else if (command === "restart") {
    console.log((await restartAutostart()) ? "서버를 다시 켰습니다." : "자동 실행으로 켜진 서버가 없습니다. `npm run autostart -- on`으로 먼저 켜 주세요.");
  } else if (command === "status") {
    const s = autostartStatus();
    console.log(!s.supported ? AUTOSTART_UNSUPPORTED : s.enabled ? `자동 실행이 켜져 있습니다. (${autostartPlace()})` : "자동 실행이 꺼져 있습니다. `npm run autostart -- on`으로 켭니다.");
  } else if (command === "launch") {
    if (!launchAutostartServer()) { console.error("자동 실행 설정이 없어 서버를 켜지 않았습니다."); process.exitCode = 1; }
  } else {
    console.error("사용법: npm run autostart -- [on|off|restart|status]");
    process.exitCode = 1;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
