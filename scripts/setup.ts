// 처음 받은 저장소에서도 별도 패키지 없이 실행한다.
import { runCommand } from "../src/core/command.ts";

async function setup() {
  if (Number(process.versions.node.split(".")[0]) < 24) {
    throw new Error("Node.js 24 이상을 설치한 뒤 npm run setup을 다시 실행하세요.");
  }
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("프로젝트 폴더에서 npm run setup으로 실행하세요.");

  // npm 실행 파일을 현재 Node로 열어 Windows에서도 셸 없이 실행한다.
  const step = async (label: string, args: string[]) => {
    console.log(label);
    const result = await runCommand(process.execPath, [npm, ...args], { timeoutMs: 600_000 });
    if (result.code !== 0) {
      const reason = result.code === null ? "명령을 실행하지 못했거나 시간이 초과됐습니다." : "명령이 실패했습니다.";
      throw new Error(`${reason} npm ${args.join(" ")} 명령으로 자세한 오류를 확인하세요.`);
    }
  };

  await step("1/2  필요한 패키지를 설치합니다.", ["install", "--include=dev", "--no-save", "--no-fund"]);
  await step("2/2  앱 화면을 빌드합니다.", ["run", "build"]);
  console.log("설치가 끝났습니다.\n내 거래로 시작하기  npm start\n가짜 데이터로 열기  npm run demo");
}

setup().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
