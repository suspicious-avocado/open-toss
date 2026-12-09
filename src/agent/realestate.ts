// 아파트 매매 실거래가 조회. 국토교통부 실거래가 공개시스템(rt.molit.go.kr)의 "조건별 자료제공" 화면이 쓰는
// 공개 내려받기 양식을 그대로 부른다. 인증키가 필요 없지만, 문서로 약속된 API가 아니라 사이트의 화면 뒤 요청이다.
// 그래서 언제든 바뀔 수 있고, 응답이 예상한 꼴이 아니면 짐작하지 않고 분명한 말로 멈춘다. 접속 제한이나 로봇 확인이 뜨면 우회하지 않는다.
//  - 보내는 것은 지역 코드, 기간, 거래 종류(아파트 매매)뿐이다. 사용자에 관한 것은 아무것도 보내지 않는다.
//    지역 이름 맞추기, 동·단지·면적 거르기는 받아 온 목록을 가지고 이 컴퓨터에서 한다.
//  - 사이트는 하루에 100번까지만 내려받게 한다. 달마다 한 번 받아 데이터 폴더에 두고 다시 쓰며,
//    답변 한 번에 새로 받는 횟수를 제한하고, 하루 한도에 가까워지면 더 받지 않는다. 요청 사이에는 잠깐 쉰다.
//  - 채팅에서 답하는 동안에만 쓸 수 있다 (웹 조사와 같은 규칙).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  filterTrades, matchDong, matchSigungu, parseTradesCsv, summariseTrades, takeSido,
  type ParsedTrades, type Sido, type Sigungu, type Trade,
} from "../core/realestate.ts";

export const MOLIT_ORIGIN = "https://rt.molit.go.kr";
export const MOLIT_SOURCE = { title: "국토교통부 실거래가 공개시스템", url: `${MOLIT_ORIGIN}/pt/xls/xls.do` };
const FORM_PAGE = "/pt/xls/xls.do?mobileAt=";
/** 화면의 스크립트(selMgr)와 내려받기 버튼이 부르는 주소. */
const PATHS = {
  sido: "/data/sido.do", sigungu: "/data/sgg.do", dong: "/cmm/ptEmdList.do",
  count: "/pt/xls/ptXlsDownDataCheck.do", csv: "/pt/xls/ptXlsCSVDown.do", usedToday: "/pt/xls/ptXlsDownCheck.do",
};
// 무엇이 접속하는지 숨기지 않는다.
const USER_AGENT = "Mozilla/5.0 (compatible; open-toss; personal finance app)";

export type RealEstateLimits = {
  /** 답변 한 번에 새로 내려받을 수 있는 횟수 (달마다 1번). 받아 둔 달은 세지 않는다. */
  downloadsPerAnswer: number;
  /** 사이트가 정한 하루 한도와, 여유를 남기고 멈추는 선. */
  siteDailyLimit: number; dailyStopAt: number;
  defaultMonths: number; maxMonths: number;
  /** 요청 사이에 쉬는 시간과 요청 하나를 기다리는 시간. */
  requestGapMs: number; timeoutMs: number;
  /** 받아 둔 자료를 다시 쓰는 기간: 이번 달·지난달(아직 신고가 들어오는 달)과 그 앞의 달. */
  recentMonthTtlMs: number; pastMonthTtlMs: number;
  /** 시도·시군구 목록과 읍면동 목록을 다시 쓰는 기간. */
  regionTtlMs: number; dongTtlMs: number;
  sessionTtlMs: number;
  /** 결과에 싣는 최근 거래 수와 단지 수. */
  recentTrades: number; complexes: number;
};
export const REAL_ESTATE_LIMITS: RealEstateLimits = {
  downloadsPerAnswer: 6, siteDailyLimit: 100, dailyStopAt: 90, defaultMonths: 6, maxMonths: 12, requestGapMs: 400, timeoutMs: 20_000,
  recentMonthTtlMs: 6 * 3_600_000, pastMonthTtlMs: 7 * 86_400_000, regionTtlMs: 30 * 86_400_000, dongTtlMs: 7 * 86_400_000, sessionTtlMs: 10 * 60_000,
  recentTrades: 30, complexes: 12,
};

