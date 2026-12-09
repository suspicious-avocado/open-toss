// 비밀 저장소. 공동인증서 비밀번호 같은 값을 평문 파일 대신 운영체제가 지키는 곳에 둔다.
//  - macOS   키체인 (/usr/bin/security)
//  - Windows 지금 로그인한 사용자만 풀 수 있는 DPAPI 암호문. 암호문만 ~/.open-toss/secrets 에 둔다
//  - Linux   libsecret (secret-tool). 쓸 수 없으면 소유자만 읽는 파일 ~/.open-toss/<이름>.json
// 값은 명령 인자로 넘기지 않는다. 인자는 같은 컴퓨터의 다른 프로세스가 프로세스 목록에서 볼 수 있다.
// 어느 저장소든 같은 사용자로 도는 프로그램은 값을 읽을 수 있다. 막는 것은 다른 사용자, 백업·동기화로
// 새어 나간 파일, 실수로 공유한 폴더다.
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, posix, win32 } from "node:path";
import { runCommand, type CommandResult, type CommandRunner } from "./command.ts";
import { readPrivate, writePrivate } from "./private-file.ts";

export type SecretBackend = "keychain" | "dpapi" | "secret-service" | "file";
export type SecretStore = {
  backend: SecretBackend;
  /** 값이 없으면 null. 저장소를 읽지 못하면 오류. */
  get(name: string): Promise<string | null>;
  /** 값을 꺼내지 않고 있는지만 본다. */
  has(name: string): Promise<boolean>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
};
export type SecretDeps = {
  platform?: NodeJS.Platform;
  run?: CommandRunner;
  /** ~/.open-toss 에 해당하는 폴더. */
  dir?: string;
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
};

const SERVICE = "open-toss";
const SECURITY = "/usr/bin/security";
const KEYCHAIN_NOT_FOUND = 44;
const MAX_VALUE_LENGTH = 256;

export const BACKEND_LABEL: Record<SecretBackend, string> = {
  keychain: "macOS 키체인",
  dpapi: "Windows 데이터 보호(DPAPI)",
  "secret-service": "Linux 비밀 저장소(libsecret)",
  file: "소유자만 읽는 평문 파일",
};

function checkName(name: string) {
  // 이름은 명령 인자와 파일 이름에 그대로 들어간다.
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error("비밀 이름은 영문 소문자, 숫자, 붙임표만 쓸 수 있습니다.");
}
function checkValue(value: string) {
  if (!value) throw new Error("빈 값은 저장할 수 없습니다.");
  if (value.length > MAX_VALUE_LENGTH) throw new Error("값이 너무 깁니다.");
}

// 저장소에는 UTF-8을 base64로 바꾼 글을 넣는다. 한글이나 따옴표가 든 값도 명령의 입력·출력을 그대로 지나고,
// 줄 끝 문자나 터미널 글자 집합에 따라 값이 달라지지 않는다.
const encode = (value: string) => Buffer.from(value, "utf8").toString("base64");
function decode(text: string): string {
  const clean = text.trim();
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) throw new Error("비밀 저장소의 값을 읽을 수 없습니다. 다시 저장해 주세요.");
  return Buffer.from(clean, "base64").toString("utf8");
}

// 명령의 출력은 오류 글에 싣지 않는다. 종료 코드만 적는다.
function failed(what: string, result: CommandResult): Error {
  if (result.missing) return new Error(`${what}: 필요한 명령을 찾지 못했습니다.`);
  return new Error(`${what} (${result.code === null ? "응답 없음" : `종료 코드 ${result.code}`})`);
}

async function verified(store: Pick<SecretStore, "get">, name: string, value: string) {
  if ((await store.get(name)) !== value) throw new Error("저장한 값을 다시 읽지 못했습니다.");
}

