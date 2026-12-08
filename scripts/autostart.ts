// 로그인 시 자동 실행을 켜고 끈다.
//   npm run autostart -- on        등록하고 지금 서버를 켠다
//   npm run autostart -- off       등록을 지우고 자동 실행으로 켜진 서버를 끈다
//   npm run autostart -- restart   자동 실행으로 켜진 서버를 다시 켠다
//   npm run autostart              상태 보기
import { resolve } from "node:path";
import { autostartStatus, disableAutostart, enableAutostart, plistPath, restartAutostart } from "../src/server/autostart.ts";

const dataDir = resolve(process.env.OPEN_TOSS_DATA ?? "./data/main");
const command = process.argv[2] ?? "status";

if (command === "on") {
  await enableAutostart(dataDir, true);
  console.log(`자동 실행을 켰습니다. 서버가 지금 켜졌고, 다음부터는 로그인할 때 저절로 켜집니다.\n  데이터 폴더  ${dataDir}\n  기록        ${resolve(dataDir, "server.log")}`);
} else if (command === "off") {
  await disableAutostart(true);
  console.log("자동 실행을 껐습니다. 자동 실행으로 켜진 서버도 껐습니다.");
} else if (command === "restart") {
  console.log((await restartAutostart()) ? "서버를 다시 켰습니다." : "자동 실행으로 켜진 서버가 없습니다. `npm run autostart -- on`으로 먼저 켜 주세요.");
} else if (command === "status") {
  const s = autostartStatus();
  console.log(!s.supported ? "자동 실행은 지금 macOS에서만 지원합니다." : s.enabled ? `자동 실행이 켜져 있습니다. (${plistPath()})` : "자동 실행이 꺼져 있습니다. `npm run autostart -- on`으로 켭니다.");
} else {
  console.error("사용법: npm run autostart -- [on|off|restart|status]");
  process.exit(1);
}