type FetchInit = { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: "manual" };
type FetchResult = { status: number; headers: { get(name: string): string | null; getSetCookie?: () => string[] }; arrayBuffer(): Promise<ArrayBuffer> };
/** 바깥으로 나가는 요청. 테스트는 이 자리에 정해 둔 응답을 돌려주는 가짜를 끼운다. */
export type RealEstateFetch = (url: string, init: FetchInit) => Promise<FetchResult>;
export type RealEstateDeps = {
  /** 받아 온 자료를 두는 폴더 (데이터 폴더 아래). */
  cacheDir: string;
  fetch?: RealEstateFetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  limits?: Partial<RealEstateLimits>;
};

const unexpected = (what: string) => new Error(`국토교통부 실거래가 공개시스템의 응답이 예상과 다릅니다 (${what}). 사이트가 바뀌었거나 접속이 제한된 것일 수 있습니다. 우회하지 않고 멈춥니다. 잠시 뒤에 다시 시도하거나 rt.molit.go.kr에서 직접 확인해 주세요.`);
const kstDate = (ms: number) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);
const lastDay = (month: string) => `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`;
/** 이번 달부터 거꾸로 n달. "2026-12", "2026-11", … */
export function monthsBack(today: string, n: number): string[] {
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(year, month - 1 - i, 1)).toISOString().slice(0, 7));
}

/** 화면의 양식(frm_xls)과 같은 칸들. 아파트(A) 매매(1), 지번 주소 기준으로 시군구와 계약 기간만 채운다. */
export function tradeForm(region: Pick<Sigungu, "code" | "sidoCode">, from: string, to: string): Record<string, string> {
  return {
    srhThingNo: "A", srhDelngSecd: "1", srhAddrGbn: "1", srhLfstsSecd: "1", sidoNm: "", sggNm: "", emdNm: "", loadNm: "", areaNm: "", hsmpNm: "", mobileAt: "",
    srhFromDt: from, srhToDt: to, srhNewRonSecd: "", srhSidoCd: region.sidoCode, srhSggCd: region.code, srhEmdCd: "", srhRoadNm: "", srhLoadCd: "", srhHsmpCd: "",
    srhArea: "", srhFromAmount: "", srhToAmount: "",
  };
}

type Dong = { code: string; name: string };
type Stamped<T> = { at: number; list: T[] };
type RegionCache = { v: 1; sido?: Stamped<Sido>; sigungu: Record<string, Stamped<Sigungu>>; dong: Record<string, Stamped<Dong>> };
type MonthCache = ParsedTrades & { v: 1; sigunguCode: string; month: string; fetchedAt: number };
type MonthUsed = MonthCache & { cached: boolean; stale: boolean };
export type TradesInput = { sigungu: string; dong?: string; apartment?: string; areaMin?: number; areaMax?: number; months?: number; dealType?: "sale" };

