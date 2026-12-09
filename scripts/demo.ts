// 데모 모드로 서버를 켠다 (가짜 데이터, 은행 접속 없음).
// 환경 변수를 셸 문법(`이름=값 명령`)으로 주면 Windows에서 돌지 않으므로 여기서 정한다.
// 저장소(src/core/db.ts)가 불러오는 순간 OPEN_TOSS_DATA를 읽기 때문에, 값을 먼저 정한 뒤 서버를 불러온다.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const DEFAULT_DIR = resolve("./data/demo");
const dir = resolve(process.env.OPEN_TOSS_DATA || DEFAULT_DIR);
const marker = join(dir, "demo-data");
// OPEN_TOSS_DATA가 실제 데이터 폴더를 가리킨 채로 데모를 켜면 실제 금액이 데모 화면에 나오거나
// 가짜 데이터가 실제 원장에 섞인다. 데모가 만든 폴더가 아니면 켜지 않는다.
if (dir !== DEFAULT_DIR && existsSync(join(dir, "open-toss.db")) && !existsSync(marker)) {
  console.error(`데모 모드를 켜지 않았습니다. ${dir} 에는 데모가 만들지 않은 데이터가 있습니다.\nOPEN_TOSS_DATA를 지우거나 빈 폴더로 정한 뒤 다시 실행해 주세요.`);
  process.exit(1);
}
mkdirSync(dir, { recursive: true });
writeFileSync(marker, "데모 모드가 만든 가짜 데이터 폴더입니다.\n");

process.env.OPEN_TOSS_DEMO = "1";
process.env.OPEN_TOSS_COLLECT = "off";
process.env.OPEN_TOSS_DATA = dir;
await import("../src/server/main.ts");
