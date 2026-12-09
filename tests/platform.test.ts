// 운영체제마다 다른 부분: Chrome과 Tailscale 찾기, 인증서 개인키를 푸는 별도 프로세스, Windows 자동 실행.
// 운영체제는 인자로 넘겨, 어느 컴퓨터에서 돌려도 세 운영체제의 동작을 모두 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandResult, CommandRunner } from "../src/core/command.ts";
import { runCommand } from "../src/core/command.ts";
import { chromeCandidates, defaultChromePath } from "../src/connectors/chrome-path.ts";
import { seedCbcDecrypt, seedChildEnv } from "../src/connectors/npki.ts";
import {
  autostartPlace, autostartStatus, buildStartupCmd, buildTaskXml, disableAutostart, enableAutostart, launchAutostartServer, restartAutostart,
  windowsUser, AUTOSTART_LABEL, WINDOWS_TASK_NAME, type AutostartDeps, type ServerLaunch,
} from "../src/server/autostart.ts";
import { tailscaleCliPaths } from "../src/server/network.ts";

type Call = { file: string; args: string[] };
const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "", missing: false });
const exit = (code: number): CommandResult => ({ code, stdout: "", stderr: "", missing: false });

function withDir(run: (dir: string) => Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-toss-platform-"));
    try { await run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
}

// ── Chrome · Tailscale ────────────────────────────────────────────────────
const WIN_ENV = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "D:\\profile\\AppData\\Local" };
const WIN_CHROME = {
  machine: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  machine32: "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  user: "D:\\profile\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
};

test("Chrome 찾기: Windows는 Program Files 둘과 사용자 폴더를 차례로 본다", () => {
  assert.deepEqual(chromeCandidates("win32", WIN_ENV), [WIN_CHROME.machine, WIN_CHROME.machine32, WIN_CHROME.user]);
  const pick = (found: string[]) => defaultChromePath({ platform: "win32", env: WIN_ENV, exists: (path) => found.includes(path) });
  assert.equal(pick([WIN_CHROME.machine, WIN_CHROME.user]), WIN_CHROME.machine);
  assert.equal(pick([WIN_CHROME.machine32, WIN_CHROME.user]), WIN_CHROME.machine32);
  assert.equal(pick([WIN_CHROME.user]), WIN_CHROME.user);
  // 하나도 없으면 기본 자리를 돌려줘 오류에 찾던 경로가 보이게 한다.
  assert.equal(pick([]), WIN_CHROME.machine);
  // 환경 변수가 비어 있어도 흔한 자리는 본다.
  assert.deepEqual(chromeCandidates("win32", {}), [WIN_CHROME.machine, WIN_CHROME.machine32]);
});

test("Chrome 찾기: macOS와 Linux의 흔한 자리, 그리고 환경 변수가 먼저", () => {
  const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  assert.equal(defaultChromePath({ platform: "darwin", env: {}, exists: () => true }), mac);
  assert.equal(defaultChromePath({ platform: "darwin", env: {}, exists: () => false }), mac);
  assert.equal(defaultChromePath({ platform: "darwin", env: { HOME: "/srv/me" }, exists: (path) => path.startsWith("/srv/me/") }), `/srv/me${mac}`);

  const linux = (found: string[]) => defaultChromePath({ platform: "linux", env: {}, exists: (path) => found.includes(path) });
  assert.equal(linux(["/usr/bin/chromium", "/usr/bin/google-chrome"]), "/usr/bin/google-chrome");
  assert.equal(linux(["/snap/bin/chromium"]), "/snap/bin/chromium");
  assert.equal(linux(["/usr/bin/chromium-browser"]), "/usr/bin/chromium-browser");
  assert.equal(linux([]), "/usr/bin/chromium");

  for (const platform of ["darwin", "win32", "linux"] as const) {
    assert.equal(defaultChromePath({ platform, env: { ...WIN_ENV, OPEN_TOSS_IBK_CHROME_PATH: " /opt/chrome/chrome " }, exists: () => true }), "/opt/chrome/chrome");
  }
});

