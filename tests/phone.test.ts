// 폰 연결: 주소 분류, 알려 줄 주소 고르기, 연결 코드와 기기 열쇠.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidateEndpoints, classifySource, httpsUrlFromServeStatus, lanAddresses, tailnetAddresses } from "../src/server/network.ts";
import { createDeviceRegistry, deviceLabel, formatCode, MAX_FAILED_CLAIMS, normalizeCode, OFFER_TTL_MS, PairingError } from "../src/server/devices.ts";

const IFACES = {
  lo0: [{ address: "127.0.0.1", family: "IPv4" as const, internal: true }],
  en0: [{ address: "192.168.0.30", family: "IPv4" as const, internal: false }, { address: "fe80::1", family: "IPv6" as const, internal: false }],
  bridge100: [{ address: "192.168.64.1", family: "IPv4" as const, internal: false }],
  utun4: [{ address: "100.101.102.103", family: "IPv4" as const, internal: false }, { address: "fd7a:115c:a1e0::1", family: "IPv6" as const, internal: false }],
};

function withRegistry(run: (registry: ReturnType<typeof createDeviceRegistry>, file: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "open-toss-devices-"));
  try { run(createDeviceRegistry(join(dir, "devices.json")), join(dir, "devices.json")); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

test("주소 분류: 이 컴퓨터, Tailscale, 사설망, 인터넷", () => {
  assert.equal(classifySource("127.0.0.1"), "loopback");
  assert.equal(classifySource("::1"), "loopback");
  assert.equal(classifySource("::ffff:127.0.0.1"), "loopback");
  assert.equal(classifySource("100.64.0.1"), "tailnet");
  assert.equal(classifySource("::ffff:100.127.255.254"), "tailnet");
  assert.equal(classifySource("fd7a:115c:a1e0::5"), "tailnet");
  assert.equal(classifySource("192.168.0.9"), "private");
  assert.equal(classifySource("10.1.2.3"), "private");
  assert.equal(classifySource("100.128.0.1"), "public"); // Tailscale 대역 바로 밖
  assert.equal(classifySource("8.8.8.8"), "public");
  assert.equal(classifySource(undefined), "public");
  assert.equal(classifySource("주소 아님"), "public");
});

test("알려 줄 주소: Tailscale이 먼저, 가상 연결은 뒤로", () => {
  assert.deepEqual(tailnetAddresses(IFACES), ["100.101.102.103"]);
  assert.deepEqual(lanAddresses(IFACES), ["192.168.0.30", "192.168.64.1"]);
  const list = candidateEndpoints({ port: 8787, tailnet: tailnetAddresses(IFACES), lan: [], httpsUrl: null });
  assert.deepEqual(list, [{ url: "http://100.101.102.103:8787", kind: "tailscale", secure: false }]);
  const withHttps = candidateEndpoints({ port: 8787, tailnet: ["100.101.102.103"], lan: ["192.168.0.30"], httpsUrl: "https://box.example.ts.net" });
  assert.deepEqual(withHttps.map((e) => e.kind), ["tailscale-https", "tailscale", "lan"]);
  assert.equal(withHttps[0].secure, true);
});

test("tailscale serve 설정에서 이 포트로 이어지는 HTTPS 주소만 고른다", () => {
  const status = { Web: {
    "box.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:8787" } } },
    "box.example.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } },
  } };
  assert.equal(httpsUrlFromServeStatus(status, 8787), "https://box.example.ts.net");
  assert.equal(httpsUrlFromServeStatus(status, 3000), "https://box.example.ts.net:8443");
  assert.equal(httpsUrlFromServeStatus(status, 9999), null);
  assert.equal(httpsUrlFromServeStatus({}, 8787), null);
  assert.equal(httpsUrlFromServeStatus(null, 8787), null);
  // 다른 컴퓨터로 넘기는 설정은 이 서버의 주소가 아니다.
  assert.equal(httpsUrlFromServeStatus({ Web: { "box.example.ts.net:443": { Handlers: { "/": { Proxy: "http://10.0.0.5:8787" } } } } }, 8787), null);
});

