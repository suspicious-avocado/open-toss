// 안드로이드 폰 드라이버. USB 또는 무선 디버깅으로 연결된 기기를 adb로 다룬다.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseUiXml } from "./ui-tree.ts";
import { TOSS_PACKAGE, type Device, type DeviceStatus, type Screen } from "./types.ts";

export const LOCAL_ADB = join(homedir(), ".open-toss", "platform-tools", "adb");

export function findAdb(): string | null {
  const candidates = [
    process.env.OPEN_TOSS_ADB,
    LOCAL_ADB,
    process.env.ANDROID_HOME && join(process.env.ANDROID_HOME, "platform-tools", "adb"),
    join(homedir(), "Library/Android/sdk/platform-tools/adb"),
    "/opt/homebrew/bin/adb",
    "/usr/local/bin/adb",
    "/usr/bin/adb",
  ].filter((p): p is string => !!p);
  return candidates.find((p) => existsSync(p)) ?? null;
}

function exec(bin: string, args: string[], timeout = 20_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { encoding: "buffer", timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`adb ${args.slice(0, 4).join(" ")} 실패: ${stderr.toString().trim() || err.message}`));
      else resolve(stdout);
    });
  });
}

export class AdbDevice implements Device {
  readonly kind = "adb" as const;
  private size: { width: number; height: number } | null = null;

  private bin(): string {
    const bin = findAdb();
    if (!bin) throw new Error("adb를 찾을 수 없습니다. `npm run setup:adb`로 설치하세요.");
    return bin;
  }

  private async serial(): Promise<string> {
    const list = await this.devices();
    const ready = list.filter((d) => d.state === "device");
    const wanted = process.env.OPEN_TOSS_SERIAL;
    const pick = wanted ? ready.find((d) => d.serial === wanted) : ready[0];
    if (!pick) {
      const unauthorized = list.find((d) => d.state === "unauthorized");
      throw new Error(unauthorized
        ? "폰 화면에 뜬 'USB 디버깅을 허용하시겠습니까?'에서 허용을 눌러 주세요."
        : "연결된 폰이 없습니다. 설정 탭에서 폰을 연결해 주세요.");
    }
    return pick.serial;
  }

  async devices(): Promise<{ serial: string; state: string; model?: string }[]> {
    const out = (await exec(this.bin(), ["devices", "-l"])).toString();
    return out.split("\n").slice(1).map((l) => l.trim()).filter(Boolean).map((l) => {
      const [serial, state] = l.split(/\s+/);
      return { serial, state, model: l.match(/model:(\S+)/)?.[1]?.replaceAll("_", " ") };
    });
  }

  private async sh(args: string[], timeout?: number): Promise<string> {
    return (await exec(this.bin(), ["-s", await this.serial(), "shell", ...args], timeout)).toString();
  }

  /** 무선 디버깅 페어링 (안드로이드 11+). 폰의 '페어링 코드로 기기 페어링' 화면에 나온 값을 쓴다. */
  async pair(host: string, port: number, code: string): Promise<string> {
    return (await exec(this.bin(), ["pair", `${host}:${port}`, code], 30_000)).toString().trim();
  }

  async connect(host: string, port: number): Promise<string> {
    return (await exec(this.bin(), ["connect", `${host}:${port}`], 15_000)).toString().trim();
  }

  async status(): Promise<DeviceStatus> {
    if (!findAdb()) return { kind: "adb", connected: false, detail: "adb가 설치되지 않았습니다. 터미널에서 `npm run setup:adb`를 실행하세요." };
    try {
      const serial = await this.serial();
      const model = (await this.sh(["getprop", "ro.product.model"])).trim();
      const pkgs = await this.sh(["pm", "list", "packages", TOSS_PACKAGE]);
      return { kind: "adb", connected: true, serial, model, tossInstalled: pkgs.includes(TOSS_PACKAGE) };
    } catch (e) {
      return { kind: "adb", connected: false, detail: (e as Error).message };
    }
  }

