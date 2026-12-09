// 예약 작업과 터미널에서 같은 명령을 쓴다. 로그에는 처리 건수만 남긴다.
import { collectStatus, runIbkCollect } from "../src/collect/run.ts";

function flag(name: string, args: string[]) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} 값이 필요합니다.`);
  return value;
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const known = new Set(["--check", "--from", "--to"]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) continue;
    if (!known.has(arg)) throw new Error("사용법: npm run collect:ibk -- [--check] [--from YYYYMMDD] [--to YYYYMMDD]");
    if (arg !== "--check") i += 1;
  }
  const status = await runIbkCollect({
    trigger: "cli", check, from: flag("--from", args), to: flag("--to", args),
  });
  if (status.state === "running") {
    console.log("이미 수집이 진행 중입니다.");
    return;
  }
  // 기관마다 따로 돌기 때문에 일부만 실패할 수 있다. 성공한 쪽의 요약도 함께 보인다.
  if (status.state === "error") {
    if (status.summary) console.log(status.summary);
    throw new Error(status.error ?? "수집에 실패했습니다.");
  }
  console.log(status.summary ?? collectStatus().summary ?? "완료");
}

main().catch((error: Error) => { console.error(error.message); process.exitCode = 1; });
