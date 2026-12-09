// 폰이 이 컴퓨터에 닿는 길을 찾는다.
// 접속한 쪽 주소가 어디서 왔는지 가르고, 폰에 알려 줄 주소(Tailscale 우선)를 고른다.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { win32 } from "node:path";

export type SourceClass = "loopback" | "tailnet" | "private" | "public";

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");
// Tailscale이 기기마다 주는 주소 대역. 사설 대역보다 먼저 본다.
const TAILNET = new BlockList();
TAILNET.addSubnet("100.64.0.0", 10, "ipv4");
TAILNET.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");
const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE.addSubnet("169.254.0.0", 16, "ipv4");
PRIVATE.addSubnet("fc00::", 7, "ipv6");
PRIVATE.addSubnet("fe80::", 10, "ipv6");

/** 접속한 쪽 주소의 종류. 알 수 없는 주소는 공인 주소로 본다. */
export function classifySource(address: string | undefined): SourceClass {
  if (!address) return "public";
  // IPv4 접속이 IPv6 소켓으로 들어오면 ::ffff:1.2.3.4 꼴이 된다.
  const addr = address.startsWith("::ffff:") && isIPv4(address.slice(7)) ? address.slice(7) : address.replace(/%.*$/, "");
  const family = isIPv4(addr) ? "ipv4" : "ipv6";
  try {
    if (LOOPBACK.check(addr, family)) return "loopback";
    if (TAILNET.check(addr, family)) return "tailnet";
    if (PRIVATE.check(addr, family)) return "private";
  } catch { /* 주소 형식이 아니면 아래에서 거절 */ }
  return "public";
}

export type Interfaces = Record<string, Pick<NetworkInterfaceInfo, "address" | "family" | "internal">[] | undefined>;

// 가상 머신·컨테이너가 만든 연결은 폰에서 닿지 않으므로 뒤로 미룬다.
const VIRTUAL = /^(docker|br-|veth|vmnet|vboxnet|virbr|bridge|llw|awdl|anpi)/i;

/** 이 컴퓨터의 Tailscale IPv4 주소들. Tailscale이 꺼져 있으면 빈 배열. */
export function tailnetAddresses(interfaces: Interfaces = networkInterfaces()): string[] {
  const out: string[] = [];
  for (const list of Object.values(interfaces)) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal && classifySource(a.address) === "tailnet") out.push(a.address);
  }
  return [...new Set(out)];
}

/** 같은 공유기 안에서 쓰는 사설 IPv4 주소들. 가상 연결은 뒤에 둔다. */
export function lanAddresses(interfaces: Interfaces = networkInterfaces()): string[] {
  const found: { address: string; virtual: boolean }[] = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal || a.address.startsWith("169.254.")) continue;
      if (classifySource(a.address) === "private") found.push({ address: a.address, virtual: VIRTUAL.test(name) });
    }
  }
  return [...new Set(found.sort((a, b) => Number(a.virtual) - Number(b.virtual)).map((f) => f.address))];
}

export type Endpoint = {
  url: string;
  kind: "tailscale-https" | "tailscale" | "lan";
  /** HTTPS면 폰이 홈 화면 앱으로 설치할 수 있고 화면도 폰에 보관된다. */
  secure: boolean;
};

/** 폰에 알려 줄 주소 후보. 앞에 있을수록 권장. */
export function candidateEndpoints(input: { port: number; tailnet: string[]; lan: string[]; httpsUrl: string | null }): Endpoint[] {
  const out: Endpoint[] = [];
  if (input.httpsUrl) out.push({ url: input.httpsUrl, kind: "tailscale-https", secure: true });
  for (const ip of input.tailnet) out.push({ url: `http://${ip}:${input.port}`, kind: "tailscale", secure: false });
  for (const ip of input.lan) out.push({ url: `http://${ip}:${input.port}`, kind: "lan", secure: false });
  return out;
}

// ── tailscale serve 확인 (선택) ───────────────────────────────────────────
// `tailscale serve`로 이 서버 앞에 HTTPS를 둔 경우에만 그 주소를 알려 준다.
// 명령이 없거나 실패해도 Tailscale 주소(http)로는 그대로 쓸 수 있다.
/** tailscale 명령을 찾아볼 자리. PATH에 있으면 그것을 먼저 쓴다. */
export function tailscaleCliPaths(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): string[] {
  if (platform === "win32") return ["tailscale", win32.join(env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe")];
  if (platform === "darwin") return ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"];
  return ["tailscale", "/usr/bin/tailscale", "/usr/local/bin/tailscale"];
}

function runCli(args: string[]): Promise<string | null> {
  const paths = tailscaleCliPaths();
  const tryAt = (i: number): Promise<string | null> => new Promise((done) => {
    if (i >= paths.length) return done(null);
    const bin = paths[i];
    if (/[\\/]/.test(bin) && !existsSync(bin)) return done(tryAt(i + 1));
    // macOS 앱에 든 실행 파일은 터미널 밖(자동 실행 등)에서 부르면 창을 띄우려 한다. 명령으로만 쓰겠다고 알려 준다.
    // windowsHide: 창 없이 도는 서버에서 불러도 Windows에 검은 창이 뜨지 않게 한다.
    execFile(bin, args, { timeout: 2500, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env: { ...process.env, TAILSCALE_BE_CLI: "1" } }, (err, stdout) => {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return done(tryAt(i + 1));
      done(err ? null : stdout);
    });
  });
  return tryAt(0);
}

/** `tailscale serve status --json` 출력에서 이 포트로 이어지는 HTTPS 주소를 찾는다. */
export function httpsUrlFromServeStatus(status: unknown, port: number): string | null {
  const web = (status as { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> } | null)?.Web;
  if (!web || typeof web !== "object") return null;
  for (const [hostPort, site] of Object.entries(web)) {
    const root = site?.Handlers?.["/"]?.Proxy;
    if (typeof root !== "string") continue;
    let target: URL;
    try { target = new URL(root); } catch { continue; }
    const local = target.hostname === "127.0.0.1" || target.hostname === "localhost";
    if (!local || Number(target.port || 80) !== port) continue;
    const [host, sitePort] = hostPort.split(":");
    if (!host?.endsWith(".ts.net")) continue;
    return sitePort && sitePort !== "443" ? `https://${host}:${sitePort}` : `https://${host}`;
  }
  return null;
}

let serveCache: { at: number; url: string | null } | null = null;

/** tailscale serve가 이 서버 앞에 HTTPS를 두고 있으면 그 주소. 30초 동안은 지난 결과를 쓴다. */
export async function tailscaleHttpsUrl(port: number, now = Date.now()): Promise<string | null> {
  if (serveCache && now - serveCache.at < 30_000) return serveCache.url;
  let url: string | null = null;
  const out = await runCli(["serve", "status", "--json"]);
  if (out) {
    try { url = httpsUrlFromServeStatus(JSON.parse(out), port); } catch { /* 설정이 없으면 JSON이 아닐 수 있다 */ }
  }
  serveCache = { at: now, url };
  return url;
}
