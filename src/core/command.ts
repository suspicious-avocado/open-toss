// 바깥 명령(security, powershell, schtasks 등)을 부르는 한 가지 길.
// 테스트는 이 자리에 가짜 실행기를 끼워 넣어 실제 명령을 띄우지 않는다.
import { createInterface } from "node:readline";
import { execFile } from "node:child_process";

export type CommandResult = {
  /** 종료 코드. 명령을 띄우지 못했거나 시간 안에 끝나지 않았으면 null. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** 명령 자체가 없다. */
  missing: boolean;
};
export type CommandOptions = {
  /** 표준 입력으로 넘길 글. 비밀 값은 인자가 아니라 여기로만 넘긴다. */
  input?: string;
  timeoutMs?: number;
  cwd?: string;
  /** 줄 단위로 응답하는 명령은 필요한 응답을 받은 뒤 표준 입력을 닫는다. */
  complete?: (line: string) => boolean;
};
export type CommandRunner = (file: string, args: string[], options?: CommandOptions) => Promise<CommandResult>;

export const runCommand: CommandRunner = (file, args, options = {}) => new Promise((done) => {
  // windowsHide: 창 없이 도는 서버(자동 실행)에서 불러도 검은 창이 뜨지 않게 한다.
  const child = execFile(file, args, { cwd: options.cwd, timeout: options.timeoutMs ?? 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
    const failure = error as (Error & { code?: number | string }) | null;
    done({
      code: failure ? (typeof failure.code === "number" ? failure.code : null) : 0,
      stdout, stderr,
      missing: failure?.code === "ENOENT",
    });
  });
  // 명령이 입력을 다 읽기 전에 끝나도(EPIPE) 결과는 종료 코드로 판단한다.
  child.stdin?.on("error", () => {});
  const complete = options.complete;
  if (complete && child.stdout) {
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (complete(line)) {
        lines.close();
        child.stdin?.end();
      }
    });
    child.stdin?.write(options.input ?? "");
  } else child.stdin?.end(options.input ?? "");
});
