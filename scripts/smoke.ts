// 데모 서버가 실제로 켜지는지 확인한다. 빈 포트와 임시 데이터 폴더로 켜고, /api/session에 물어본 뒤 끈다.
// CI가 Windows·macOS·Linux에서 같은 명령(`npm run smoke`)으로 돌린다. 셸 문법에 기대지 않는다.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TIMEOUT_MS = 60_000;

const freePort = () => new Promise<number>((done, fail) => {
  const probe = createServer();
  probe.once("error", fail);
  probe.listen(0, "127.0.0.1", () => {
    const address = probe.address();
    probe.close(() => (address && typeof address === "object" ? done(address.port) : fail(new Error("빈 포트를 찾지 못했습니다."))));
  });
});

const port = Number(process.env.OPEN_TOSS_PORT) || await freePort();
const dataDir = process.env.OPEN_TOSS_DATA ? resolve(process.env.OPEN_TOSS_DATA) : mkdtempSync(join(tmpdir(), "open-toss-smoke-"));
const base = `http://127.0.0.1:${port}`;

const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "scripts", "demo.ts")], {
  cwd: ROOT,
  env: { ...process.env, OPEN_TOSS_PORT: String(port), OPEN_TOSS_DATA: dataDir, OPEN_TOSS_HOST: "127.0.0.1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
server.stdout.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
server.stderr.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
const exited = new Promise<number | null>((done) => server.once("exit", (code) => done(code)));
let exitCode: number | null | undefined;
void exited.then((code) => { exitCode = code; });

async function check() {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    // 포트가 이미 쓰이고 있으면 서버는 조용히 물러난다. 그때 다른 프로그램의 답을 우리 것으로 착각하지 않는다.
    if (exitCode !== undefined) throw new Error(`서버가 먼저 끝났습니다 (종료 코드 ${exitCode}).`);
    try {
      const response = await fetch(`${base}/api/session`, { signal: AbortSignal.timeout(2_000) });
      const session = await response.json() as { mode?: string };
      if (!response.ok || session.mode !== "demo") throw new Error(`/api/session 응답이 다릅니다: ${response.status} ${JSON.stringify(session)}`);
      break;
    } catch (error) {
      const refused = error instanceof TypeError || (error as Error).name === "TimeoutError";
      if (!refused || Date.now() > deadline) throw error;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  // 빌드한 화면이 있으면 그것도 내보내는지 본다.
  if (existsSync(join(ROOT, "web", "dist", "index.html"))) {
    const page = await fetch(`${base}/`, { signal: AbortSignal.timeout(5_000) });
    if (!page.ok || !(page.headers.get("content-type") ?? "").includes("text/html")) throw new Error(`첫 화면 응답이 다릅니다: ${page.status}`);
  }
}

let failure: Error | null = null;
try { await check(); } catch (error) { failure = error as Error; }
server.kill();
await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
// Windows는 프로세스가 끝난 직후 잠깐 DB 파일을 놓지 않을 수 있다. 몇 번 다시 해 보고, 그래도 안 되면 그대로 둔다.
if (!process.env.OPEN_TOSS_DATA) { try { rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 임시 폴더 */ } }

if (failure) {
  console.error(`데모 서버 확인 실패: ${failure.message}`);
  if (output.trim()) console.error(`── 서버 출력 ──\n${output.trim().replace(/token=[\w-]+/g, "token=…")}`);
  process.exit(1);
}
console.log(`데모 서버 확인 완료 (포트 ${port}, /api/session → demo)`);
