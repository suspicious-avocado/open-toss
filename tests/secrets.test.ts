// 비밀 저장소와 공동인증서 비밀번호 찾기. 실제 키체인·PowerShell·secret-tool 대신 가짜 실행기를 끼워 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandResult, CommandRunner } from "../src/core/command.ts";
import { privateFileProblem, readPrivate } from "../src/core/private-file.ts";
import { createSecretStore, type SecretBackend, type SecretStore } from "../src/core/secrets.ts";
import { CERT_SECRET, credentialPaths, credentialStatus, loadIbkSecrets, migrateLegacyPassword } from "../src/collect/credentials.ts";

const POSIX = process.platform !== "win32";
// 따옴표·공백·역슬래시·한글이 섞여도 그대로 돌아와야 한다.
const VALUE = '가짜 "비밀" \\ 값 1!';
const ENCODED = Buffer.from(VALUE, "utf8").toString("base64");

type Call = { file: string; args: string[]; input?: string };
const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "", missing: false });
const exit = (code: number, stderr = ""): CommandResult => ({ code, stdout: "", stderr, missing: false });

function withDir(run: (dir: string) => Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-toss-secrets-"));
    try { await run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
}

/** 값이 명령 인자에 그대로도, base64로도 실리지 않았는지 본다. */
function assertNotInArgs(calls: Call[]) {
  assert.ok(calls.length > 0);
  for (const call of calls) {
    for (const arg of [call.file, ...call.args]) {
      assert.ok(!arg.includes(VALUE), "값이 인자에 실렸습니다");
      assert.ok(!arg.includes(ENCODED), "값이 인자에 실렸습니다");
    }
  }
}

/** /usr/bin/security 흉내. 항목은 메모리에만 둔다. */
function fakeKeychain() {
  const items = new Map<string, string>();
  const calls: Call[] = [];
  const run: CommandRunner = async (file, args, options) => {
    calls.push({ file, args, input: options?.input });
    assert.equal(file, "/usr/bin/security");
    if (args[0] === "-i") {
      const line = /^add-generic-password -U -s (\S+) -a (\S+) -w (\S+)\n$/.exec(options?.input ?? "");
      if (!line) return exit(1);
      items.set(`${line[1]}/${line[2]}`, line[3]);
      return ok();
    }
    const key = `${args[args.indexOf("-s") + 1]}/${args[args.indexOf("-a") + 1]}`;
    if (!items.has(key)) return exit(44);
    if (args[0] === "find-generic-password") return ok(args.includes("-w") ? `${items.get(key)}\n` : 'class: "genp"\n');
    if (args[0] === "delete-generic-password") { items.delete(key); return ok(); }
    return exit(2);
  };
  return { run, calls, items };
}

/** PowerShell의 DPAPI 흉내. 바이트를 뒤집는 것으로 암호화를 대신한다. */
function fakePowershell() {
  const calls: Call[] = [];
  const run: CommandRunner = async (file, args, options) => {
    calls.push({ file, args, input: options?.input });
    assert.match(file, /powershell\.exe$/);
    const script = args.at(-1) ?? "";
    assert.ok(!script.includes('"'), "스크립트에 큰따옴표가 있으면 인자로 넘길 때 깨집니다");
    const bytes = Buffer.from(options?.input ?? "", "base64");
    if (!bytes.length || !/::(Protect|Unprotect)\(/.test(script)) return exit(1);
    return ok(Buffer.from(bytes).reverse().toString("base64"));
  };
  return { run, calls };
}

/** secret-tool 흉내. */
function fakeSecretTool() {
  const items = new Map<string, string>();
  const calls: Call[] = [];
  const run: CommandRunner = async (file, args, options) => {
    calls.push({ file, args, input: options?.input });
    const key = args.slice(args.indexOf("service")).join(" ");
    if (args[0] === "store") { items.set(key, options?.input ?? ""); return ok(); }
    if (args[0] === "lookup") return items.has(key) ? ok(items.get(key)) : exit(1);
    if (args[0] === "clear") { items.delete(key); return ok(); }
    return exit(2);
  };
  return { run, calls, items };
}

/** 메모리에만 있는 저장소. 비밀번호를 찾는 순서를 볼 때 쓴다. */
function memoryStore(backend: SecretBackend = "keychain"): SecretStore & { values: Map<string, string>; reads: number } {
  const values = new Map<string, string>();
  const store = {
    backend, values, reads: 0,
    async get(name: string) { store.reads += 1; return values.get(name) ?? null; },
    async has(name: string) { return values.has(name); },
    async set(name: string, value: string) { values.set(name, value); },
    async delete(name: string) { values.delete(name); },
  };
  return store;
}

/** 인증서 두 파일과(원하면) 예전 비밀번호 파일이 있는 ~/.open-toss 흉내. */
function fakeHome(dir: string, legacyPassword?: string) {
  const paths = credentialPaths(dir);
  mkdirSync(paths.certDir, { recursive: true });
  writeFileSync(paths.cert, "인증서", { mode: 0o600 });
  writeFileSync(paths.key, "개인키", { mode: 0o600 });
  if (legacyPassword !== undefined) writeFileSync(paths.legacyPassword, JSON.stringify({ password: legacyPassword }), { mode: 0o600 });
  return paths;
}

test("운영체제마다 맞는 저장소를 고른다", () => {
  const none = () => false;
  assert.equal(createSecretStore({ platform: "darwin" }).backend, "keychain");
  assert.equal(createSecretStore({ platform: "win32" }).backend, "dpapi");
  const onPath = (path: string) => path === "/usr/bin/secret-tool";
  assert.equal(createSecretStore({ platform: "linux", env: { PATH: "/usr/local/bin:/usr/bin", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus" }, exists: onPath }).backend, "secret-service");
  // secret-tool이 없거나 로그인 세션이 없으면(서버, SSH) 파일로 물러난다.
  assert.equal(createSecretStore({ platform: "linux", env: { PATH: "/usr/bin", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus" }, exists: none }).backend, "file");
  assert.equal(createSecretStore({ platform: "linux", env: { PATH: "/usr/bin" }, exists: onPath }).backend, "file");
  assert.equal(createSecretStore({ platform: "freebsd", env: {}, exists: none }).backend, "file");
});

test("macOS: 키체인에 넣고 꺼내고 지운다. 값은 표준 입력으로만 넘긴다", async () => {
  const fake = fakeKeychain();
  const store = createSecretStore({ platform: "darwin", run: fake.run });
  assert.equal(await store.get(CERT_SECRET), null);
  assert.equal(await store.has(CERT_SECRET), false);

  await store.set(CERT_SECRET, VALUE);
  assert.equal(await store.get(CERT_SECRET), VALUE);
  assert.equal(await store.has(CERT_SECRET), true);
  assertNotInArgs(fake.calls);
  const added = fake.calls.find((call) => call.args[0] === "-i")!;
  assert.deepEqual(added.args, ["-i"]);
  assert.equal(added.input, `add-generic-password -U -s open-toss -a ${CERT_SECRET} -w ${ENCODED}\n`);
  // 있는지만 볼 때는 값을 내놓는 -w를 붙이지 않는다.
  assert.ok(fake.calls.some((call) => call.args[0] === "find-generic-password" && !call.args.includes("-w")));

  await store.delete(CERT_SECRET);
  assert.equal(await store.get(CERT_SECRET), null);
  await store.delete(CERT_SECRET); // 없는 것을 지워도 오류가 아니다
});

test("macOS: 키체인이 응답하지 않으면 값 없이 오류로 알린다", async () => {
  const store = createSecretStore({ platform: "darwin", run: async () => exit(51, `거부됨 ${VALUE}`) });
  await assert.rejects(store.get(CERT_SECRET), (error: Error) => /키체인/.test(error.message) && !error.message.includes(VALUE));
  await assert.rejects(store.set(CERT_SECRET, VALUE), (error: Error) => /키체인/.test(error.message) && !error.message.includes(VALUE));
});

test("Windows: DPAPI 암호문만 파일에 두고, 값은 인자에 싣지 않는다", withDir(async (dir) => {
  const fake = fakePowershell();
  const store = createSecretStore({ platform: "win32", run: fake.run, dir, env: { SystemRoot: "C:\\Windows" } });
  assert.equal(await store.get(CERT_SECRET), null);
  assert.equal(fake.calls.length, 0); // 파일이 없으면 PowerShell을 띄우지 않는다

  await store.set(CERT_SECRET, VALUE);
  assertNotInArgs(fake.calls);
  assert.equal(fake.calls[0].file, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.ok(fake.calls[0].args.includes("-NoProfile") && fake.calls[0].args.includes("-NonInteractive"));
  assert.match(fake.calls[0].args.at(-1)!, /ProtectedData\]::Protect\(.*CurrentUser/);
  assert.equal(fake.calls[0].input, ENCODED);

  const saved = readFileSync(join(dir, "secrets", `${CERT_SECRET}.dpapi`), "utf8");
  assert.equal(saved, Buffer.from(VALUE, "utf8").reverse().toString("base64")); // 가짜 암호문 그대로
  assert.ok(!saved.includes(VALUE) && !saved.includes(ENCODED));

  assert.equal(await store.has(CERT_SECRET), true);
  assert.equal(await store.get(CERT_SECRET), VALUE);
  assert.match(fake.calls.at(-1)!.args.at(-1)!, /ProtectedData\]::Unprotect\(/);
  await store.delete(CERT_SECRET);
  assert.equal(await store.has(CERT_SECRET), false);
}));

test("Windows: 다른 계정에서 만든 암호문은 풀지 못한다고 알린다", withDir(async (dir) => {
  mkdirSync(join(dir, "secrets"));
  writeFileSync(join(dir, "secrets", `${CERT_SECRET}.dpapi`), "AAAA");
  const store = createSecretStore({ platform: "win32", run: async () => exit(1), dir, env: {} });
  await assert.rejects(store.get(CERT_SECRET), /풀지 못했습니다/);
}));

test("Linux: secret-tool에 표준 입력으로 넘기고, 값이 없으면 null", async () => {
  const fake = fakeSecretTool();
  const store = createSecretStore({
    platform: "linux", run: fake.run,
    env: { PATH: "/usr/bin", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus" }, exists: (path) => path === "/usr/bin/secret-tool",
  });
  assert.equal(await store.get(CERT_SECRET), null);
  await store.set(CERT_SECRET, VALUE);
  assert.equal(await store.get(CERT_SECRET), VALUE);
  assert.equal(await store.has(CERT_SECRET), true);
  assertNotInArgs(fake.calls);
  const stored = fake.calls.find((call) => call.args[0] === "store")!;
  assert.equal(stored.file, "/usr/bin/secret-tool");
  assert.deepEqual(stored.args.slice(-4), ["service", "open-toss", "account", CERT_SECRET]);
  assert.equal(stored.input, ENCODED);
  await store.delete(CERT_SECRET);
  assert.equal(await store.has(CERT_SECRET), false);

  // 저장소에 닿지 못한 것(이유를 적고 끝남)을 "값이 없음"으로 착각하지 않는다.
  const broken = createSecretStore({
    platform: "linux", run: async () => exit(1, "Cannot autolaunch D-Bus"),
    env: { PATH: "/usr/bin", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus" }, exists: () => true,
  });
  await assert.rejects(broken.get(CERT_SECRET), /읽지 못했습니다/);
});

test("저장소가 없으면 소유자만 읽는 파일에 예전과 같은 모양으로 둔다", withDir(async (dir) => {
  const store = createSecretStore({ platform: "linux", dir, env: {}, exists: () => false });
  assert.equal(store.backend, "file");
  assert.equal(await store.get(CERT_SECRET), null);
  await store.set(CERT_SECRET, VALUE);
  const file = join(dir, `${CERT_SECRET}.json`);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { password: VALUE });
  if (POSIX) assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(await store.get(CERT_SECRET), VALUE);
  writeFileSync(file, JSON.stringify({ password: VALUE, extra: 1 }));
  await assert.rejects(store.get(CERT_SECRET), /내용을 확인하세요/);
  await store.delete(CERT_SECRET);
  assert.equal(await store.has(CERT_SECRET), false);
}));

test("이름과 값을 가려 받는다", async () => {
  const fake = fakeKeychain();
  const store = createSecretStore({ platform: "darwin", run: fake.run });
  await assert.rejects(store.set("../밖", VALUE), /이름/);
  await assert.rejects(store.get("a b"), /이름/);
  await assert.rejects(store.set(CERT_SECRET, ""), /빈 값/);
  assert.equal(fake.calls.length, 0);
});

test("인증서 파일 권한: POSIX는 소유자만, Windows는 보통 파일인지만 본다", () => {
  const mine = { isFile: true, mode: 0o100600, uid: 501 };
  assert.equal(privateFileProblem(mine, "darwin", 501), null);
  assert.equal(privateFileProblem(mine, "linux", 501), null);
  assert.match(privateFileProblem({ ...mine, mode: 0o100644 }, "linux", 501)!, /소유자만/);
  assert.match(privateFileProblem({ ...mine, mode: 0o100640 }, "darwin", 501)!, /소유자만/);
  assert.match(privateFileProblem(mine, "linux", 502)!, /소유자만/);
  // Windows에서는 권한 비트가 늘 0o666으로 보이고 uid도 없다.
  assert.equal(privateFileProblem({ isFile: true, mode: 0o100666, uid: 0 }, "win32", undefined), null);
  assert.match(privateFileProblem({ isFile: false, mode: 0o40700, uid: 0 }, "win32", undefined)!, /소유자만/);
});

test("인증서 파일 읽기: 다른 사람이 읽을 수 있는 파일은 POSIX에서 거절한다", withDir(async (dir) => {
  const file = join(dir, "signCert.der");
  writeFileSync(file, "내용", { mode: 0o600 });
  assert.equal((await readPrivate(file)).toString("utf8"), "내용");
  assert.equal((await readPrivate(file, "win32")).toString("utf8"), "내용");
  await assert.rejects(readPrivate(dir, "win32")); // 폴더는 어디서도 읽지 않는다
  if (POSIX) {
    chmodSync(file, 0o644);
    await assert.rejects(readPrivate(file, "linux"), /소유자만/);
    await assert.rejects(readPrivate(file, "darwin"), /소유자만/);
    assert.equal((await readPrivate(file, "win32")).toString("utf8"), "내용");
  }
}));

test("비밀번호는 환경 변수, 비밀 저장소, 예전 파일 순서로 찾는다", withDir(async (dir) => {
  fakeHome(dir, "파일-비밀번호");
  const store = memoryStore();
  const base = { home: dir, store };

  // 저장소에 없으면 예전 파일이 그대로 통한다.
  assert.deepEqual(await credentialStatus({ ...base, env: {} }), { configured: true, passwordSource: "file" });
  assert.equal((await loadIbkSecrets({ ...base, env: {} })).OPEN_TOSS_IBK_CERT_PASSWORD, "파일-비밀번호");

  // 저장소에 있으면 파일보다 먼저다.
  store.values.set(CERT_SECRET, "저장소-비밀번호");
  assert.deepEqual(await credentialStatus({ ...base, env: {} }), { configured: true, passwordSource: "keychain" });
  const fromStore = await loadIbkSecrets({ ...base, env: {} });
  assert.equal(fromStore.OPEN_TOSS_IBK_CERT_PASSWORD, "저장소-비밀번호");
  assert.equal(fromStore.OPEN_TOSS_IBK_SIGN_CERT_DER, Buffer.from("인증서").toString("base64"));
  assert.equal(fromStore.OPEN_TOSS_IBK_SIGN_PRI_KEY, Buffer.from("개인키").toString("base64"));

  // 환경 변수가 있으면 저장소도 파일도 읽지 않는다.
  const env = { OPEN_TOSS_IBK_SIGN_CERT_DER: "Y2VydA==", OPEN_TOSS_IBK_SIGN_PRI_KEY: "a2V5", OPEN_TOSS_IBK_CERT_PASSWORD: "환경-비밀번호" };
  const reads = store.reads;
  assert.deepEqual(await credentialStatus({ ...base, env }), { configured: true, passwordSource: "env" });
  assert.deepEqual(await loadIbkSecrets({ ...base, env }), env);
  assert.equal(store.reads, reads);
}));

test("비밀번호가 어디에도 없으면 저장 명령을 알려 준다", withDir(async (dir) => {
  const paths = fakeHome(dir);
  const store = memoryStore();
  assert.deepEqual(await credentialStatus({ home: dir, store, env: {} }), { configured: false, passwordSource: null });
  await assert.rejects(loadIbkSecrets({ home: dir, store, env: {} }), /npm run secret -- set ibk-cert/);

  // 비밀번호가 있어도 인증서 파일이 없으면 준비된 것이 아니다.
  store.values.set(CERT_SECRET, "저장소-비밀번호");
  rmSync(paths.key);
  assert.deepEqual(await credentialStatus({ home: dir, store, env: {} }), { configured: false, passwordSource: "keychain" });
}));

test("저장소를 읽지 못해도 예전 파일이 있으면 그것으로 수집한다", withDir(async (dir) => {
  fakeHome(dir, "파일-비밀번호");
  const store = memoryStore();
  store.get = async () => { throw new Error("키체인에서 값을 읽지 못했습니다"); };
  assert.equal((await loadIbkSecrets({ home: dir, store, env: {} })).OPEN_TOSS_IBK_CERT_PASSWORD, "파일-비밀번호");
  rmSync(credentialPaths(dir).legacyPassword);
  await assert.rejects(loadIbkSecrets({ home: dir, store, env: {} }), /키체인에서 값을 읽지 못했습니다/);
}));

test("옮기기: 저장소에서 다시 읽힌 뒤에만 예전 파일을 지운다", withDir(async (dir) => {
  const paths = fakeHome(dir, VALUE);
  const store = memoryStore();
  assert.equal(await migrateLegacyPassword({ home: dir, store }), "moved");
  assert.equal(store.values.get(CERT_SECRET), VALUE);
  assert.equal(existsSync(paths.legacyPassword), false);
  assert.deepEqual(await credentialStatus({ home: dir, store, env: {} }), { configured: true, passwordSource: "keychain" });
  // 옮길 파일이 없으면 저장소를 건드리지 않는다.
  assert.equal(await migrateLegacyPassword({ home: dir, store }), "no-file");
  assert.equal(store.values.get(CERT_SECRET), VALUE);
}));

test("옮기기: 저장이 실패하거나 다시 읽은 값이 다르면 파일을 남긴다", withDir(async (dir) => {
  const paths = fakeHome(dir, VALUE);
  const failing = memoryStore();
  failing.set = async () => { throw new Error("키체인에 저장하지 못했습니다"); };
  await assert.rejects(migrateLegacyPassword({ home: dir, store: failing }), /저장하지 못했습니다/);
  assert.equal(existsSync(paths.legacyPassword), true);

  const lossy = memoryStore();
  lossy.get = async () => "다른 값";
  await assert.rejects(migrateLegacyPassword({ home: dir, store: lossy }), /그대로 두었습니다/);
  assert.equal(existsSync(paths.legacyPassword), true);
  assert.deepEqual(JSON.parse(readFileSync(paths.legacyPassword, "utf8")), { password: VALUE });
}));

test("옮기기: 저장소가 파일뿐이면 그대로 둔다", withDir(async (dir) => {
  const paths = fakeHome(dir, VALUE);
  const store = createSecretStore({ platform: "linux", dir, env: {}, exists: () => false });
  assert.equal(await migrateLegacyPassword({ home: dir, store }), "no-store");
  assert.equal(existsSync(paths.legacyPassword), true);
  // 이때는 저장소가 곧 그 파일이라, 상태도 평문 파일로 나온다.
  assert.deepEqual(await credentialStatus({ home: dir, store, env: {} }), { configured: true, passwordSource: "file" });
  assert.equal((await loadIbkSecrets({ home: dir, store, env: {} })).OPEN_TOSS_IBK_CERT_PASSWORD, VALUE);
}));

// 실제 DPAPI는 Windows에서만, 그리고 CI처럼 시스템 명령을 써도 되는 곳에서만 확인한다.
// 암호문은 임시 폴더에만 두므로 사용자의 저장소를 건드리지 않는다.
const SYSTEM = process.platform === "win32" && process.env.OPEN_TOSS_SYSTEM_TESTS === "1";
test("Windows 실제 DPAPI: 암호화한 값을 같은 사용자가 다시 푼다", { skip: !SYSTEM && "Windows에서 OPEN_TOSS_SYSTEM_TESTS=1일 때만 확인합니다" }, withDir(async (dir) => {
  const store = createSecretStore({ dir });
  assert.equal(store.backend, "dpapi");
  await store.set("selftest", VALUE);
  const saved = readFileSync(join(dir, "secrets", "selftest.dpapi"), "utf8");
  assert.ok(!saved.includes(VALUE) && !saved.includes(ENCODED));
  assert.equal(await store.get("selftest"), VALUE);
  await store.delete("selftest");
  assert.equal(await store.get("selftest"), null);
}));