export function createRealEstate(deps: RealEstateDeps) {
  const limits: RealEstateLimits = { ...REAL_ESTATE_LIMITS, ...deps.limits };
  // 부를 때마다 읽는다: 테스트가 나중에 가짜를 끼울 수 있게.
  const now = () => (deps.now ?? Date.now)();
  const sleep = (ms: number) => (deps.sleep ?? ((wait: number) => new Promise<void>((done) => setTimeout(done, wait))))(ms);
  const send: RealEstateFetch = (url, init) => (deps.fetch ?? ((u, i) => fetch(u, i)))(url, init);
  /** 답변 한 번 동안 새로 내려받은 횟수. */
  const runs = new Map<string, { downloads: number }>();
  let session: { cookie: string; at: number } | null = null;
  let lastRequestAt: number | null = null;
  /** 요청은 한 번에 하나씩 차례로 보낸다. */
  let lane: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = lane.then(work);
    lane = next.catch(() => {});
    return next;
  };

  // ── 파일 ────────────────────────────────────────────────────────────────
  const file = (name: string) => join(deps.cacheDir, name);
  const readJson = <T>(name: string): T | null => {
    try { return existsSync(file(name)) ? (JSON.parse(readFileSync(file(name), "utf8")) as T) : null; } catch { return null; }
  };
  const writeJson = (name: string, value: unknown) => {
    mkdirSync(deps.cacheDir, { recursive: true, mode: 0o700 });
    writeFileSync(file(name), JSON.stringify(value), { mode: 0o600 });
  };
  const regions = (): RegionCache => {
    const saved = readJson<RegionCache>("regions.json");
    return saved?.v === 1 ? { v: 1, sido: saved.sido, sigungu: saved.sigungu ?? {}, dong: saved.dong ?? {} } : { v: 1, sigungu: {}, dong: {} };
  };
  const fresh = (stamp: { at: number } | undefined, ttl: number): boolean => !!stamp && now() - stamp.at < ttl && now() >= stamp.at;
  const monthFile = (code: string, month: string) => `apt-sale-${code}-${month.replace("-", "")}.json`;
  /** 이 컴퓨터에서 오늘 내려받은 횟수. 사이트가 알려 주는 횟수와 함께 본다. */
  const usedHere = (): number => {
    const saved = readJson<{ date: string; count: number }>("downloads.json");
    return saved?.date === kstDate(now()) && Number.isInteger(saved.count) ? saved.count : 0;
  };

  // ── 요청 ────────────────────────────────────────────────────────────────
  async function request(method: "GET" | "POST", path: string, form?: Record<string, string>, cookie?: string): Promise<FetchResult> {
    if (lastRequestAt !== null) {
      const wait = limits.requestGapMs - (now() - lastRequestAt);
      if (wait > 0) await sleep(wait);
    }
    const headers: Record<string, string> = { "user-agent": USER_AGENT, accept: "*/*", "accept-language": "ko-KR,ko;q=0.9" };
    if (cookie) Object.assign(headers, { cookie, referer: `${MOLIT_ORIGIN}${FORM_PAGE}` });
    if (form) headers["content-type"] = "application/x-www-form-urlencoded; charset=UTF-8";
    let res: FetchResult;
    try {
      res = await send(`${MOLIT_ORIGIN}${path}`, { method, headers, body: form ? new URLSearchParams(form).toString() : undefined, signal: AbortSignal.timeout(limits.timeoutMs), redirect: "manual" });
    } catch {
      throw new Error("국토교통부 실거래가 공개시스템에 연결하지 못했습니다. 잠시 뒤에 다시 시도해 주세요.");
    } finally {
      lastRequestAt = now();
    }
    if (res.status !== 200) throw unexpected(`응답 코드 ${res.status}`);
    return res;
  }
  /** 양식 화면을 한 번 열어 세션 쿠키를 받는다. 쿠키는 기억만 하고 어디에도 적지 않는다. */
  async function cookie(): Promise<string> {
    if (session && fresh(session, limits.sessionTtlMs)) return session.cookie;
    const res = await request("GET", FORM_PAGE);
    const raw = res.headers.getSetCookie?.() ?? (res.headers.get("set-cookie") ?? "").split(/,(?=\s*[\w.-]+=)/);
    const pairs = raw.map((line) => line.split(";")[0].trim()).filter((pair) => /^[\w.-]+=.+/.test(pair));
    if (!pairs.some((pair) => pair.startsWith("JSESSIONID="))) throw unexpected("세션을 받지 못했습니다");
    session = { cookie: pairs.join("; "), at: now() };
    return session.cookie;
  }
  const post = async (path: string, form: Record<string, string>) => request("POST", path, form, await cookie());
  async function postJson(path: string, form: Record<string, string>, what: string): Promise<unknown> {
    const res = await post(path, form);
    try { return JSON.parse(Buffer.from(await res.arrayBuffer()).toString("utf8")); } catch { throw unexpected(what); }
  }
  const refused = (message: string) => (/횟수|100건/.test(message)
    ? new Error(`국토교통부 실거래가 공개시스템의 하루 내려받기 한도(${limits.siteDailyLimit}번)에 닿았습니다. 내일 다시 물어보거나, 이미 받아 둔 지역·기간으로 물어봐 주세요.`)
    : new Error(`국토교통부 실거래가 공개시스템이 요청을 받지 않았습니다: ${message.replace(/\s+/g, " ").slice(0, 200)}`));

  // ── 지역 목록 ───────────────────────────────────────────────────────────
  const rows = (value: unknown, what: string): Record<string, unknown>[] => {
    if (!Array.isArray(value) || value.some((row) => !row || typeof row !== "object")) throw unexpected(what);
    return value as Record<string, unknown>[];
  };
  const coded = (row: Record<string, unknown>, codeKey: string, nameKey: string, what: string): { code: string; name: string } => {
    const code = row[codeKey], name = row[nameKey];
    if (typeof code !== "string" || !/^\d{5}$/.test(code) || typeof name !== "string" || !name.trim()) throw unexpected(what);
    return { code, name: name.trim().replace(/\s+/g, " ") };
  };
  async function sidoList(): Promise<Sido[]> {
    const cache = regions();
    if (fresh(cache.sido, limits.regionTtlMs)) return cache.sido!.list;
    const list = rows(await postJson(PATHS.sido, {}, "시도 목록"), "시도 목록").map((row) => coded(row, "signguCode", "ctprvnNm", "시도 목록"));
    if (!list.length) throw unexpected("시도 목록이 비어 있습니다");
    writeJson("regions.json", { ...regions(), sido: { at: now(), list } });
    return list;
  }
  async function sigunguList(sido: Sido): Promise<Sigungu[]> {
    const cache = regions();
    if (fresh(cache.sigungu[sido.code], limits.regionTtlMs)) return cache.sigungu[sido.code].list;
    // 화면은 시도 코드의 앞 두 자리를 signguCode라는 이름으로 보낸다.
    const list = rows(await postJson(PATHS.sigungu, { signguCode: sido.code.slice(0, 2) }, "시군구 목록"), "시군구 목록")
      .map((row) => ({ ...coded(row, "signguCode", "signguNm", "시군구 목록"), sido: sido.name, sidoCode: sido.code }));
    const next = regions();
    next.sigungu[sido.code] = { at: now(), list };
    writeJson("regions.json", next);
    return list;
  }
  /** 최근 1년 동안 아파트 매매 신고가 있는 읍면동. 사이트가 신고 자료가 있는 곳만 돌려준다. */
  async function dongList(region: Sigungu): Promise<Dong[]> {
    const cache = regions();
    if (fresh(cache.dong[region.code], limits.dongTtlMs)) return cache.dong[region.code].list;
    const today = kstDate(now());
    const from = `${monthsBack(today, 12).at(-1)!}-01`;
    const answer = await postJson(PATHS.dong, tradeForm(region, from, today), "읍면동 목록");
    const list = rows((answer as { emdList?: unknown } | null)?.emdList, "읍면동 목록").map((row) => coded(row, "emdCode", "ladNm", "읍면동 목록"));
    const next = regions();
    next.dong[region.code] = { at: now(), list };
    writeJson("regions.json", next);
    return list;
  }
  /** 사용자가 말한 지역 이름을 시군구로 맞춘다. 시도를 적지 않았으면 모든 시도의 목록에서 찾는다. */
  async function findSigungu(query: string): Promise<{ matches: Sigungu[]; dong: string | null }> {
    const sidos = await sidoList();
    const wanted = query.trim();
    if (/^\d{5}$/.test(wanted)) {
      const sido = sidos.find((s) => s.code.slice(0, 2) === wanted.slice(0, 2));
      return { matches: sido ? (await sigunguList(sido)).filter((s) => s.code === wanted) : [], dong: null };
    }
    const { sido, rest, onlySido } = takeSido(wanted, sidos);
    const list: Sigungu[] = [];
    for (const s of sido ? [sido] : sidos) list.push(...await sigunguList(s));
    // 세종처럼 시군구가 하나뿐인 시도는 나머지 말을 동 이름으로 본다.
    if (sido && list.length === 1) return { matches: list, dong: rest.join(" ") || null };
    return onlySido || !rest.length ? { matches: list, dong: null } : matchSigungu(rest, list);
  }

  // ── 한 달 자료 ──────────────────────────────────────────────────────────
  async function downloadMonth(region: Sigungu, month: string, run: { downloads: number }): Promise<MonthCache> {
    const today = kstDate(now());
    const to = lastDay(month) > today ? today : lastDay(month);
    const form = tradeForm(region, `${month}-01`, to);
    // 내려받기 전에 화면이 하듯이 건수를 먼저 묻는다. 0건이면 내려받지 않는다.
    const check = await postJson(PATHS.count, form, "건수 확인") as { cnt?: unknown; error?: unknown } | null;
    if (typeof check?.error === "string" && check.error) throw refused(check.error);
    if (typeof check?.cnt !== "number" || !Number.isInteger(check.cnt) || check.cnt < 0) throw unexpected("건수 확인");
    let parsed: ParsedTrades = { trades: [], rows: 0, cancelled: 0, unreadable: 0 };
    if (check.cnt > 0) {
      // 응답을 읽지 못해도 사이트는 한 번으로 세므로 보내기 전에 센다.
      run.downloads++;
      writeJson("downloads.json", { date: today, count: usedHere() + 1 });
      const res = await post(PATHS.csv, form);
      const bytes = Buffer.from(await res.arrayBuffer());
      const head = bytes.subarray(0, 400).toString("latin1").trimStart();
      if (head.startsWith("{")) {
        let message = "";
        try { message = String((JSON.parse(bytes.toString("utf8")) as { error?: unknown }).error ?? ""); } catch { /* 아래에서 형식 오류로 알린다 */ }
        throw message ? refused(message) : unexpected("자료 대신 다른 응답이 왔습니다");
      }
      if (/^<(!doctype|html|\?xml|script)/i.test(head)) throw unexpected("자료 대신 웹 화면이 왔습니다");
      parsed = parseTradesCsv(bytes);
      if (!parsed.rows) throw unexpected("건수는 있는데 자료가 비어 있습니다");
      if (parsed.trades.some((t) => !t.contractDate.startsWith(month))) throw unexpected("요청한 달이 아닌 계약이 들어 있습니다");
    }
    const saved: MonthCache = { v: 1, sigunguCode: region.code, month, fetchedAt: now(), ...parsed };
    writeJson(monthFile(region.code, month), saved);
    return saved;
  }
  async function usedToday(): Promise<number> {
    const answer = await postJson(PATHS.usedToday, {}, "오늘 내려받은 횟수") as { cnt?: unknown } | null;
    if (typeof answer?.cnt !== "number" || !Number.isInteger(answer.cnt) || answer.cnt < 0) throw unexpected("오늘 내려받은 횟수");
    return Math.max(answer.cnt, usedHere());
  }

  const requireRun = (sessionId: string | null) => {
    const run = sessionId ? runs.get(sessionId) : undefined;
    if (!run) throw new Error("실거래가 조회는 채팅에서 답하는 동안에만 쓸 수 있습니다.");
    return run;
  };
  const label = (s: Sigungu) => (s.name === s.sido ? s.sido : `${s.sido} ${s.name}`);

  return {
    limits,
    /** 답변을 시작할 때 부른다. 내려받기 횟수는 답변마다 새로 센다. */
    beginRun(sessionId: string) { if (!runs.has(sessionId)) runs.set(sessionId, { downloads: 0 }); },
    endRun(sessionId: string) { runs.delete(sessionId); },
    isActive: (sessionId: string) => runs.has(sessionId),

    /** 지역 이름을 시군구·읍면동과 그 코드로 맞춘다. 검색어는 밖으로 보내지 않고, 받아 온 목록과 이 컴퓨터에서 견준다. */
    async regions(sessionId: string | null, input: { query: string }) {
      requireRun(sessionId);
      const query = String(input.query ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
      if (!query) throw new Error("지역 이름을 주세요. 예: 고양시 일산서구 대화동");
      return inTurn(async () => {
        const found = await findSigungu(query);
        const detailed = found.matches.length <= 3 ? found.matches : [];
        const matches = [];
        for (const s of detailed) {
          const dongs = await dongList(s);
          const picked = found.dong ? matchDong(dongs.map((d) => d.name), found.dong) : null;
          matches.push({
            sido: s.sido, sigungu: s.name, sigunguCode: s.code, dongs,
            ...(picked ? { dong: picked.names.length === 1 ? dongs.find((d) => d.name === picked.names[0])! : null, dongCandidates: picked.names.length === 1 ? [] : picked.names.length ? picked.names : picked.candidates } : {}),
          });
        }
        const note = !found.matches.length ? "맞는 시군구를 찾지 못했습니다. '고양시 일산서구'나 '서울 강남구'처럼 시군구 이름으로 다시 찾아보세요. 동 이름만으로는 찾지 못합니다."
          : found.matches.length > 3 ? "여러 시군구가 맞습니다. candidates에서 골라 시도 이름과 함께 다시 찾아보세요."
            : found.matches.length > 1 ? "여러 시군구가 맞습니다. 어느 곳인지 확인하고 real_estate_trades에는 시도까지 적어 주세요." : null;
        return {
          query, matches,
          candidates: found.matches.length > 3 ? found.matches.slice(0, 60).map((s) => ({ name: label(s), sigunguCode: s.code })) : [],
          dongsNote: "dongs는 최근 1년 동안 아파트 매매 신고가 있었던 읍면동(법정동)입니다.",
          note, source: { ...MOLIT_SOURCE, asOf: kstDate(now()) },
        };
      });
    },

    /** 시군구의 최근 몇 달 아파트 매매 실거래를 받아(받아 둔 달은 다시 쓰고) 동·단지·면적으로 거른 뒤 요약한다. */
    async trades(sessionId: string | null, input: TradesInput) {
      const run = requireRun(sessionId);
      if (input.dealType && input.dealType !== "sale") throw new Error("지금은 아파트 매매(sale)만 찾아볼 수 있습니다.");
      const monthCount = Math.max(1, Math.min(limits.maxMonths, Math.round(input.months ?? limits.defaultMonths)));
      const sigunguText = String(input.sigungu ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
      if (!sigunguText) throw new Error("시군구 이름을 주세요. 예: 고양시 일산서구");
      for (const key of ["areaMin", "areaMax"] as const) if (input[key] !== undefined && !(Number.isFinite(input[key]) && input[key]! >= 0)) throw new Error("전용면적 범위(areaMin, areaMax)는 0 이상의 숫자(㎡)로 주세요.");
      return inTurn(async () => {
        const found = await findSigungu(sigunguText);
        if (!found.matches.length) throw new Error(`'${sigunguText}'에 맞는 시군구를 찾지 못했습니다. real_estate_regions로 이름을 먼저 확인해 주세요.`);
        if (found.matches.length > 1) throw new Error(`'${sigunguText}'에 맞는 시군구가 여러 곳입니다: ${found.matches.slice(0, 12).map(label).join(", ")}${found.matches.length > 12 ? " 등" : ""}. 시도 이름까지 적어 한 곳으로 정해 주세요.`);
        const region = found.matches[0];
        const dongText = (input.dong ?? found.dong ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
        const today = kstDate(now());
        const recent = monthsBack(today, 2);

        const used: MonthUsed[] = [];
        const notFetched: { month: string; reason: string }[] = [];
        let siteUsed: number | null = null;
        for (const month of monthsBack(today, monthCount)) {
          const saved = readJson<MonthCache>(monthFile(region.code, month));
          const cached = saved?.v === 1 && saved.month === month && saved.sigunguCode === region.code && Array.isArray(saved.trades) ? saved : null;
          if (cached && fresh({ at: cached.fetchedAt }, recent.includes(month) ? limits.recentMonthTtlMs : limits.pastMonthTtlMs)) { used.push({ ...cached, cached: true, stale: false }); continue; }
          let reason: string | null = null;
          if (run.downloads >= limits.downloadsPerAnswer) {
            reason = `이번 답변에서 새로 내려받을 수 있는 ${limits.downloadsPerAnswer}번(달마다 1번)을 다 썼습니다. 받아 온 자료로 답하고, 나머지 기간은 다음 질문에서 이어서 받을 수 있습니다.`;
          } else {
            siteUsed ??= await usedToday();
            if (siteUsed >= limits.dailyStopAt) reason = `국토교통부 실거래가 공개시스템은 하루에 ${limits.siteDailyLimit}번까지만 내려받을 수 있는데 오늘 이미 ${siteUsed}번을 써서, 여유를 남기려고 더 받지 않습니다. 내일 다시 물어보거나, 이미 받아 둔 지역·기간으로 물어봐 주세요.`;
          }
          if (reason) {
            // 새로 받지 못하면 오래된 것이라도 받아 둔 자료를 쓰고, 그 사실을 알린다.
            if (cached) used.push({ ...cached, cached: true, stale: true }); else notFetched.push({ month, reason });
            continue;
          }
          const before = run.downloads;
          used.push({ ...await downloadMonth(region, month, run), cached: false, stale: false });
          if (siteUsed !== null) siteUsed += run.downloads - before;
        }
        if (!used.length) throw new Error(notFetched[0].reason);

        const all = used.flatMap((m) => m.trades);
        const dongCounts = new Map<string, number>();
        for (const t of all) dongCounts.set(t.dong, (dongCounts.get(t.dong) ?? 0) + 1);
        const picked = dongText ? matchDong([...dongCounts.keys()], dongText) : null;
        if (picked && !picked.names.length && picked.candidates.length) throw new Error(`'${dongText}'에 맞는 동이 여러 곳입니다: ${picked.candidates.join(", ")}. 하나로 정해 주세요.`);
        const filter = { dongs: picked?.names, apartment: input.apartment?.trim() || undefined, areaMin: input.areaMin, areaMax: input.areaMax };
        const matched: Trade[] = picked && !picked.names.length ? [] : filterTrades(all, filter);
        const summary = summariseTrades(matched);
        const sum = (pick: (m: MonthUsed) => number) => used.reduce((total, m) => total + pick(m), 0);
        const months = [...used].sort((a, b) => (a.month < b.month ? 1 : -1));
        const oldestFetch = Math.min(...used.map((m) => m.fetchedAt));
        const notes: string[] = [];
        if (picked && !picked.names.length) notes.push(`'${dongText}'의 거래가 이 기간 자료에 없습니다. 동 이름이 다르거나 거래가 없었을 수 있습니다. dongs에서 이 시군구의 동을 확인해 주세요.`);
        else if (!matched.length) notes.push("조건에 맞는 거래가 없습니다. 기간을 늘리거나 단지·면적 조건을 풀어 보세요.");
        if (notFetched.length) notes.push(`${notFetched.map((m) => m.month).join(", ")}은 받지 못했습니다: ${notFetched[0].reason}`);
        if (months.some((m) => m.stale)) notes.push(`${months.filter((m) => m.stale).map((m) => m.month).join(", ")}은 새로 받지 못해 전에 받아 둔 자료를 썼습니다.`);
        return {
          region: { sido: region.sido, sigungu: region.name, sigunguCode: region.code, dong: picked?.names.length ? [...new Set(picked.names.map((n) => n.split(" ")[0]))].join(", ") : null },
          filters: { dealType: "sale", apartment: filter.apartment ?? null, areaMin: input.areaMin ?? null, areaMax: input.areaMax ?? null },
          period: {
            from: `${months.at(-1)!.month}-01`, to: lastDay(months[0].month) > today ? today : lastDay(months[0].month), basis: "계약일",
            months: months.map((m) => ({ month: m.month, trades: m.trades.length, cancelled: m.cancelled, fetchedAt: new Date(m.fetchedAt).toISOString(), cached: m.cached, ...(m.stale ? { stale: true } : {}) })),
            notFetched,
          },
          counts: {
            /** 이 시군구에서 기간 안에 신고된 줄 수와, 그 가운데 뺀 것. */
            reportedInSigungu: sum((m) => m.rows), cancelledExcluded: sum((m) => m.cancelled), unreadableExcluded: sum((m) => m.unreadable),
            /** 동·단지·면적 조건까지 맞는 거래 수. 아래 요약은 이 거래들로 만들었다. */
            matched: matched.length, directDeals: matched.filter((t) => t.dealMethod === "직거래").length,
          },
          area: summary.area,
          complexes: summary.complexes.slice(0, limits.complexes),
          complexesOmitted: Math.max(0, summary.complexes.length - limits.complexes),
          recentTrades: matched.slice(0, limits.recentTrades).map((t) => ({ date: t.contractDate, dong: t.dong, complex: t.complex, areaM2: t.areaM2, price: t.price, floor: t.floor, builtYear: t.builtYear, dealMethod: t.dealMethod })),
          dongs: [...dongCounts].map(([name, trades]) => ({ name, trades })).sort((a, b) => b.trades - a.trades || (a.name < b.name ? -1 : 1)),
          notes,
          /** todayAtSite는 사이트가 알려 준 오늘의 횟수(새로 받을 일이 없어 묻지 않았으면 null), todayFromThisApp은 이 앱이 오늘 받은 횟수다. */
          downloads: { thisAnswer: run.downloads, perAnswerLimit: limits.downloadsPerAnswer, todayAtSite: siteUsed, todayFromThisApp: usedHere(), siteDailyLimit: limits.siteDailyLimit },
          source: { ...MOLIT_SOURCE, asOf: kstDate(oldestFetch) },
          caveats: [
            "계약일 기준 자료입니다. 계약한 뒤 30일 안에 신고하므로 최근 한두 달은 아직 신고되지 않은 거래가 빠져 있을 수 있습니다.",
            "신고 내용은 수시로 바뀌거나 해제되어, 받아 온 시점에 따라 건수와 내용이 달라질 수 있습니다. 해제된 계약은 뺐습니다.",
            "국토교통부가 참고용으로 제공하는 정보이며 법적 효력이 없습니다.",
            "실거래가는 지난 계약의 가격입니다. 지금 나와 있는 호가나, 금융사가 담보로 평가하는 값(KB시세·감정가)이 아닙니다.",
            "exclusivePyeong은 전용면적을 평으로 바꾼 값입니다. 흔히 말하는 평형(공급면적 기준)보다 작습니다.",
            "직거래(directDeals)는 가족 간 거래 등으로 시세와 다를 수 있습니다.",
          ],
        };
      });
    },
  };
}
export type RealEstate = ReturnType<typeof createRealEstate>;
