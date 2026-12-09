// 금융사 로고. 로고 파일은 저장소에 넣지 않는다.
// 계좌가 있는 금융사의 홈페이지 아이콘(favicon)을 이 컴퓨터가 한 번 받아 데이터 폴더에 두고, 화면은 그것을 보여 준다.
//  - 홈페이지 아이콘이 작아 뭉개지면 그 금융사 공식 앱의 아이콘(App Store 공개 조회)으로 대신한다.
//  - 아래 표에 적힌 곳으로만 나간다. 화면이 보낸 주소를 따라가지 않는다.
//  - 받은 것이 그림(PNG·JPG·GIF·WEBP·ICO)인지 내용의 첫 바이트로 확인한다. SVG는 받지 않는다.
//  - 못 받으면 화면은 줄인 이름으로 대신 보여 준다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 금융사 번호 → 로고를 받아 올 곳. 번호는 화면(web/src/marks.tsx)의 표와 같게 둔다.
 *  - site: 금융사 홈페이지. 여기 걸린 아이콘을 먼저 쓴다.
 *  - app: 그 금융사 공식 앱의 App Store 번호. 홈페이지 아이콘이 작을 때(96px 미만) 앱 아이콘으로 대신한다.
 *  - appFirst: 홈페이지 아이콘이 그 금융사의 얼굴로 맞지 않을 때(안내 사이트 표시, 캐릭터 그림, "WEB" 띠) 앱 아이콘을 먼저 쓴다.
 */
export const LOGO_SOURCES: Record<string, { site: string; app: number; appFirst?: true }> = {
  ibk: { site: "https://www.ibk.co.kr/", app: 1460543865, appFirst: true },
  kakaobank: { site: "https://www.kakaobank.com/", app: 1258016944 },
  kakaopay: { site: "https://www.kakaopay.com/", app: 1464496236, appFirst: true },
  tossbank: { site: "https://www.tossbank.com/", app: 839333328 },
  tossinvest: { site: "https://www.tossinvest.com/", app: 839333328 },
  toss: { site: "https://toss.im/", app: 839333328 },
  kbank: { site: "https://www.kbanknow.com/", app: 1178872627 },
  kb: { site: "https://www.kbstar.com/", app: 373742138 },
  shinhan: { site: "https://www.shinhan.com/", app: 357484932 },
  woori: { site: "https://m.wooribank.com/", app: 1470181651, appFirst: true },
  hana: { site: "https://www.kebhana.com/", app: 6743190232 },
  nh: { site: "https://banking.nonghyup.com/nhbank.html", app: 1641628055 },
  sc: { site: "https://www.standardchartered.co.kr/", app: 1457418899 },
  citi: { site: "https://www.citibank.co.kr/", app: 1179759666 },
  kdb: { site: "https://www.kdb.co.kr/", app: 392572957 },
  mg: { site: "https://www.kfcc.co.kr/", app: 425089902 },
  epost: { site: "https://www.epostbank.go.kr/", app: 554920991 },
  suhyup: { site: "https://www.suhyup-bank.com/", app: 1229985989 },
  shinhyup: { site: "https://www.cu.co.kr/", app: 1484456647 },
  bnk: { site: "https://www.busanbank.co.kr/", app: 1445137607 },
  im: { site: "https://www.imbank.co.kr/", app: 1067748687 },
  jb: { site: "https://www.jbbank.co.kr/", app: 1547903285 },
  jeju: { site: "https://www.jejubank.co.kr/hmpg/main.do", app: 6443788309 },
  hyundaicard: { site: "https://www.hyundaicard.com/index.jsp", app: 702653088 },
  samsungcard: { site: "https://www.samsungcard.com/index.do", app: 379577046 },
  samsungsec: { site: "https://www.samsungpop.com/", app: 1150231646 },
  lottecard: { site: "https://www.lottecard.co.kr/", app: 688047200 },
  bccard: { site: "https://www.bccard.com/", app: 369125087 },
  miraeasset: { site: "https://securities.miraeasset.com/", app: 1248716281 },
  kiwoom: { site: "https://www.kiwoom.com/", app: 1570370057 },
  koreainvestment: { site: "https://securities.koreainvestment.com/", app: 1621986905 },
};

