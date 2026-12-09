// 웹 조사용 Chrome. Playwright처럼 브라우저를 자동 조종 도구로 붙잡지 않는다.
// 네이버 부동산은 navigator.webdriver가 켜진 브라우저를 404 화면으로 넘긴다. 그 표시는
// 원격 디버깅 포트를 열기만 해도 Chrome이 스스로 켠다. 페이지의 글을 읽으려면 그 포트가 필요하므로
// 표시만 끄고, 창 없이 띄울 때는 사용자 에이전트의 HeadlessChrome이라는 말도 빼 일반 Chrome과 같게 한다.
// 임시 프로필, 거르는 프록시, 사용자의 로그인 쿠키를 쓰지 않는 규칙은 그대로다.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { join } from "node:path";

export type ChromeSnapshot = { url: string; hops: string[]; status: number | null; title: string; html: string };
export type ChromePage = { load: (url: string, timeoutMs: number) => Promise<ChromeSnapshot>; close: () => Promise<void> };

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** 창 없는 Chrome의 사용자 에이전트에서 Headless라는 말만 뺀 것. 버전은 깔린 Chrome의 주 버전이다. */
export function normalChromeUserAgent(platform: NodeJS.Platform, versionText: string): string | null {
  const major = /(\d+)\.\d+/.exec(versionText)?.[1];
  if (!major) return null;
  const os = platform === "win32" ? "Windows NT 10.0; Win64; x64"
    : platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7"
      : "X11; Linux x86_64";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** Chrome을 띄울 때 넘기는 인자. 자동 조종 표시(--enable-automation)는 넣지 않는다. */
export function browserLaunchArgs(input: { profile: string; proxyPort: number; headless: boolean; userAgent?: string | null; url: string }): string[] {
  const args = [
    `--user-data-dir=${input.profile}`,
    "--remote-debugging-port=0",
    // 이 스위치를 빼면 디버깅 포트만으로 webdriver가 true가 되어 네이버 부동산이 404로 넘긴다.
    "--disable-blink-features=AutomationControlled",
    `--proxy-server=http://127.0.0.1:${input.proxyPort}`,
    "--proxy-bypass-list=<-loopback>",
    "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-quic",
    "--lang=ko-KR", "--window-size=1280,900",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  ];
  if (input.headless) {
    args.push("--headless=new");
    if (input.userAgent) args.push(`--user-agent=${input.userAgent}`);
  }
  args.push(input.url);
  return args;
}

let versionText: Promise<string> | null = null;
function chromeVersion(executable: string): Promise<string> {
  versionText ??= new Promise((resolve) => {
    const child = spawn(executable, ["--version"], { windowsHide: true });
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
    child.stderr?.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
    const timer = setTimeout(() => { child.kill(); resolve(out); }, 5_000);
    child.on("error", () => { clearTimeout(timer); resolve(""); });
    child.on("close", () => { clearTimeout(timer); resolve(out); });
  });
  return versionText;
}

type CdpParams = Record<string, unknown>;
type CdpResult = {
  result?: { value?: unknown };
  exceptionDetails?: unknown;
  errorText?: string;
  loaderId?: string;
  frameTree?: { frame: { id: string } };
};
type CdpConn = {
  send: (method: string, params?: CdpParams) => Promise<CdpResult>;
  on: (method: string, fn: (params: CdpParams) => void) => () => void;
  close: () => void;
};

function connectCdp(url: string): Promise<CdpConn> {
  const ws = new WebSocket(url);
  const pending = new Map<number, { ok: (value: CdpResult) => void; fail: (error: Error) => void }>();
  const listeners = new Map<string, ((params: CdpParams) => void)[]>();
  let nextId = 0;
  const failAll = (error: Error) => { for (const wait of pending.values()) wait.fail(error); pending.clear(); };
  ws.addEventListener("message", (ev) => {
    const message = JSON.parse(String(ev.data)) as { id?: number; method?: string; params?: CdpParams; error?: { message?: string }; result?: CdpParams };
    if (message.id) {
      const wait = pending.get(message.id);
      pending.delete(message.id);
      if (!wait) return;
      if (message.error) wait.fail(new Error(message.error.message ?? "브라우저 명령을 수행하지 못했습니다."));
      else wait.ok((message.result ?? {}) as CdpResult);
      return;
    }
    if (message.method) for (const fn of listeners.get(message.method) ?? []) fn(message.params ?? {});
  });
  ws.addEventListener("close", () => failAll(new Error("브라우저 연결이 끊겼습니다.")));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("브라우저 디버깅 포트에 연결하지 못했습니다.")), 5_000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve({
        send: (method, params) => new Promise((ok, fail) => {
          const id = ++nextId;
          pending.set(id, { ok, fail });
          ws.send(JSON.stringify({ id, method, params: params ?? {} }));
        }),
        on: (method, fn) => {
          const list = listeners.get(method) ?? [];
          list.push(fn);
          listeners.set(method, list);
          return () => listeners.set(method, list.filter((item) => item !== fn));
        },
        close: () => { try { ws.close(); } catch { /* 이미 닫힘 */ } },
      });
    });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("브라우저 디버깅 포트에 연결하지 못했습니다.")); });
  });
}

