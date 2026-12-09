// 수집에 쓸 Chrome 실행 파일을 찾는다. 운영체제마다 흔히 깔리는 자리를 차례로 본다.
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";

export type ChromePathDeps = {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
};

/** 운영체제별 Chrome 후보. 앞에 있을수록 먼저 본다. */
export function chromeCandidates(platform: NodeJS.Platform, env: Record<string, string | undefined>): string[] {
  if (platform === "darwin") {
    const app = "Google Chrome.app/Contents/MacOS/Google Chrome";
    return ["/Applications/" + app, ...(env.HOME ? [posix.join(env.HOME, "Applications", app)] : [])];
  }
  if (platform === "win32") {
    // 모든 사용자용 설치(Program Files)와 사용자별 설치(LocalAppData) 둘 다 흔하다.
    const roots = [env.ProgramFiles ?? "C:\\Program Files", env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", env.LOCALAPPDATA];
    return roots.filter((root): root is string => !!root).map((root) => win32.join(root, "Google", "Chrome", "Application", "chrome.exe"));
  }
  return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"];
}

/**
 * 환경 변수 OPEN_TOSS_IBK_CHROME_PATH가 있으면 그 값을, 없으면 후보 가운데 처음으로 있는 것을 쓴다.
 * 하나도 없으면 운영체제의 기본 자리를 돌려줘, 실행 오류에 찾던 경로가 보이게 한다.
 */
export function defaultChromePath(deps: ChromePathDeps = {}): string {
  const env = deps.env ?? process.env;
  const fromEnv = env.OPEN_TOSS_IBK_CHROME_PATH?.trim();
  if (fromEnv) return fromEnv;
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? existsSync;
  const candidates = chromeCandidates(platform, env);
  const fallback = platform === "darwin" || platform === "win32" ? candidates[0] : "/usr/bin/chromium";
  return candidates.find((path) => exists(path)) ?? fallback;
}