  async openToss() {
    await this.sh(["monkey", "-p", TOSS_PACKAGE, "-c", "android.intent.category.LAUNCHER", "1"]);
    await sleep(1500);
  }

  private async screenSize() {
    if (!this.size) {
      const out = await this.sh(["wm", "size"]);
      const m = (out.match(/Override size: (\d+)x(\d+)/) ?? out.match(/Physical size: (\d+)x(\d+)/));
      this.size = m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 1080, height: 2340 };
    }
    return this.size;
  }

  private async foregroundApp(): Promise<string> {
    const out = await this.sh(["dumpsys", "window"]);
    const line = out.split("\n").find((l) => l.includes("mCurrentFocus")) ?? "";
    return line.match(/\s([\w.]+)\/[\w.$]+\}?\s*$/)?.[1] ?? line.match(/([a-z][\w]*(?:\.[\w]+)+)\//)?.[1] ?? "";
  }

  async observe(): Promise<Screen> {
    const serial = await this.serial();
    let xml = "";
    try {
      xml = (await exec(this.bin(), ["-s", serial, "exec-out", "uiautomator", "dump", "/dev/tty"], 25_000)).toString();
    } catch {
      // 일부 기기는 /dev/tty로 덤프하지 못한다. 파일로 떨군 뒤 읽는다.
      await this.sh(["uiautomator", "dump", "/sdcard/open-toss-ui.xml"], 25_000).catch(() => "");
      xml = await this.sh(["cat", "/sdcard/open-toss-ui.xml"]).catch(() => "");
    }
    const [size, app] = await Promise.all([this.screenSize(), this.foregroundApp()]);
    return { app, ...size, nodes: xml.includes("<node") ? parseUiXml(xml) : [] };
  }

  async screenshot(): Promise<Buffer | null> {
    const png = await exec(this.bin(), ["-s", await this.serial(), "exec-out", "screencap", "-p"], 20_000);
    return png.length > 1000 ? png : null; // 보안 화면(FLAG_SECURE)은 빈 이미지가 온다
  }

  async tap(x: number, y: number) {
    await this.sh(["input", "tap", String(Math.round(x)), String(Math.round(y))]);
  }

  async type(text: string) {
    if (/^[\x20-\x7e]*$/.test(text)) {
      // `input text`는 공백을 %s로, 셸 특수문자는 이스케이프해서 받는다.
      const escaped = text.replace(/([\\'"`$&|;<>()*?#~!{}[\]])/g, "\\$1").replace(/ /g, "%s");
      await this.sh(["input", "text", escaped]);
      return;
    }
    // 한글 등 비ASCII는 기본 input으로 못 넣는다. ADBKeyBoard가 깔려 있고 선택돼 있을 때만 지원한다.
    const imes = await this.sh(["ime", "list", "-s"]);
    if (!imes.includes("com.android.adbkeyboard")) {
      throw new Error("한글 입력에는 폰에 ADBKeyBoard 앱이 필요합니다 (README의 '한글 입력' 참고). 숫자·영문은 바로 입력됩니다.");
    }
    const b64 = Buffer.from(text, "utf8").toString("base64");
    await this.sh(["am", "broadcast", "-a", "ADB_INPUT_B64", "--es", "msg", b64]);
  }

  async swipe(direction: "up" | "down" | "left" | "right") {
    const { width: w, height: h } = await this.screenSize();
    const cx = Math.round(w / 2), cy = Math.round(h / 2);
    const [x1, y1, x2, y2] = {
      up: [cx, Math.round(h * 0.72), cx, Math.round(h * 0.28)],
      down: [cx, Math.round(h * 0.28), cx, Math.round(h * 0.72)],
      left: [Math.round(w * 0.8), cy, Math.round(w * 0.2), cy],
      right: [Math.round(w * 0.2), cy, Math.round(w * 0.8), cy],
    }[direction];
    await this.sh(["input", "swipe", String(x1), String(y1), String(x2), String(y2), "350"]);
  }

  async back() {
    await this.sh(["input", "keyevent", "4"]);
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