function keychainStore(run: CommandRunner): SecretStore {
  const item = (name: string) => ["-s", SERVICE, "-a", name];
  const store: SecretStore = {
    backend: "keychain",
    async get(name) {
      checkName(name);
      const result = await run(SECURITY, ["find-generic-password", ...item(name), "-w"]);
      if (result.code === KEYCHAIN_NOT_FOUND) return null;
      if (result.code !== 0) throw failed("키체인에서 값을 읽지 못했습니다", result);
      return decode(result.stdout);
    },
    async has(name) {
      checkName(name);
      // -w 없이 부르면 항목의 속성만 나오고 값은 나오지 않는다.
      const result = await run(SECURITY, ["find-generic-password", ...item(name)]);
      if (result.code === KEYCHAIN_NOT_FOUND) return false;
      if (result.code !== 0) throw failed("키체인을 확인하지 못했습니다", result);
      return true;
    },
    async set(name, value) {
      checkName(name);
      checkValue(value);
      // `security add-generic-password -w 값`은 값을 인자로 받는다. 대신 `security -i`를 띄워
      // 같은 명령을 표준 입력으로 건넨다. 값이 base64라 따옴표나 공백을 따로 처리할 일이 없다.
      const result = await run(SECURITY, ["-i"], { input: `add-generic-password -U ${item(name).join(" ")} -w ${encode(value)}\n` });
      if (result.code !== 0) throw failed("키체인에 저장하지 못했습니다", result);
      await verified(store, name, value);
    },
    async delete(name) {
      checkName(name);
      const result = await run(SECURITY, ["delete-generic-password", ...item(name)]);
      if (result.code !== 0 && result.code !== KEYCHAIN_NOT_FOUND) throw failed("키체인에서 지우지 못했습니다", result);
    },
  };
  return store;
}

// PowerShell에는 base64만 오간다. 창의 글자 집합(한국어 Windows는 CP949)이 값을 바꾸지 못하게 한다.
// 스크립트에는 큰따옴표를 쓰지 않는다(인자로 넘길 때 따옴표 처리가 꼬이지 않게).
const dpapiScript = (action: "Protect" | "Unprotect") => [
  "$ErrorActionPreference='Stop'",
  "Add-Type -AssemblyName System.Security",
  "$raw=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())",
  `$done=[Security.Cryptography.ProtectedData]::${action}($raw,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)`,
  "[Console]::Out.Write([Convert]::ToBase64String($done))",
].join(";");

/** Windows에 늘 들어 있는 PowerShell 5.1. PATH에서 찾지 않고 시스템 폴더의 것을 쓴다. */
export const powershellPath = (env: Record<string, string | undefined> = process.env) =>
  win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
export const POWERSHELL_FLAGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];