test("Tailscale 명령: PATH가 먼저, 그다음 운영체제의 기본 설치 자리", () => {
  assert.deepEqual(tailscaleCliPaths("win32", WIN_ENV), ["tailscale", "C:\\Program Files\\Tailscale\\tailscale.exe"]);
  assert.deepEqual(tailscaleCliPaths("win32", {}), ["tailscale", "C:\\Program Files\\Tailscale\\tailscale.exe"]);
  assert.equal(tailscaleCliPaths("darwin", {})[1], "/Applications/Tailscale.app/Contents/MacOS/Tailscale");
  assert.ok(tailscaleCliPaths("linux", {}).includes("/usr/bin/tailscale"));
  for (const platform of ["darwin", "win32", "linux"] as const) assert.equal(tailscaleCliPaths(platform, {})[0], "tailscale");
});

// ── 인증서 개인키를 푸는 별도 Node ────────────────────────────────────────
test("개인키를 푸는 별도 프로세스: 환경은 비우되 Windows에서는 SystemRoot를 남긴다", () => {
  assert.deepEqual(seedChildEnv("darwin", { NODE_OPTIONS: "--import x", PATH: "/usr/bin" }), {});
  assert.deepEqual(seedChildEnv("linux", { NODE_OPTIONS: "--import x" }), {});
  // Windows의 환경 변수 이름은 대소문자가 섞여 온다.
  assert.deepEqual(seedChildEnv("win32", { SYSTEMROOT: "C:\\Windows", WINDIR: "C:\\Windows", NODE_OPTIONS: "--import x", PATH: "C:\\bin" }), { SystemRoot: "C:\\Windows", windir: "C:\\Windows" });
  assert.deepEqual(seedChildEnv("win32", {}), {});
});

test("개인키를 푸는 별도 프로세스가 이 컴퓨터에서 실제로 켜진다", () => {
  // 같은 방식(비운 환경, legacy provider)으로 암호문을 만든 뒤, 수집기가 쓰는 함수로 푼다.
  const key = randomBytes(16), iv = randomBytes(16);
  const plain = "개인키 자리의 시험 글";
  const script = 'const c=require("node:crypto");const i=JSON.parse(require("node:fs").readFileSync(0,"utf8"));'
    + 'const e=c.createCipheriv("seed-cbc",Buffer.from(i.k,"hex"),Buffer.from(i.v,"hex"));'
    + 'process.stdout.write(Buffer.concat([e.update(i.p,"utf8"),e.final()]).toString("base64"));';
  const sealed = execFileSync(process.execPath, ["--openssl-legacy-provider", "-e", script], {
    input: JSON.stringify({ k: key.toString("hex"), v: iv.toString("hex"), p: plain }), env: seedChildEnv(), windowsHide: true,
  });
  assert.equal(seedCbcDecrypt(key, iv, Buffer.from(sealed.toString("utf8"), "base64")).toString("utf8"), plain);
});

// ── Windows 자동 실행 ─────────────────────────────────────────────────────
const NODE = "C:\\Program Files\\nodejs\\node.exe";
const REPO = "D:\\작업 & 폴더\\open-toss";