const MIME = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon" } as const;
type Ext = keyof typeof MIME;
export type Logo = { data: Buffer; mime: string };

const MAX_PAGE = 2 * 1024 * 1024, MAX_ICON = 1024 * 1024;
/** 이보다 작은 아이콘은 화면에서 뭉개지므로 쓰지 않는다 (줄인 이름이 더 낫다). */
const MIN_SIDE = 32;
/** 폰 화면(40px 자리, 3배 밀도)에서도 또렷한 크기. 홈페이지 아이콘이 이보다 작으면 앱 아이콘을 찾는다. */
const GOOD_SIDE = 96;
/** 한 곳에서 받아 보는 아이콘 후보 수. 적힌 크기와 실제 크기가 다른 곳이 있어 몇 개는 더 본다. */
const MAX_TRIES = 8;
const APP_LOOKUP = "https://itunes.apple.com/lookup?country=kr&id=";
const TIMEOUT_MS = 8000, RETRY_MS = 6 * 3600_000;

/** 내용의 첫 바이트로 그림 종류를 본다. 그림이 아니면(오류 페이지, SVG 등) null. */
export function imageType(data: Buffer): Ext | null {
  const head = data.subarray(0, 12);
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpg";
  if (head.subarray(0, 4).toString("latin1") === "GIF8") return "gif";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  if (head.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])) && data.length > 22) return "ico";
  return null;
}

/** 그림의 가로 크기(px). PNG·GIF·ICO만 읽고, 알 수 없으면 null. ICO는 들어 있는 것 중 가장 큰 것. */
export function imageWidth(data: Buffer, ext: Ext): number | null {
  if (ext === "png" && data.length >= 24) return data.readUInt32BE(16);
  if (ext === "gif" && data.length >= 10) return data.readUInt16LE(6);
  if (ext === "ico") {
    const count = data.readUInt16LE(4);
    let widest = 0;
    for (let i = 0; i < count && 6 + i * 16 < data.length; i++) widest = Math.max(widest, data[6 + i * 16] || 256);
    return widest;
  }
  return null;
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))?.slice(1).find((v) => v !== undefined) ?? "";

/**
 * 홈페이지 HTML에서 아이콘 주소를 큰 것부터 고른다: 홈 화면용 아이콘(apple-touch-icon) → 크기가 적힌 icon → 그냥 icon.
 * 끝에는 늘 흔히 쓰는 자리(/apple-touch-icon.png, /favicon.ico)를 붙인다. https 주소만 남긴다.
 */
