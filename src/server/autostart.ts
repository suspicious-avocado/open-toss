// 컴퓨터에 로그인하면 open-toss 서버가 저절로 켜지게 하는 기능.
//  - macOS   launchd. ~/Library/LaunchAgents 에 실행 정보를 적은 파일 하나를 두고, 끄면 그 파일을 지운다.
//  - Windows 작업 스케줄러. 지금 사용자가 로그온할 때 도는 작업 하나를 등록한다(관리자 권한이 필요 없다).
//            등록이 막힌 컴퓨터에서는 시작프로그램 폴더에 .cmd 파일을 둔다.
//  - Linux   지원하지 않는다.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { runCommand, type CommandRunner } from "../core/command.ts";
import { POWERSHELL_FLAGS, powershellPath } from "../core/secrets.ts";

export const AUTOSTART_LABEL = "com.open-toss.server";
/** Windows 작업 스케줄러에 등록하는 작업 이름. */
export const WINDOWS_TASK_NAME = "open-toss";
/** 자동 실행이 서버를 켤 때 넘겨 주는 표시. 서버가 "내가 자동 실행으로 켜진 것"임을 안다. */
export const AUTOSTART_ENV = "OPEN_TOSS_AUTOSTART";
// 자동 실행에도 그대로 이어 줄 환경 변수. 데모 표시는 넘기지 않는다(데모는 자동 실행하지 않는다).
const PASS_ENV = ["OPEN_TOSS_PORT", "OPEN_TOSS_HOST", "OPEN_TOSS_COLLECT", "OPEN_TOSS_IBK_HEADED", "OPEN_TOSS_ALLOW_PUBLIC"];
const NODE_FLAG = "--disable-warning=ExperimentalWarning";
const UNSUPPORTED = "자동 실행은 macOS와 Windows에서만 지원합니다. Linux에서는 systemd 사용자 서비스 같은 도구에 `npm start`를 등록해 주세요.";

export type AutostartInput = {
  node: string;
  /** 저장소 폴더 (src/server/main.ts가 있는 곳). */
  root: string;
  dataDir: string;
  /** CLI(claude, codex, tailscale)를 찾을 경로. macOS에서만 쓴다. */
  path: string;
  env: Record<string, string | undefined>;
};
export type AutostartStatus = {
  supported: boolean;
  enabled: boolean;
  /** 지금 이 서버가 자동 실행으로 켜진 것인지. */
  managed: boolean;
};
/** 테스트에서 바꿔 끼우는 것들. 비워 두면 이 컴퓨터의 실제 값을 쓴다. */
export type AutostartDeps = {
  platform?: NodeJS.Platform;
  run?: CommandRunner;
  home?: string;
  env?: Record<string, string | undefined>;
  node?: string;
  root?: string;
  /** 서버를 띄우고 프로세스 번호를 돌려준다. */
  start?: (launch: ServerLaunch) => number | undefined;
  alive?: (pid: number) => boolean;
  /** 작업 스케줄러에 등록할 작업 이름. */
  taskName?: string;
};
export type ServerLaunch = { node: string; args: string[]; cwd: string; env: Record<string, string | undefined>; log: string };

const ROOT = resolve(import.meta.dirname, "../..");
const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function context(deps: AutostartDeps) {
  return {
    platform: deps.platform ?? process.platform,
    run: deps.run ?? runCommand,
    home: deps.home ?? homedir(),
    env: deps.env ?? process.env,
    node: deps.node ?? process.execPath,
    root: deps.root ?? ROOT,
    start: deps.start ?? startDetached,
    alive: deps.alive ?? isAlive,
    taskName: deps.taskName ?? WINDOWS_TASK_NAME,
  };
}
type Context = ReturnType<typeof context>;

/** 자동 실행으로 켜는 서버에 줄 환경 변수. */
function launchEnv(input: Pick<AutostartInput, "dataDir" | "env">): Record<string, string> {
  const env: Record<string, string> = { OPEN_TOSS_DATA: input.dataDir, [AUTOSTART_ENV]: "1" };
  for (const key of PASS_ENV) if (input.env[key]) env[key] = input.env[key]!;
  return env;
}

// ── macOS: launchd ────────────────────────────────────────────────────────
export const plistPath = (home = homedir()) => join(home, "Library", "LaunchAgents", `${AUTOSTART_LABEL}.plist`);