function dpapiStore(run: CommandRunner, dir: string, env: Record<string, string | undefined>): SecretStore {
  const file = (name: string) => join(dir, "secrets", `${name}.dpapi`);
  const powershell = (action: "Protect" | "Unprotect", input: string) => run(powershellPath(env), [...POWERSHELL_FLAGS, dpapiScript(action)], { input });
  const store: SecretStore = {
    backend: "dpapi",
    async get(name) {
      checkName(name);
      let sealed: string;
      try { sealed = (await readPrivate(file(name), "win32")).toString("utf8"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
      const result = await powershell("Unprotect", sealed.trim());
      // 다른 사용자 계정이나 다른 컴퓨터에서 만든 암호문은 풀리지 않는다.
      if (result.code !== 0) throw failed("저장된 값을 풀지 못했습니다. 이 사용자 계정에서 다시 저장해 주세요", result);
      return decode(result.stdout);
    },
    async has(name) {
      checkName(name);
      return existsSync(file(name));
    },
    async set(name, value) {
      checkName(name);
      checkValue(value);
      const result = await powershell("Protect", encode(value));
      if (result.code !== 0) throw failed("값을 암호화하지 못했습니다", result);
      const sealed = result.stdout.trim();
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(sealed)) throw new Error("값을 암호화하지 못했습니다.");
      await writePrivate(file(name), sealed);
      await verified(store, name, value);
    },
    async delete(name) {
      checkName(name);
      await rm(file(name), { force: true });
    },
  };
  return store;
}

function secretServiceStore(run: CommandRunner, tool: string): SecretStore {
  const item = (name: string) => ["service", SERVICE, "account", name];
  const store: SecretStore = {
    backend: "secret-service",
    async get(name) {
      checkName(name);
      const result = await run(tool, ["lookup", ...item(name)]);
      // 값이 없으면 아무 말 없이 1로 끝난다. 저장소에 닿지 못했을 때는 이유를 적고 끝난다.
      if (result.code === 1 && !result.stderr.trim()) return null;
      if (result.code !== 0) throw failed("비밀 저장소에서 값을 읽지 못했습니다", result);
      return result.stdout.trim() ? decode(result.stdout) : null;
    },
    async has(name) {
      return (await store.get(name)) !== null;
    },
    async set(name, value) {
      checkName(name);
      checkValue(value);
      // secret-tool store는 값을 표준 입력에서 읽는다.
      const result = await run(tool, ["store", "--label", `open-toss ${name}`, ...item(name)], { input: encode(value) });
      if (result.code !== 0) throw failed("비밀 저장소에 저장하지 못했습니다", result);
      await verified(store, name, value);
    },
    async delete(name) {
      checkName(name);
      const result = await run(tool, ["clear", ...item(name)]);
      if (result.code !== 0) throw failed("비밀 저장소에서 지우지 못했습니다", result);
    },
  };
  return store;
}

/** 평문 비밀번호 파일의 모양. 예전부터 쓰던 ibk-cert.json과 같다. */
export async function readPasswordFile(path: string, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  let raw: Buffer;
  try { raw = await readPrivate(path, platform); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  try {
    const parsed = JSON.parse(raw.toString("utf8")) as { password?: unknown };
    const keys = Object.keys(parsed);
    if (keys.length === 1 && typeof parsed.password === "string" && parsed.password) return parsed.password;
  } catch { /* 아래에서 같은 오류로 알린다 */ }
  throw new Error(`${basename(path)}의 내용을 확인하세요.`);
}

function fileStore(dir: string): SecretStore {
  const file = (name: string) => join(dir, `${name}.json`);
  return {
    backend: "file",
    async get(name) {
      checkName(name);
      return readPasswordFile(file(name));
    },
    async has(name) {
      checkName(name);
      return existsSync(file(name));
    },
    async set(name, value) {
      checkName(name);
      checkValue(value);
      await writePrivate(file(name), `${JSON.stringify({ password: value })}\n`);
    },
    async delete(name) {
      checkName(name);
      await rm(file(name), { force: true });
    },
  };
}

function findOnPath(command: string, env: Record<string, string | undefined>, exists: (path: string) => boolean): string | null {
  // Linux에서만 쓴다. 다른 운영체제에서 테스트해도 같은 경로가 나오도록 POSIX 규칙으로 잇는다.
  for (const dir of (env.PATH ?? "").split(":")) {
    if (dir && exists(posix.join(dir, command))) return posix.join(dir, command);
  }
  return null;
}

export function createSecretStore(deps: SecretDeps = {}): SecretStore {
  const platform = deps.platform ?? process.platform;
  const run = deps.run ?? runCommand;
  const dir = deps.dir ?? join(homedir(), ".open-toss");
  const env = deps.env ?? process.env;
  if (platform === "darwin") return keychainStore(run);
  if (platform === "win32") return dpapiStore(run, dir, env);
  if (platform === "linux") {
    // secret-tool이 있어도 로그인 세션의 D-Bus가 없으면(서버, SSH 접속) 저장소에 닿지 못한다.
    const tool = env.DBUS_SESSION_BUS_ADDRESS ? findOnPath("secret-tool", env, deps.exists ?? existsSync) : null;
    if (tool) return secretServiceStore(run, tool);
  }
  return fileStore(dir);
}

let shared: SecretStore | null = null;
/** 이 컴퓨터의 비밀 저장소. */
export const defaultSecretStore = () => (shared ??= createSecretStore());
export const secretBackend = (): SecretBackend => defaultSecretStore().backend;
export const getSecret = (name: string) => defaultSecretStore().get(name);
export const hasSecret = (name: string) => defaultSecretStore().has(name);
export const setSecret = (name: string, value: string) => defaultSecretStore().set(name, value);
export const deleteSecret = (name: string) => defaultSecretStore().delete(name);