export function iconCandidates(html: string, base: string): string[] {
  const found: { url: string; size: number }[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = attr(tag, "rel").toLowerCase(), href = attr(tag, "href");
    if (!href || !/(^|\s)(apple-touch-icon(-precomposed)?|icon|shortcut icon)(\s|$)/.test(rel) || /\.svg(\?|#|$)/i.test(href)) continue;
    const declared = Number(attr(tag, "sizes").match(/(\d+)x\d+/i)?.[1] ?? 0);
    found.push({ url: href.replace(/&amp;/g, "&"), size: declared || (rel.includes("apple") ? 180 : 32) });
  }
  const urls = [...found.sort((a, b) => b.size - a.size).map((f) => f.url), "/apple-touch-icon.png", "/favicon.ico"];
  const out: string[] = [];
  for (const u of urls) {
    try {
      const url = new URL(u, base);
      if (url.protocol === "https:" && !out.includes(url.href)) out.push(url.href);
    } catch { /* 잘못된 주소는 건너뛴다 */ }
  }
  return out;
}

/**
 * 로고 보관함. get(번호)는 데이터 폴더에 있으면 그것을, 없으면 홈페이지에서 한 번 받아 저장한 뒤 돌려준다.
 * 못 받은 곳은 여섯 시간 동안 다시 시도하지 않는다. enabled가 거짓이면(데모 모드) 밖으로 나가지 않는다.
 */
export function createLogos(opts: { dir: string; enabled?: boolean; fetch?: typeof fetch; now?: () => number }) {
  const fetcher = opts.fetch ?? fetch, clock = opts.now ?? Date.now;
  const pending = new Map<string, Promise<Logo | null>>();
  const failedUntil = new Map<string, number>();

  const saved = (id: string): Logo | null => {
    for (const ext of Object.keys(MIME) as Ext[]) {
      const file = join(opts.dir, `${id}.${ext}`);
      if (existsSync(file)) return { data: readFileSync(file), mime: MIME[ext] };
    }
    return null;
  };
  // anyStatus: 홈페이지 가운데는 본문을 제대로 주면서 상태만 404로 답하는 곳이 있어, 페이지는 상태와 상관없이 읽는다.
  const download = async (url: string, limit: number, anyStatus = false) => {
    const res = await fetcher(url, { headers: { "user-agent": "Mozilla/5.0", accept: "*/*" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok && !anyStatus) throw new Error(`${res.status}`);
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > limit) throw new Error("too large");
    return { data, url: res.url || url };
  };
  type Found = { data: Buffer; ext: Ext; width: number | null };
  /** 후보 주소를 차례로 받아 본다. 충분히 큰 그림이 나오면 바로 그것을, 없으면 그중 가장 큰 것을 돌려준다. */
  const bestImage = async (urls: string[]): Promise<Found | null> => {
    let best: Found | null = null;
    for (const url of urls.slice(0, MAX_TRIES)) {
      try {
        const { data } = await download(url, MAX_ICON);
        const ext = imageType(data);
        if (!ext) continue;
        const width = imageWidth(data, ext);
        if ((width ?? GOOD_SIDE) >= GOOD_SIDE) return { data, ext, width };
        if (width! >= MIN_SIDE && width! > (best?.width ?? 0)) best = { data, ext, width };
      } catch { /* 다음 후보로 */ }
    }
    return best;
  };
  const fromSite = async (site: string) => {
    try {
      const page = await download(site, MAX_PAGE, true);
      return await bestImage(iconCandidates(page.data.toString("utf8"), page.url));
    } catch {
      return bestImage(iconCandidates("", site)); // 홈페이지를 못 읽어도 흔히 쓰는 자리는 해 본다
    }
  };
  const fromApp = async (app: number) => {
    try {
      const listing = JSON.parse((await download(APP_LOOKUP + app, MAX_PAGE)).data.toString("utf8"));
      const artwork: unknown = listing?.results?.[0]?.artworkUrl512;
      if (typeof artwork !== "string" || !artwork.startsWith("https://")) return null;
      // 512px JPG 주소의 끝만 바꾸면 같은 그림을 256px PNG로 준다.
      return await bestImage([artwork.replace(/\/\d+x\d+bb\.\w+$/, "/256x256bb.png"), artwork]);
    } catch {
      return null;
    }
  };
  const collect = async (id: string): Promise<Logo | null> => {
    const { site, app, appFirst } = LOGO_SOURCES[id];
    const good = (f: Found | null) => !!f && (f.width ?? GOOD_SIDE) >= GOOD_SIDE;
    const first = appFirst ? await fromApp(app) : await fromSite(site);
    const found = good(first) ? first : (appFirst ? await fromSite(site) : await fromApp(app)) ?? first;
    if (!found) return null;
    mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(opts.dir, `${id}.${found.ext}`), found.data, { mode: 0o600 });
    return { data: found.data, mime: MIME[found.ext] };
  };

  return {
    async get(id: string): Promise<Logo | null> {
      if (!Object.hasOwn(LOGO_SOURCES, id)) return null;
      const have = saved(id);
      if (have) return have;
      if (opts.enabled === false || (failedUntil.get(id) ?? 0) > clock()) return null;
      let job = pending.get(id);
      if (!job) {
        job = collect(id).then((logo) => {
          if (!logo) failedUntil.set(id, clock() + RETRY_MS);
          return logo;
        }).finally(() => pending.delete(id));
        pending.set(id, job);
      }
      return job;
    },
  };
}