/** launchd에 줄 실행 정보. 비정상 종료 때만 다시 켜고, 30초 안에는 다시 켜지 않는다. */
export function buildPlist(input: AutostartInput): string {
  const env: Record<string, string> = { PATH: input.path, ...launchEnv(input) };
  const args = [input.node, NODE_FLAG, posix.join(input.root, "src", "server", "main.ts")];
  const log = posix.join(input.dataDir, "server.log");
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

const launchctl = async (ctx: Context, args: string[]) => {
  const result = await ctx.run("/bin/launchctl", args);
  return { ok: result.code === 0, out: `${result.stdout}${result.stderr}`.trim() };
};
const domain = () => `gui/${userInfo().uid}`;

// ── Windows: 작업 스케줄러 ────────────────────────────────────────────────
// 작업이 하는 일은 `node scripts/autostart.ts launch` 하나다. 이 명령이 아래 설정 파일을 읽어
// 서버를 창 없이 띄우고 바로 끝난다. 데이터 폴더와 환경 변수를 작업 정의가 아니라 설정 파일에 두는 것은
// 명령줄 따옴표 규칙에 기대지 않기 위해서다.
type WindowsConfig = { node: string; root: string; dataDir: string; env: Record<string, string>; via: "task" | "startup" };

function windowsFiles(ctx: Pick<Context, "home" | "env">) {
  const dir = join(ctx.home, ".open-toss");
  const appData = ctx.env.APPDATA ?? join(ctx.home, "AppData", "Roaming");
  return {
    config: join(dir, "autostart.json"),
    pid: join(dir, "autostart.pid"),
    taskXml: join(dir, "autostart-task.xml"),
    startup: join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "open-toss.cmd"),
  };
}
const system32 = (env: Record<string, string | undefined>, exe: string) => win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows", "System32", exe);
const launcherScript = (root: string) => win32.join(root, "scripts", "autostart.ts");
const serverScript = (root: string) => join(root, "src", "server", "main.ts");

/** 작업의 주인. 도메인(또는 컴퓨터 이름)\사용자 꼴. */
export function windowsUser(env: Record<string, string | undefined>, fallback = () => userInfo().username): string {
  const name = env.USERNAME || fallback();
  return env.USERDOMAIN ? `${env.USERDOMAIN}\\${name}` : name;
}

/**
 * 작업 스케줄러에 등록할 작업 정의.
 * `schtasks /SC ONLOGON`은 모든 사용자의 로그온에 걸리는 작업을 만들어 관리자 권한을 요구한다.
 * 작업 정의에 로그온 조건의 사용자를 나 한 명으로 적으면 일반 사용자도 등록할 수 있다.
 */