function httpText(port: number, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = httpGet({ host: "127.0.0.1", port, path }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("error", reject);
    req.setTimeout(2_000, () => req.destroy(new Error("시간 초과")));
  });
}

function stopChrome(child: ChildProcess) {
  if (child.pid == null || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* 이미 끝남 */ } }
}

const hostOf = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/\.$/, ""); } catch { return ""; } };

export async function openInstalledChrome(input: {
  executable: string;
  profile: string;
  proxyPort: number;
  headless: boolean;
  maxHtml: number;
  refused: () => string[];
  refuseHost: (host: string) => Error;
  refuseDownload: () => Error;
  cleanup: () => Promise<void>;
}): Promise<ChromePage> {
  const userAgent = input.headless ? await chromeVersion(input.executable).then((text) => normalChromeUserAgent(process.platform, text)) : null;
  const args = browserLaunchArgs({ profile: input.profile, proxyPort: input.proxyPort, headless: input.headless, userAgent, url: "about:blank" });
  const child = spawn(input.executable, args, { stdio: "ignore", detached: process.platform !== "win32", windowsHide: true });
  let spawnError: Error | null = null;
  child.on("error", (error) => { spawnError = error; });
  const removeProfileLater = () => { void input.cleanup(); };
  const onProcessExit = () => { stopChrome(child); removeProfileLater(); };
  process.once("exit", onProcessExit);
  let pageConn: CdpConn | null = null;
  let browserConn: CdpConn | null = null;
  let closed = false;
  const failStart = async (error: unknown): Promise<never> => {
    process.off("exit", onProcessExit);
    stopChrome(child);
    pageConn?.close();
    browserConn?.close();
    await input.cleanup();
    const detail = error instanceof Error ? error.message.split("\n")[0].slice(0, 200) : "";
    throw new Error(`Chrome을 띄우지 못했습니다. Chrome이 깔려 있는지 확인해 주세요.${detail ? ` (${detail})` : ""}`);
  };

  const portFile = join(input.profile, "DevToolsActivePort");
  let port = 0;
  let browserPath = "";
  try {
    for (let i = 0; i < 100 && !port; i++) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null) throw new Error("Chrome이 바로 종료되었습니다.");
      if (existsSync(portFile)) {
        const lines = readFileSync(portFile, "utf8").split(/\r?\n/);
        port = Number(lines[0]);
        browserPath = lines[1] ?? "";
      }
      if (!port) await sleep(100);
    }
    if (!port || !browserPath) throw new Error("디버깅 포트를 열지 못했습니다.");
    let page: { id?: string; webSocketDebuggerUrl?: string } | undefined;
    for (let i = 0; i < 50 && !page?.webSocketDebuggerUrl; i++) {
      if (child.exitCode !== null) throw new Error("Chrome이 바로 종료되었습니다.");
      try {
        const list = JSON.parse(await httpText(port, "/json/list")) as { type?: string; id?: string; webSocketDebuggerUrl?: string }[];
        page = list.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
      } catch { /* 아직 안 열림 */ }
      if (!page?.webSocketDebuggerUrl) await sleep(100);
    }
    if (!page?.webSocketDebuggerUrl || !page.id) throw new Error("빈 화면을 열지 못했습니다.");
    const mainId = page.id;
    browserConn = await connectCdp(`ws://127.0.0.1:${port}${browserPath}`);
    pageConn = await connectCdp(page.webSocketDebuggerUrl);
    await browserConn.send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: false }).catch(() => {});
    browserConn.on("Target.targetCreated", (params) => {
      const info = params.targetInfo as { type?: string; targetId?: string } | undefined;
      if (info?.type === "page" && info.targetId && info.targetId !== mainId) void browserConn?.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
    });
    await browserConn.send("Target.setDiscoverTargets", { discover: true });
    pageConn.on("Page.javascriptDialogOpening", () => { void pageConn?.send("Page.handleJavaScriptDialog", { accept: false }).catch(() => {}); });
    // 주소로 여는 것만 한다. 페이지가 양식을 제출해 다른 화면으로 넘어가는 것(GET이 아닌 문서 이동)은 끊는다.
    pageConn.on("Fetch.requestPaused", (params) => {
      const request = params.request as { method?: string } | undefined;
      const method = request?.method ?? "GET";
      const requestId = params.requestId as string;
      const blocked = params.resourceType === "Document" && method !== "GET" && method !== "HEAD";
      const command = blocked ? "Fetch.failRequest" : "Fetch.continueRequest";
      const body = blocked ? { requestId, errorReason: "Aborted" } : { requestId };
      void pageConn?.send(command, body).catch(() => {});
    });
    await pageConn.send("Page.enable");
    await pageConn.send("Network.enable");
    await pageConn.send("Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Request" }] });
  } catch (error) {
    await failStart(error);
  }
  const page = pageConn!;
  let mainFrameId = ((await page.send("Page.getFrameTree")).frameTree?.frame.id) ?? "";
  let recording = false;
  const hops: string[] = [];
  let status: number | null = null;
  page.on("Page.frameNavigated", (params) => {
    const frame = params.frame as { id?: string; parentId?: string; url?: string } | undefined;
    if (!recording || !frame || frame.parentId || !frame.url || !/^https?:\/\//.test(frame.url)) return;
    mainFrameId = frame.id ?? mainFrameId;
    hops.push(frame.url);
  });
  page.on("Network.responseReceived", (params) => {
    if (!recording || params.type !== "Document") return;
    if (mainFrameId && params.frameId !== mainFrameId) return;
    const response = params.response as { status?: number } | undefined;
    if (typeof response?.status === "number") status = response.status;
  });

  const evalValue = async (expression: string): Promise<unknown> => {
    const answered = await page.send("Runtime.evaluate", { expression, returnByValue: true });
    if (answered.exceptionDetails) throw new Error("페이지 내용을 읽지 못했습니다.");
    return (answered.result as { value?: unknown } | undefined)?.value;
  };

  return {
    async load(url, timeoutMs) {
      const started = Date.now();
      const remain = () => Math.max(0, timeoutMs - (Date.now() - started));
      const refusedBefore = input.refused().length;
      hops.length = 0;
      status = null;
      recording = true;
      try {
        const navigated = await page.send("Page.navigate", { url });
        if (navigated.errorText) throw new Error(String(navigated.errorText));
        // load 이벤트는 구독하기 전에 지나가 버릴 수 있어, 주소와 readyState로 확인한다.
        let opened = false;
        while (remain() > 1_500) {
          let state: { ready?: string; href?: string } = {};
          try { state = JSON.parse(String(await evalValue("JSON.stringify({ready:document.readyState,href:location.href})"))) as { ready?: string; href?: string }; } catch { /* 화면이 바뀌는 중 */ }
          if (state.ready === "complete" && state.href && state.href !== "about:blank" && state.href.startsWith("http")) { opened = true; break; }
          await sleep(200);
        }
        if (!opened) throw new Error("Timeout");
        // 글 길이가 잠깐 그대로이고 '로딩중'이 아닐 때 읽는다. 단지 화면은 첫 화면 뒤에 매물·시세가 채워진다.
        const settleUntil = Date.now() + Math.min(8_000, remain());
        let last = -1;
        let stable = 0;
        while (Date.now() < settleUntil && stable < 3) {
          await sleep(Math.min(350, Math.max(0, settleUntil - Date.now())));
          let sample = { n: 0, loading: true };
          try { sample = JSON.parse(String(await evalValue("JSON.stringify({n:document.body?document.body.innerText.length:0,loading:document.body?document.body.innerText.includes('로딩중'):false})"))) as { n: number; loading: boolean }; } catch { /* 화면이 바뀌는 중 */ }
          if (sample.n > 80 && sample.n === last && !sample.loading) stable++;
          else stable = 0;
          last = sample.n;
        }
        const final = String(await evalValue("location.href") ?? url);
        const title = String(await evalValue("document.title") ?? "").slice(0, 300);
        const html = String(await evalValue(`document.documentElement ? document.documentElement.outerHTML.slice(0, ${input.maxHtml}) : ""`) ?? "");
        if (!hops.length || hops[0] !== url) hops.unshift(url);
        if (hops.at(-1) !== final) hops.push(final);
        const refusedNow = input.refused().slice(refusedBefore);
        if (hops.some((hop) => refusedNow.includes(hostOf(hop)))) throw input.refuseHost(refusedNow.at(-1)!);
        if (/financial\.pstatic\.net\/404\.html/i.test(final)) throw new Error("네이버가 이 페이지를 404 화면으로 넘겼습니다. 자동 접속으로 보고 막은 것이라 우회하지 않고 멈춥니다.");
        return { url: final, hops: [...hops], status, title, html };
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (message.startsWith("이 컴퓨터나 내부망") || message.startsWith("네이버가 이 페이지를")) throw error;
        // 페이지 안의 다른 주소가 막힌 것까지 이 주소의 실패로 보지 않는다. 연 주소 자신이 막혔을 때만 알린다.
        if (input.refused().slice(refusedBefore).includes(hostOf(url))) throw input.refuseHost(hostOf(url));
        if (/Timeout|시간 초과|timed out/i.test(message)) throw new Error(`${Math.round(timeoutMs / 1000)}초 안에 열리지 않아 그만두었습니다.`);
        if (/Download is starting/i.test(message)) throw input.refuseDownload();
        throw new Error(`페이지를 열지 못했습니다 (${message.split("\n")[0].slice(0, 160)}).`);
      } finally {
        recording = false;
        await page.send("Page.navigate", { url: "about:blank" }).catch(() => {});
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      process.off("exit", onProcessExit);
      page.close();
      browserConn?.close();
      stopChrome(child);
      await input.cleanup();
    },
  };
}