test("연결 코드: 한 번 쓰면 사라지고 기기 열쇠로 바뀐다", () => withRegistry((registry, file) => {
  const offer = registry.offer(1_000);
  assert.match(formatCode(offer.code), /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(offer.expiresAt, 1_000 + OFFER_TTL_MS);
  // 남은 시간이 넉넉하면 같은 코드를 다시 준다.
  assert.equal(registry.offer(2_000).code, offer.code);
  assert.notEqual(registry.offer(3_000, true).code, offer.code);

  const code = registry.offer(3_000).code;
  // 사람이 소문자·붙임표로 적어도 받는다.
  const { device, credential } = registry.claim({ code: formatCode(code).toLowerCase(), name: "안드로이드 폰", source: "tailnet", now: 4_000 });
  assert.equal(device.name, "안드로이드 폰");
  assert.equal(registry.pendingOffer(4_000), null);
  assert.throws(() => registry.claim({ code, name: "두 번째", source: "tailnet", now: 5_000 }), PairingError);

  assert.equal(registry.authenticate(credential, "tailnet", 6_000)?.id, device.id);
  assert.equal(registry.authenticate(`${device.id}.wrong`, "tailnet", 6_000), null);
  assert.equal(registry.authenticate("no-dot", "tailnet", 6_000), null);

  // 파일에는 열쇠가 아니라 해시만 남고, 소유자만 읽을 수 있다.
  const saved = readFileSync(file, "utf8");
  assert.ok(!saved.includes(credential.split(".")[1]));
  // Windows에는 이 권한 비트가 없다. 파일은 사용자 프로필 아래의 데이터 폴더에 있다.
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal("tokenHash" in registry.list()[0], false);
}));

test("연결 코드: 시간이 지나면 못 쓰고, 여러 번 틀리면 폐기된다", () => withRegistry((registry) => {
  const expired = registry.offer(0).code;
  assert.throws(() => registry.claim({ code: expired, name: "폰", source: "tailnet", now: OFFER_TTL_MS + 1 }), /시간이 지났습니다/);

  const code = registry.offer(0).code;
  for (let i = 1; i < MAX_FAILED_CLAIMS; i++) {
    assert.throws(() => registry.claim({ code: "AAAA-AAAA-AAAA", name: "폰", source: "public", now: 10 }), /맞지 않습니다/);
  }
  assert.throws(() => registry.claim({ code: "AAAA-AAAA-AAAA", name: "폰", source: "public", now: 10 }), /폐기했습니다/);
  // 폐기된 뒤에는 맞는 코드도 통하지 않는다.
  assert.throws(() => registry.claim({ code, name: "폰", source: "tailnet", now: 10 }), PairingError);
  assert.equal(registry.list().length, 0);
}));

test("기기 끊기: 그 기기만 막히고, 파일에서 지워도 바로 반영된다", () => withRegistry((registry, file) => {
  const first = registry.claim({ code: registry.offer(0).code, name: "첫째", source: "tailnet", now: 1 });
  const second = registry.claim({ code: registry.offer(2).code, name: "둘째", source: "tailnet", now: 3 });
  assert.equal(registry.rename(first.device.id, "  내 폰  "), true);
  assert.equal(registry.list(4)[0].name, "내 폰");

  assert.equal(registry.revoke(first.device.id), true);
  assert.equal(registry.authenticate(first.credential, "tailnet", 10), null);
  assert.equal(registry.authenticate(second.credential, "tailnet", 10)?.name, "둘째");
  assert.equal(registry.revoke(first.device.id), false);

  // 사용자가 파일을 직접 비워도 다음 확인부터 접속이 막힌다.
  writeFileSync(file, JSON.stringify({ version: 1, devices: [] }));
  assert.equal(registry.authenticate(second.credential, "tailnet", 5_000), null);
}));

test("코드 정리와 기기 이름", () => {
  assert.equal(normalizeCode(" abcd-efgh jklm "), "ABCDEFGHJKLM");
  assert.equal(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"), "아이폰");
  assert.equal(deviceLabel("Mozilla/5.0 (Linux; Android 16; Pixel) Mobile Safari/537.36"), "안드로이드 폰");
  assert.equal(deviceLabel(undefined), "기기");
});

test("자동 실행 설정: 실행 경로·데이터 폴더를 싣고 데모 표시는 넘기지 않는다", async () => {
  const { buildPlist, AUTOSTART_LABEL } = await import("../src/server/autostart.ts");
  const plist = buildPlist({
    node: "/opt/node/bin/node", root: "/srv/open toss & co", dataDir: "/srv/data", path: "/usr/bin:/bin",
    env: { OPEN_TOSS_PORT: "9000", OPEN_TOSS_DEMO: "1", OPEN_TOSS_COLLECT: "off", HOME: "/srv/homedir" },
  });
  assert.ok(plist.includes(`<string>${AUTOSTART_LABEL}</string>`));
  assert.ok(plist.includes("<string>/srv/open toss &amp; co/src/server/main.ts</string>"));
  assert.ok(plist.includes("<key>OPEN_TOSS_DATA</key><string>/srv/data</string>"));
  assert.ok(plist.includes("<key>OPEN_TOSS_PORT</key><string>9000</string>"));
  assert.ok(plist.includes("<key>OPEN_TOSS_COLLECT</key><string>off</string>"));
  assert.ok(plist.includes("<key>OPEN_TOSS_AUTOSTART</key><string>1</string>"));
  assert.ok(!plist.includes("OPEN_TOSS_DEMO"));
  assert.ok(!plist.includes("/srv/homedir"));
  // 정상 종료(포트가 이미 쓰이는 경우 등)에는 다시 켜지 않는다.
  assert.ok(plist.includes("<key>SuccessfulExit</key><false/>"));
});

test("연결된 기기의 설정 권한: 채팅 설정(웹 조사 포함)은 바꿀 수 있고, 외부 AI 쓰기는 주인만 바꾼다", async () => {
  process.env.OPEN_TOSS_DATA ??= mkdtempSync(join(tmpdir(), "open-toss-phone-settings-"));
  const { publicSettings, settings, settingsPatchFor, updateSettings, webResearchEnabled, webResearchLocked } = await import("../src/server/settings.ts");
  assert.equal(settings().webResearch, true); // 기본은 켜짐
  const body = { webResearch: false, engineFailover: false, externalMcpWrite: true, token: "훔친 토큰", phoneAccess: true };
  const device = updateSettings(settingsPatchFor("device", body));
  assert.deepEqual([device.webResearch, device.engineFailover, device.externalMcpWrite, device.phoneAccess], [false, false, false, false]);
  assert.equal(webResearchEnabled({}), false);
  const owner = updateSettings(settingsPatchFor("owner", { ...body, webResearch: true }));
  assert.deepEqual([owner.webResearch, owner.externalMcpWrite, owner.phoneAccess], [true, true, false]);
  assert.notEqual(owner.token, "훔친 토큰");
  // 화면에 주는 설정에는 토큰이 없고, 환경 변수로 꺼 둔 상태가 함께 간다.
  assert.deepEqual(Object.keys(publicSettings()).sort(), ["autoClassify", "claudeModel", "codexModel", "engine", "engineFailover", "externalMcpWrite", "webResearch", "webResearchLocked"]);
  assert.deepEqual([webResearchEnabled({}), webResearchLocked({})], [true, false]);
  assert.deepEqual([webResearchEnabled({ OPEN_TOSS_WEB: "off" }), webResearchLocked({ OPEN_TOSS_WEB: "off" })], [false, true]);
  // 글자가 아닌 값은 무시한다.
  assert.equal(updateSettings(settingsPatchFor("device", { webResearch: "false" })).webResearch, true);
});