export function buildTaskXml(input: { node: string; root: string; user: string }): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>로그인하면 open-toss 서버를 켭니다. 지우려면 open-toss 폴더에서 npm run autostart -- off</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xml(input.user)}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(input.user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(input.node)}</Command>
      <Arguments>${xml(`${NODE_FLAG} "${launcherScript(input.root)}" launch`)}</Arguments>
      <WorkingDirectory>${xml(input.root)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

/** 시작프로그램 폴더에 두는 파일. 작업 스케줄러에 등록하지 못했을 때만 쓴다. */
export function buildStartupCmd(input: { node: string; root: string }): string {
  // 배치 파일 안에서 %는 변수 표시라 두 번 적는다. 경로에 한글이 있어도 읽히도록 글자 집합을 UTF-8로 바꾼다.
  const q = (path: string) => `"${path.replaceAll("%", "%%")}"`;
  return [
    "@echo off",
    "chcp 65001 >nul",
    "rem open-toss 자동 실행. 지우려면 open-toss 폴더에서 npm run autostart -- off",
    `cd /d ${q(input.root)}`,
    `${q(input.node)} ${NODE_FLAG} ${q(launcherScript(input.root))} launch`,
    "",
  ].join("\r\n");
}

function readWindowsConfig(ctx: Context): WindowsConfig | null {
  try {
    const saved = JSON.parse(readFileSync(windowsFiles(ctx).config, "utf8")) as Partial<WindowsConfig>;
    if (typeof saved.node !== "string" || typeof saved.root !== "string" || typeof saved.dataDir !== "string") return null;
    return { node: saved.node, root: saved.root, dataDir: saved.dataDir, env: saved.env ?? {}, via: saved.via === "startup" ? "startup" : "task" };
  } catch {
    return null;
  }
}

function startDetached(launch: ServerLaunch): number | undefined {
  mkdirSync(dirname(launch.log), { recursive: true });
  const log = openSync(launch.log, "a");
  try {
    // detached: 이 명령이 끝나도 서버는 남는다. windowsHide: 서버가 검은 창을 띄우지 않는다.
    const child = spawn(launch.node, launch.args, { cwd: launch.cwd, env: launch.env, detached: true, windowsHide: true, stdio: ["ignore", log, log] });
    child.on("error", () => {}); // 실행 파일이 없으면 pid가 비어 돌아간다. 부른 쪽이 그것으로 실패를 안다.
    child.unref();
    return child.pid;
  } finally {
    closeSync(log);
  }
}

function isAlive(pid: number) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** 설정 파일대로 서버를 띄운다. 로그온할 때 작업 스케줄러가, 또는 on·restart가 부른다. */
function launchWindows(ctx: Context, config: WindowsConfig): number | undefined {
  // 지금 터미널에 걸려 있는 OPEN_TOSS_* 값(데모 표시 등)이 섞이지 않게, 등록할 때 정한 값만 넘긴다.
  const inherited = Object.fromEntries(Object.entries(ctx.env).filter(([key]) => !key.toUpperCase().startsWith("OPEN_TOSS_")));
  const pid = ctx.start({
    node: config.node,
    args: [NODE_FLAG, serverScript(config.root)],
    cwd: config.root,
    env: { ...inherited, ...config.env },
    log: join(config.dataDir, "server.log"),
  });
  const files = windowsFiles(ctx);
  if (pid) writeFileSync(files.pid, String(pid));
  else rmSync(files.pid, { force: true });
  return pid;
}

/** 자동 실행으로 켠 서버를 끈다. 끌 서버가 없으면 false. */
async function stopWindows(ctx: Context, config: WindowsConfig): Promise<boolean> {
  const files = windowsFiles(ctx);
  let pid = 0;
  try { pid = Number(readFileSync(files.pid, "utf8").trim()); } catch { /* 켠 적이 없다 */ }
  rmSync(files.pid, { force: true });
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  // 적어 둔 번호는 재부팅 뒤 다른 프로그램이 쓰고 있을 수 있다. 그 프로세스의 명령줄에 이 저장소의
  // 서버 파일이 있을 때만 끈다. 명령줄은 base64로 받아 창의 글자 집합이 한글 경로를 바꾸지 못하게 한다.
  const probe = await ctx.run(powershellPath(ctx.env), [
    ...POWERSHELL_FLAGS,
    `[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine)))`,
  ]);
  const commandLine = probe.code === 0 ? Buffer.from(probe.stdout.trim(), "base64").toString("utf8") : "";
  if (!commandLine.includes(serverScript(config.root))) return false;
  // /T: 서버가 띄운 Chrome·AI 명령도 함께 끈다.
  const killed = await ctx.run(system32(ctx.env, "taskkill.exe"), ["/PID", String(pid), "/T", "/F"]);
  // 포트가 풀리기 전에 새 서버를 켜면 새 서버가 물러나 버린다. 끝날 때까지 잠깐 기다린다.
  for (let i = 0; i < 50 && ctx.alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  return killed.code === 0;
}

async function enableWindows(ctx: Context, dataDir: string, startNow: boolean) {
  const files = windowsFiles(ctx);
  const previous = readWindowsConfig(ctx);
  mkdirSync(dirname(files.config), { recursive: true });
  // 작업 정의는 UTF-16으로 적는다. 한글이 든 경로도 그대로 등록된다.
  writeFileSync(files.taskXml, Buffer.from(`\ufeff${buildTaskXml({ node: ctx.node, root: ctx.root, user: windowsUser(ctx.env) })}`, "utf16le"));
  const created = await ctx.run(system32(ctx.env, "schtasks.exe"), ["/Create", "/TN", ctx.taskName, "/XML", files.taskXml, "/F"]);
  rmSync(files.taskXml, { force: true });
  if (created.code === 0) {
    rmSync(files.startup, { force: true });
  } else {
    // 회사 정책 등으로 작업 등록이 막힌 컴퓨터. 시작프로그램 폴더는 누구나 쓸 수 있다.
    mkdirSync(dirname(files.startup), { recursive: true });
    writeFileSync(files.startup, buildStartupCmd({ node: ctx.node, root: ctx.root }));
  }
  const config: WindowsConfig = {
    node: ctx.node, root: ctx.root, dataDir: resolve(dataDir),
    env: launchEnv({ dataDir: resolve(dataDir), env: ctx.env }),
    via: created.code === 0 ? "task" : "startup",
  };
  writeFileSync(files.config, JSON.stringify(config, null, 2));
  if (startNow) {
    await stopWindows(ctx, previous ?? config); // 자동 실행으로 켜진 서버가 있으면 내린다
    if (!launchWindows(ctx, config)) throw new Error("자동 실행은 등록했지만 서버를 지금 켜지는 못했습니다.");
  }
}

async function disableWindows(ctx: Context, stopNow: boolean) {
  const files = windowsFiles(ctx);
  const config = readWindowsConfig(ctx);
  await ctx.run(system32(ctx.env, "schtasks.exe"), ["/Delete", "/TN", ctx.taskName, "/F"]); // 없으면 실패하지만 상관없다
  rmSync(files.startup, { force: true });
  rmSync(files.config, { force: true });
  if (stopNow && config) await stopWindows(ctx, config);
}

/** Windows에서 로그온할 때 작업 스케줄러가 부르는 명령. 등록된 설정대로 서버를 창 없이 띄운다. */
export function launchAutostartServer(deps: AutostartDeps = {}): number | undefined {
  const ctx = context(deps);
  const config = ctx.platform === "win32" ? readWindowsConfig(ctx) : null;
  return config ? launchWindows(ctx, config) : undefined;
}

// ── 공통 ──────────────────────────────────────────────────────────────────
export function autostartStatus(deps: AutostartDeps = {}): AutostartStatus {
  const ctx = context(deps);
  const managed = ctx.env[AUTOSTART_ENV] === "1";
  if (ctx.platform === "darwin") return { supported: true, enabled: existsSync(plistPath(ctx.home)), managed };
  if (ctx.platform === "win32") {
    const config = readWindowsConfig(ctx);
    return { supported: true, enabled: !!config && (config.via === "task" || existsSync(windowsFiles(ctx).startup)), managed };
  }
  return { supported: false, enabled: false, managed };
}

/** 자동 실행이 어디에 등록돼 있는지 사람이 읽을 말로. 꺼져 있으면 null. */
export function autostartPlace(deps: AutostartDeps = {}): string | null {
  const ctx = context(deps);
  if (!autostartStatus(deps).enabled) return null;
  if (ctx.platform === "darwin") return plistPath(ctx.home);
  return readWindowsConfig(ctx)?.via === "startup" ? `시작프로그램 폴더의 ${windowsFiles(ctx).startup}` : `작업 스케줄러의 ${ctx.taskName} 작업`;
}

/**
 * 자동 실행을 켠다. startNow면 지금 바로 서버도 켠다.
 * 이미 손으로 켠 서버가 돌고 있을 때는 startNow 없이 불러, 다음 로그인부터 적용한다(같은 포트에 서버 둘이 뜨지 않게).
 */
export async function enableAutostart(dataDir: string, startNow: boolean, deps: AutostartDeps = {}): Promise<AutostartStatus> {
  const ctx = context(deps);
  if (ctx.platform !== "darwin" && ctx.platform !== "win32") throw new Error(UNSUPPORTED);
  if (ctx.env.OPEN_TOSS_DEMO === "1") throw new Error("데모 모드는 자동 실행으로 등록하지 않습니다.");
  if (ctx.platform === "win32") {
    await enableWindows(ctx, dataDir, startNow);
    return autostartStatus(deps);
  }
  const file = plistPath(ctx.home);
  mkdirSync(dirname(file), { recursive: true });
  const next = buildPlist({ node: ctx.node, root: ctx.root, dataDir: resolve(dataDir), path: ctx.env.PATH ?? "/usr/bin:/bin", env: ctx.env });
  if (!existsSync(file) || readFileSync(file, "utf8") !== next) writeFileSync(file, next, { mode: 0o644 });
  if (startNow) {
    await launchctl(ctx, ["bootout", `${domain()}/${AUTOSTART_LABEL}`]); // 예전 설정이 올라와 있으면 내린다
    const res = await launchctl(ctx, ["bootstrap", domain(), file]);
    if (!res.ok) throw new Error(`자동 실행을 등록하지 못했습니다: ${res.out.slice(0, 200)}`);
  }
  return autostartStatus(deps);
}

/** 자동 실행을 끈다. stopNow면 자동 실행으로 켜진 서버도 지금 끈다. */
export async function disableAutostart(stopNow: boolean, deps: AutostartDeps = {}): Promise<AutostartStatus> {
  const ctx = context(deps);
  if (ctx.platform === "win32") {
    await disableWindows(ctx, stopNow);
  } else if (ctx.platform === "darwin") {
    rmSync(plistPath(ctx.home), { force: true });
    if (stopNow) await launchctl(ctx, ["bootout", `${domain()}/${AUTOSTART_LABEL}`]);
  }
  return autostartStatus(deps);
}

/** 자동 실행으로 켜진 서버를 다시 켠다 (코드를 바꾼 뒤 등). 자동 실행이 꺼져 있으면 false. */
export async function restartAutostart(deps: AutostartDeps = {}): Promise<boolean> {
  const ctx = context(deps);
  if (ctx.platform === "darwin") return (await launchctl(ctx, ["kickstart", "-k", `${domain()}/${AUTOSTART_LABEL}`])).ok;
  if (ctx.platform !== "win32") return false;
  const config = readWindowsConfig(ctx);
  if (!config) return false;
  await stopWindows(ctx, config);
  return !!launchWindows(ctx, config);
}

/** 이 운영체제에서 자동 실행을 쓸 수 없을 때 보여 줄 말. */
export const AUTOSTART_UNSUPPORTED = UNSUPPORTED;
