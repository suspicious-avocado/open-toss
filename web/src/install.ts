// 홈 화면에 추가(앱 설치) 안내에 쓰는 상태.
// 브라우저가 "지금 설치할 수 있다"고 알려 주는 신호는 화면이 그려지기 전에 올 수 있어서, 앱이 뜨자마자 받아 둔다.
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

// 신호 자체는 index.html의 <head>에서 받아 window.__otInstall 에 둔다 (앱 코드보다 먼저 올 수 있어서).
type InstallWindow = Window & { __otInstall?: InstallEvent | null; __otInstalled?: boolean };
const store = window as InstallWindow;
const CHANGE = "ot:install";

export const watchInstall = (fn: () => void) => { window.addEventListener(CHANGE, fn); return () => window.removeEventListener(CHANGE, fn); };
/** 버튼 한 번으로 설치 창을 띄울 수 있는지 (안드로이드 Chrome·삼성 인터넷 등, https일 때). */
export const canPromptInstall = () => !!store.__otInstall;
export const wasInstalled = () => store.__otInstalled === true;

/** 브라우저의 설치 창을 띄운다. 설치했으면 true. */
export async function promptInstall(): Promise<boolean> {
  const event = store.__otInstall;
  if (!event) return false;
  store.__otInstall = null; // 한 신호로는 한 번만 띄울 수 있다
  window.dispatchEvent(new Event(CHANGE));
  await event.prompt();
  return (await event.userChoice.catch(() => ({ outcome: "dismissed" as const }))).outcome === "accepted";
}

/** 카카오톡·네이버 앱 같은 앱 안 브라우저. 여기서는 홈 화면에 추가할 수 없어 기본 브라우저로 열어야 한다. */
export const isInAppBrowser = () => /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\/|DaumApps|BAND\/|; wv\)/i.test(navigator.userAgent);

/** 이미 홈 화면 앱으로 열려 있는지. */
export const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

export type Platform = "ios" | "android" | "other";
export function platform(): Platform {
  const ua = navigator.userAgent;
  // 아이패드는 맥이라고 알려 오므로 터치 여부로 가른다.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  return /Android/.test(ua) ? "android" : "other";
}

/** 안내 문구를 브라우저에 맞추려고 가른다. 삼성 인터넷은 메뉴 이름과 위치가 Chrome과 다르다. */
export const isSamsungInternet = () => /SamsungBrowser/.test(navigator.userAgent);

// "나중에"를 누르면 일주일 동안 다시 묻지 않는다.
// 다만 누르는 순서만 보여 준 안내(manual)를 닫은 것은, 바로 설치 버튼(direct)을 보여 줄 수 있게 됐을 때 다시 묻는 것을 막지 않는다.
// 브라우저의 설치 신호는 페이지를 연 지 수십 초 뒤에야 오는 일이 있기 때문이다.
export type PromptKind = "manual" | "direct";
const KEY = "ot.install.later";
const LATER_MS = 7 * 24 * 60 * 60_000;
export function snoozed(kind: PromptKind, now = Date.now()): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Record<PromptKind, number>>;
    const recent = (at: number | undefined) => now - (at ?? 0) < LATER_MS;
    return recent(saved.direct) || (kind === "manual" && recent(saved.manual));
  } catch { return false; }
}
export function snooze(kind: PromptKind) {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Record<PromptKind, number>>;
    localStorage.setItem(KEY, JSON.stringify({ ...saved, [kind]: Date.now() }));
  } catch { /* 저장하지 못하면 다음에 다시 묻는다 */ }
}

/** "홈 화면에 추가"를 보여 줄 만한 곳인지: 이미 앱으로 열었으면 아니고, 컴퓨터에서는 바로 설치할 수 있을 때만. 정적 데모에서는 권하지 않는다. */
export const installOffered = () => !__STATIC_DEMO__ && !isStandalone() && !wasInstalled() && (platform() !== "other" || canPromptInstall());

/** 버튼을 눌렀을 때: 바로 설치할 수 있으면 브라우저의 설치 창을 띄우고, 아니면 누르는 순서를 보여 준다. */
export async function installOrGuide() {
  if (canPromptInstall()) {
    if (!(await promptInstall().catch(() => false))) openInstall();
    return;
  }
  openInstall();
}

// 설정 화면의 "홈 화면에 추가" 버튼이 안내를 직접 연다.
const openers = new Set<() => void>();
export const onOpenInstall = (fn: () => void) => { openers.add(fn); return () => { openers.delete(fn); }; };
export const openInstall = () => openers.forEach((fn) => fn());