/** Windows인 척하는 환경. 홈과 시작프로그램 폴더는 임시 폴더 안에 둔다. */
function windows(dir: string, options: { schtasks?: number; commandLine?: string; env?: Record<string, string> } = {}) {
  const calls: Call[] = [];
  const launches: ServerLaunch[] = [];
  let taskXml = "";
  let nextPid = 4000;
  const run: CommandRunner = async (file, args) => {
    calls.push({ file, args });
    if (file.endsWith("schtasks.exe") && args[0] === "/Create") {
      // 등록하는 순간의 작업 정의를 읽어 둔다. UTF-16(BOM 포함)이어야 한다.
      const raw = readFileSync(args[args.indexOf("/XML") + 1]);
      assert.deepEqual([...raw.subarray(0, 2)], [0xff, 0xfe]);
      taskXml = raw.subarray(2).toString("utf16le");
      return exit(options.schtasks ?? 0);
    }
    if (file.endsWith("powershell.exe")) return ok(Buffer.from(options.commandLine ?? "", "utf8").toString("base64"));
    return ok();
  };
  const deps: AutostartDeps = {
    platform: "win32", run, home: dir, node: NODE, root: REPO,
    env: { SystemRoot: "C:\\Windows", APPDATA: join(dir, "roaming"), USERDOMAIN: "DESKTOP", USERNAME: "tester", ...options.env },
    start: (launch) => { launches.push(launch); return nextPid++; },
    alive: () => false,
  };
  const startup = join(dir, "roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "open-toss.cmd");
  const config = () => JSON.parse(readFileSync(join(dir, ".open-toss", "autostart.json"), "utf8")) as { node: string; root: string; dataDir: string; env: Record<string, string>; via: string };
  return { deps, calls, launches, startup, config, taskXml: () => taskXml, named: (exe: string) => calls.filter((call) => call.file.endsWith(exe)) };
}

test("Windows 작업 정의: 내 로그온에만 걸리고 관리자 권한을 요구하지 않는다", () => {
  const xml = buildTaskXml({ node: NODE, root: REPO, user: "DESKTOP\\tester" });
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-16"?>'));
  assert.match(xml, /<LogonTrigger>\s*<Enabled>true<\/Enabled>\s*<UserId>DESKTOP\\tester<\/UserId>\s*<\/LogonTrigger>/);
  assert.ok(xml.includes("<LogonType>InteractiveToken</LogonType>"));
  assert.ok(xml.includes("<RunLevel>LeastPrivilege</RunLevel>"));
  assert.ok(!xml.includes("HighestAvailable"));
  // 노트북이 배터리로 켜져도 서버는 켜진다.
  assert.ok(xml.includes("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>"));
  assert.ok(xml.includes(`<Command>${NODE}</Command>`));
  // 공백이 든 경로는 따옴표로 묶고, XML에서 뜻이 있는 글자는 바꿔 적는다.
  assert.ok(xml.includes('<Arguments>--disable-warning=ExperimentalWarning "D:\\작업 &amp; 폴더\\open-toss\\scripts\\autostart.ts" launch</Arguments>'));
  assert.ok(xml.includes("<WorkingDirectory>D:\\작업 &amp; 폴더\\open-toss</WorkingDirectory>"));
  assert.ok(!xml.includes("OPEN_TOSS_DEMO"));
  assert.equal(windowsUser({ USERDOMAIN: "DESKTOP", USERNAME: "tester" }), "DESKTOP\\tester");
  assert.equal(windowsUser({}, () => "tester"), "tester");
});

test("Windows 시작프로그램 파일: 경로를 따옴표로 묶고 %는 두 번 적는다", () => {
  const cmd = buildStartupCmd({ node: NODE, root: "D:\\100% 내 것\\open-toss" });
  const lines = cmd.split("\r\n");
  assert.equal(lines[0], "@echo off");
  assert.equal(lines[1], "chcp 65001 >nul");
  assert.ok(lines.includes('cd /d "D:\\100%% 내 것\\open-toss"'));
  assert.ok(lines.includes(`"${NODE}" --disable-warning=ExperimentalWarning "D:\\100%% 내 것\\open-toss\\scripts\\autostart.ts" launch`));
  assert.ok(!cmd.replaceAll("\r\n", "").includes("\n"));
});

test("Windows 자동 실행 켜기: 작업 스케줄러에 등록하고 설정을 적는다", withDir(async (dir) => {
  const win = windows(dir, { env: { OPEN_TOSS_PORT: "9000", OPEN_TOSS_COLLECT: "off", OPEN_TOSS_UNRELATED: "x" } });
  assert.deepEqual(autostartStatus(win.deps), { supported: true, enabled: false, managed: false });
  assert.equal(autostartPlace(win.deps), null);

  const status = await enableAutostart(join(dir, "data"), false, win.deps);
  assert.deepEqual(status, { supported: true, enabled: true, managed: false });
  assert.equal(win.calls.length, 1);
  assert.equal(win.calls[0].file, "C:\\Windows\\System32\\schtasks.exe");
  assert.deepEqual(win.calls[0].args.slice(0, 4), ["/Create", "/TN", WINDOWS_TASK_NAME, "/XML"]);
  assert.equal(win.calls[0].args.at(-1), "/F");
  assert.ok(win.taskXml().includes("<UserId>DESKTOP\\tester</UserId>"));
  assert.ok(win.taskXml().includes("로그인하면 open-toss 서버를 켭니다"));
  // 작업 정의 파일은 등록한 뒤 남기지 않는다.
  assert.equal(existsSync(win.calls[0].args[win.calls[0].args.indexOf("/XML") + 1]), false);

  const config = win.config();
  assert.equal(config.via, "task");
  assert.equal(config.node, NODE);
  assert.equal(config.root, REPO);
  assert.deepEqual(config.env, { OPEN_TOSS_DATA: join(dir, "data"), OPEN_TOSS_AUTOSTART: "1", OPEN_TOSS_PORT: "9000", OPEN_TOSS_COLLECT: "off" });
  assert.equal(existsSync(win.startup), false);
  assert.equal(win.launches.length, 0); // 지금 켜 달라고 하지 않았다
  assert.match(autostartPlace(win.deps)!, /작업 스케줄러/);
}));

test("Windows 자동 실행: 데모 모드는 등록하지 않는다", withDir(async (dir) => {
  const win = windows(dir, { env: { OPEN_TOSS_DEMO: "1" } });
  await assert.rejects(enableAutostart(join(dir, "data"), true, win.deps), /데모 모드/);
  assert.equal(win.calls.length, 0);
  assert.equal(win.launches.length, 0);
  assert.equal(autostartStatus(win.deps).enabled, false);
}));

test("Windows 자동 실행: 작업 등록이 막히면 시작프로그램 폴더에 둔다", withDir(async (dir) => {
  const win = windows(dir, { schtasks: 1 });
  assert.equal((await enableAutostart(join(dir, "data"), false, win.deps)).enabled, true);
  assert.equal(win.config().via, "startup");
  assert.equal(readFileSync(win.startup, "utf8"), buildStartupCmd({ node: NODE, root: REPO }));
  assert.match(autostartPlace(win.deps)!, /시작프로그램/);

  // 나중에 등록이 되면 시작프로그램 파일은 치운다(두 번 켜지지 않게).
  const allowed = windows(dir);
  await enableAutostart(join(dir, "data"), false, allowed.deps);
  assert.equal(allowed.config().via, "task");
  assert.equal(existsSync(win.startup), false);
}));

test("Windows 자동 실행: 지금 켜기는 등록한 값만 넘겨 창 없이 서버를 띄운다", withDir(async (dir) => {
  const win = windows(dir, { env: { OPEN_TOSS_PORT: "9000", PATH: "C:\\bin" } });
  await enableAutostart(join(dir, "data"), true, win.deps);
  assert.equal(win.launches.length, 1);
  const launch = win.launches[0];
  assert.equal(launch.node, NODE);
  assert.equal(launch.args[0], "--disable-warning=ExperimentalWarning");
  assert.equal(launch.args[1], join(REPO, "src", "server", "main.ts"));
  assert.equal(launch.cwd, REPO);
  assert.equal(launch.log, join(dir, "data", "server.log"));
  assert.equal(launch.env.OPEN_TOSS_AUTOSTART, "1");
  assert.equal(launch.env.OPEN_TOSS_DATA, join(dir, "data"));
  assert.equal(launch.env.OPEN_TOSS_PORT, "9000");
  assert.equal(launch.env.PATH, "C:\\bin");
  assert.equal(readFileSync(join(dir, ".open-toss", "autostart.pid"), "utf8"), "4000");

  // 로그온 때 작업 스케줄러가 부르는 명령. 그때 터미널에 걸린 데모 표시나 다른 포트는 섞이지 않는다.
  const atLogon = { ...win.deps, env: { ...win.deps.env, OPEN_TOSS_DEMO: "1", OPEN_TOSS_PORT: "1234", open_toss_host: "0.0.0.0" } };
  assert.equal(launchAutostartServer(atLogon), 4001);
  const second = win.launches[1];
  assert.equal(second.env.OPEN_TOSS_DEMO, undefined);
  assert.equal(second.env.open_toss_host, undefined);
  assert.equal(second.env.OPEN_TOSS_PORT, "9000");
}));

test("Windows 자동 실행: 다시 켜기는 우리 서버일 때만 끄고 새로 띄운다", withDir(async (dir) => {
  const ours = `"${NODE}" --disable-warning=ExperimentalWarning "${join(REPO, "src", "server", "main.ts")}"`;
  const win = windows(dir, { commandLine: ours });
  assert.equal(await restartAutostart(win.deps), false); // 켠 적이 없다
  await enableAutostart(join(dir, "data"), true, win.deps);

  assert.equal(await restartAutostart(win.deps), true);
  const probe = win.named("powershell.exe").at(-1)!;
  assert.ok(probe.args.at(-1)!.includes("ProcessId=4000"));
  assert.deepEqual(win.named("taskkill.exe").map((call) => call.args), [["/PID", "4000", "/T", "/F"]]);
  assert.equal(win.launches.length, 2);
  assert.equal(readFileSync(join(dir, ".open-toss", "autostart.pid"), "utf8"), "4001");

  // 재부팅 뒤 같은 번호를 다른 프로그램이 쓰고 있으면 건드리지 않는다.
  const other = windows(dir, { commandLine: '"C:\\Program Files\\Other\\other.exe" --serve' });
  assert.equal(await restartAutostart(other.deps), true);
  assert.equal(other.named("powershell.exe").length, 1);
  assert.equal(other.named("taskkill.exe").length, 0);
  assert.equal(other.launches.length, 1);
}));

test("Windows 자동 실행 끄기: 등록과 설정을 지우고 켜진 서버를 끈다", withDir(async (dir) => {
  const ours = `"${NODE}" "${join(REPO, "src", "server", "main.ts")}"`;
  const win = windows(dir, { commandLine: ours });
  await enableAutostart(join(dir, "data"), true, win.deps);
  const status = await disableAutostart(true, win.deps);
  assert.deepEqual(status, { supported: true, enabled: false, managed: false });
  assert.deepEqual(win.named("schtasks.exe").at(-1)!.args, ["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"]);
  assert.deepEqual(win.named("taskkill.exe").map((call) => call.args), [["/PID", "4000", "/T", "/F"]]);
  assert.equal(existsSync(join(dir, ".open-toss", "autostart.json")), false);
  assert.equal(existsSync(join(dir, ".open-toss", "autostart.pid")), false);
  assert.equal(launchAutostartServer(win.deps), undefined); // 꺼 둔 뒤에는 로그온해도 켜지 않는다

  // 앱의 설정에서 끌 때는 지금 도는 서버를 건드리지 않는다.
  const quiet = windows(dir, { commandLine: ours });
  await enableAutostart(join(dir, "data"), true, quiet.deps);
  await disableAutostart(false, quiet.deps);
  assert.equal(quiet.named("taskkill.exe").length, 0);
}));

test("자동 실행: macOS는 launchd 그대로, Linux는 지원하지 않는다고 알린다", withDir(async (dir) => {
  const calls: Call[] = [];
  const run: CommandRunner = async (file, args) => { calls.push({ file, args }); return ok(); };
  const mac: AutostartDeps = { platform: "darwin", run, home: dir, node: "/opt/node/bin/node", root: "/srv/open-toss", env: { PATH: "/usr/bin:/bin" } };
  assert.equal((await enableAutostart("/srv/data", true, mac)).enabled, true);
  const plist = readFileSync(join(dir, "Library", "LaunchAgents", `${AUTOSTART_LABEL}.plist`), "utf8");
  assert.ok(plist.includes("<string>/srv/open-toss/src/server/main.ts</string>"));
  assert.deepEqual(calls.map((call) => [call.file, call.args[0]]), [["/bin/launchctl", "bootout"], ["/bin/launchctl", "bootstrap"]]);
  assert.equal(await restartAutostart(mac), true);
  assert.deepEqual(calls.at(-1)!.args.slice(0, 2), ["kickstart", "-k"]);
  assert.equal((await disableAutostart(true, mac)).enabled, false);
  assert.equal(calls.at(-1)!.args[0], "bootout");

  const linux: AutostartDeps = { platform: "linux", run, home: dir, env: {} };
  const before = calls.length;
  assert.deepEqual(autostartStatus(linux), { supported: false, enabled: false, managed: false });
  await assert.rejects(enableAutostart("/srv/data", true, linux), /macOS와 Windows에서만/);
  assert.equal(await restartAutostart(linux), false);
  assert.equal(calls.length, before);
}));

// 아래 둘은 실제 작업 스케줄러·PowerShell·taskkill을 쓴다. Windows에서, 그리고 CI처럼 시스템 명령을 써도 되는 곳에서만 돈다.
// 작업은 시험용 이름으로 등록했다가 바로 지우고, 홈과 시작프로그램 폴더는 임시 폴더로 돌린다.
const SYSTEM = process.platform === "win32" && process.env.OPEN_TOSS_SYSTEM_TESTS === "1";
const SKIP = !SYSTEM && "Windows에서 OPEN_TOSS_SYSTEM_TESTS=1일 때만 확인합니다";

test("Windows 실제 작업 스케줄러: 작업 정의가 받아들여지고 지워진다", { skip: SKIP }, withDir(async (dir) => {
  const taskName = `open-toss-selftest-${process.pid}`;
  const deps: AutostartDeps = { home: dir, taskName, env: { ...process.env, APPDATA: join(dir, "roaming") } };
  const schtasks = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "schtasks.exe");
  try {
    assert.equal((await enableAutostart(join(dir, "data"), false, deps)).enabled, true);
    // 시작프로그램 폴더로 물러나지 않고 작업으로 등록됐어야 한다.
    assert.match(autostartPlace(deps)!, /작업 스케줄러/);
    assert.equal((await runCommand(schtasks, ["/Query", "/TN", taskName])).code, 0);
  } finally {
    await disableAutostart(false, deps);
  }
  assert.notEqual((await runCommand(schtasks, ["/Query", "/TN", taskName])).code, 0);
}));

