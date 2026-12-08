// 컴퓨터에 로그인하면 open-toss 서버가 저절로 켜지게 하는 기능 (macOS의 launchd 사용).
// 켜면 ~/Library/LaunchAgents 에 실행 정보를 적은 파일 하나를 두고, 끄면 그 파일을 지운다.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";

export const AUTOSTART_LABEL = "com.open-toss.server";
/** launchd가 서버를 켤 때 넘겨 주는 표시. 서버가 "내가 자동 실행으로 켜진 것"임을 안다. */
export const AUTOSTART_ENV = "OPEN_TOSS_AUTOSTART";
// 자동 실행에도 그대로 이어 줄 환경 변수. 데모 표시는 넘기지 않는다(데모는 자동 실행하지 않는다).
const PASS_ENV = ["OPEN_TOSS_PORT", "OPEN_TOSS_HOST", "OPEN_TOSS_COLLECT", "OPEN_TOSS_IBK_HEADED", "OPEN_TOSS_ALLOW_PUBLIC"];

export type AutostartInput = {
  node: string;
  /** 저장소 폴더 (src/server/main.ts가 있는 곳). */
  root: string;
  dataDir: string;
  /** CLI(claude, codex, tailscale)를 찾을 경로. */
  path: string;
  env: Record<string, string | undefined>;
};
export type AutostartStatus = {
  supported: boolean;
  enabled: boolean;
  /** 지금 이 서버가 자동 실행으로 켜진 것인지. */
  managed: boolean;
};

const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export const plistPath = (home = homedir()) => join(home, "Library", "LaunchAgents", `${AUTOSTART_LABEL}.plist`);

/** launchd에 줄 실행 정보. 비정상 종료 때만 다시 켜고, 30초 안에는 다시 켜지 않는다. */
export function buildPlist(input: AutostartInput): string {
  const env: Record<string, string> = { PATH: input.path, OPEN_TOSS_DATA: input.dataDir, [AUTOSTART_ENV]: "1" };
  for (const key of PASS_ENV) if (input.env[key]) env[key] = input.env[key]!;
  const args = [input.node, "--disable-warning=ExperimentalWarning", join(input.root, "src", "server", "main.ts")];
  const log = join(input.dataDir, "server.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${AUTOSTART_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>WorkingDirectory</key><string>${xml(input.root)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`).join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

const ROOT = resolve(import.meta.dirname, "../..");
const defaults = (dataDir: string): AutostartInput => ({ node: process.execPath, root: ROOT, dataDir: resolve(dataDir), path: process.env.PATH ?? "/usr/bin:/bin", env: process.env });

const launchctl = (args: string[]) => new Promise<{ ok: boolean; out: string }>((done) => {
  execFile("/bin/launchctl", args, { timeout: 15_000 }, (err, stdout, stderr) => done({ ok: !err, out: `${stdout}${stderr}`.trim() }));
});
const domain = () => `gui/${userInfo().uid}`;

export function autostartStatus(): AutostartStatus {
  const supported = platform() === "darwin";
  return { supported, enabled: supported && existsSync(plistPath()), managed: process.env[AUTOSTART_ENV] === "1" };
}

/**
 * 자동 실행을 켠다. startNow면 지금 바로 서버도 켠다.
 * 이미 손으로 켠 서버가 돌고 있을 때는 startNow 없이 불러, 다음 로그인부터 적용한다(같은 포트에 서버 둘이 뜨지 않게).
 */
export async function enableAutostart(dataDir: string, startNow: boolean): Promise<AutostartStatus> {
  if (platform() !== "darwin") throw new Error("자동 실행은 지금 macOS에서만 지원합니다.");
  if (process.env.OPEN_TOSS_DEMO === "1") throw new Error("데모 모드는 자동 실행으로 등록하지 않습니다.");
  const file = plistPath();
  mkdirSync(dirname(file), { recursive: true });
  const next = buildPlist(defaults(dataDir));
  if (!existsSync(file) || readFileSync(file, "utf8") !== next) writeFileSync(file, next, { mode: 0o644 });
  if (startNow) {
    await launchctl(["bootout", `${domain()}/${AUTOSTART_LABEL}`]); // 예전 설정이 올라와 있으면 내린다
    const res = await launchctl(["bootstrap", domain(), file]);
    if (!res.ok) throw new Error(`자동 실행을 등록하지 못했습니다: ${res.out.slice(0, 200)}`);
  }
  return autostartStatus();
}

/** 자동 실행을 끈다. stopNow면 자동 실행으로 켜진 서버도 지금 끈다. */
export async function disableAutostart(stopNow: boolean): Promise<AutostartStatus> {
  rmSync(plistPath(), { force: true });
  if (stopNow && platform() === "darwin") await launchctl(["bootout", `${domain()}/${AUTOSTART_LABEL}`]);
  return autostartStatus();
}

/** 자동 실행으로 켜진 서버를 다시 켠다 (코드를 바꾼 뒤 등). */
export async function restartAutostart(): Promise<boolean> {
  return (await launchctl(["kickstart", "-k", `${domain()}/${AUTOSTART_LABEL}`])).ok;
}