test("Windows 실제 프로세스: 명령줄로 우리 서버임을 확인한 뒤에만 끈다", { skip: SKIP }, withDir(async (dir) => {
  const root = join(dir, "저장소 폴더");
  const deps: AutostartDeps = { home: dir, root, taskName: `open-toss-selftest-${process.pid}`, env: { ...process.env, APPDATA: join(dir, "roaming") } };
  mkdirSync(join(dir, ".open-toss"), { recursive: true });
  writeFileSync(join(dir, ".open-toss", "autostart.json"), JSON.stringify({ node: process.execPath, root, dataDir: join(dir, "data"), env: {}, via: "task" }));
  // 서버 자리에 아무 일도 하지 않는 Node를 띄운다. 명령줄에 서버 파일 경로가 들어가게 한다.
  const idle = () => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", join(root, "src", "server", "main.ts")], { stdio: "ignore", windowsHide: true });
  const gone = (child: ReturnType<typeof idle>) => new Promise<boolean>((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done(true);
    child.once("exit", () => done(true));
    setTimeout(() => done(false), 15_000).unref();
  });

  const server = idle();
  writeFileSync(join(dir, ".open-toss", "autostart.pid"), String(server.pid));
  try {
    await disableAutostart(true, deps);
    assert.equal(await gone(server), true);
  } finally {
    server.kill();
  }

  // 같은 번호를 다른 프로그램이 쓰고 있는 경우: 명령줄에 서버 파일이 없으면 끄지 않는다.
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  writeFileSync(join(dir, ".open-toss", "autostart.json"), JSON.stringify({ node: process.execPath, root, dataDir: join(dir, "data"), env: {}, via: "task" }));
  writeFileSync(join(dir, ".open-toss", "autostart.pid"), String(other.pid));
  try {
    await disableAutostart(true, deps);
    assert.equal(other.exitCode, null);
    assert.equal(other.signalCode, null);
  } finally {
    other.kill();
  }
}));
