// 실거래가: CSV 읽기, 요약, 지역 이름 맞추기, 받아 둔 자료 다시 쓰기, 내려받기 한도, 밖으로 나가는 요청의 내용.
// 실제 사이트 대신 정해 둔 응답을 돌려주는 가짜를 끼운다. 바깥 인터넷에는 나가지 않는다. 단지 이름과 가격은 지어낸 것이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  areaBands, filterTrades, matchDong, matchSigungu, median, parseTradesCsv, sidoAliases, splitAddress, summariseTrades, takeSido,
  type Sido, type Sigungu, type Trade,
} from "../src/core/realestate.ts";
import { createRealEstate, monthsBack, REAL_ESTATE_LIMITS, tradeForm, type RealEstateFetch, type RealEstateLimits } from "../src/agent/realestate.ts";

// ── EUC-KR로 저장한 CSV 만들기 ────────────────────────────────────────────
// Node에는 EUC-KR로 쓰는 기능이 없어, 읽는 쪽(TextDecoder)을 뒤집어 글자표를 만든다.
const EUC_KR = (() => {
  const decoder = new TextDecoder("euc-kr");
  const table = new Map<string, number[]>();
  for (let lead = 0xa1; lead <= 0xfe; lead++) for (let trail = 0xa1; trail <= 0xfe; trail++) {
    const ch = decoder.decode(Uint8Array.of(lead, trail));
    if (ch.length === 1 && ch !== "�") table.set(ch, [lead, trail]);
  }
  return table;
})();
const eucKr = (text: string) => Buffer.from([...text].flatMap((ch) => {
  if (ch.charCodeAt(0) < 0x80) return [ch.charCodeAt(0)];
  const bytes = EUC_KR.get(ch);
  if (!bytes) throw new Error(`EUC-KR에 없는 글자: ${ch}`);
  return bytes;
}));

const NOTICE = [
  `"□ 본 서비스에서 제공하는 정보는 법적인 효력이 없으므로 참고용으로만 활용하시기 바랍니다."`,
  `"□ 신고정보가 실시간 변경, 해제되어 제공시점에 따라 공개건수 및 내용이 상이할 수 있는 점 참고하시기 바랍니다."`,
  `"□ 본 자료는 계약일 기준입니다. (※ 7월 계약, 8월 신고건 → 7월 거래건으로  제공)"`,
  `""`,
  `"□ 검색조건"`, `"계약일자 : 2026-11-01 ~ 2026-11-30"`, `"실거래구분 : 아파트(매매)"`, `"주소구분 : 지번주소"`, `"시도 : "`, `"시군구 : "`, `"금액선택 : 전체"`,
];
const HEADER = ["NO", "시군구", "번지", "본번", "부번", "단지명", "전용면적(㎡)", "계약년월", "계약일", "거래금액(만원)", "동", "층", "매수자", "매도자", "건축년도", "도로명", "해제사유발생일", "거래유형", "중개사소재지", "등기일자"];
type Row = { dong?: string; complex: string; area: string; month?: string; day: string; price: string; floor?: string; built?: string; cancelled?: string; method?: string };
const line = (cells: string[]) => cells.map((c) => `"${c}"`).join(",");
const csv = (rows: Row[], header: string[] = HEADER) => eucKr([
  ...NOTICE, line(header),
  ...rows.map((r, i) => line([String(i + 1), `경기도 고양시 일산서구 ${r.dong ?? "대화동"}`, "2570", "2570", "0000", r.complex, r.area, r.month ?? "202611", r.day, r.price, "-", r.floor ?? "5", "개인", "개인", r.built ?? "2003", "대화로 1", r.cancelled ?? "-", r.method ?? "중개거래", "경기 고양시 일산서구", "-"])),
].join("\r\n") + "\r\n");

const ROWS: Row[] = [
  { complex: "가나마을(1단지)", area: "84.2865", day: "30", price: "35,000", floor: "16" },
  { complex: "가나마을(1단지)", area: "84.9000", day: "12", price: "37,000", floor: "3" },
  { complex: "가나마을(1단지)", area: "84.2865", day: "05", price: "36,000", floor: "9" },
  { complex: "가나마을(1단지)", area: "59.9700", day: "20", price: "25,000", floor: "-" },
  { complex: "가나마을(1단지)", area: "59.9700", day: "02", price: "27,000", floor: "2" },
  { complex: "다라아파트", dong: "일산동", area: "119.0530", day: "29", price: "60,000", built: "1994", method: "직거래" },
  { complex: "가나마을(1단지)", area: "84.2865", day: "15", price: "99,000", cancelled: "20261127" },
  { complex: "가나마을(1단지)", area: "84.2865", day: "16", price: "-" },
  { complex: "가나마을(1단지)", area: "85.5000", day: "01", price: "40,000" },
];

test("CSV 읽기: 안내문 줄을 지나 머리글을 찾고, 따옴표 안의 금액을 원으로 바꾸며, 해제된 계약은 빼고 센다", () => {
  const parsed = parseTradesCsv(csv(ROWS));
  assert.deepEqual([parsed.rows, parsed.cancelled, parsed.unreadable, parsed.trades.length], [9, 1, 1, 7]);
  // 최근 계약이 먼저 온다.
  assert.deepEqual(parsed.trades.map((t) => t.contractDate), ["2026-11-30", "2026-11-29", "2026-11-20", "2026-11-12", "2026-11-05", "2026-11-02", "2026-11-01"]);
  assert.deepEqual(parsed.trades[0], {
    sido: "경기도", sigungu: "고양시 일산서구", dong: "대화동", lot: "2570", complex: "가나마을(1단지)", areaM2: 84.2865, contractDate: "2026-11-30",
    price: 350_000_000, floor: 16, builtYear: 2003, dealMethod: "중개거래", road: "대화로 1",
  });
  assert.equal(parsed.trades[2].floor, null); // 층이 "-"
  assert.equal(parsed.trades[1].dealMethod, "직거래");
  assert.ok(!parsed.trades.some((t) => t.price === 990_000_000)); // 해제된 계약
});

test("CSV 읽기: 머리글이 예상과 다르면 짐작하지 않고 무엇이 다른지 말한다", () => {
  const renamed = HEADER.map((h) => (h === "거래금액(만원)" ? "금액" : h === "해제사유발생일" ? "해제일" : h));
  assert.throws(() => parseTradesCsv(csv(ROWS, renamed)), /자료 형식이 예상과 다릅니다 \(없는 열: 거래금액\(만원\), 해제사유발생일\).*짐작해서 읽지 않았습니다/);
  assert.throws(() => parseTradesCsv(eucKr(NOTICE.join("\r\n"))), /머리글 줄이 없습니다/);
  assert.throws(() => parseTradesCsv(Buffer.from("<html><table><tr><td>NO</td></tr></table></html>")), /CSV가 아닙니다/);
  // 열 순서가 바뀌거나 열이 더 생겨도 이름으로 찾아 읽는다.
  const moved = parseTradesCsv(eucKr([line(["NO", "새 열", ...HEADER.slice(1)]), line(["1", "x", "경기도 고양시 일산서구 대화동", "1", "0001", "0000", "가나마을", "59.97", "202611", "03", "25,500", "-", "7", "개인", "개인", "1995", "-", "-", "중개거래", "-", "-"])].join("\n")));
  assert.deepEqual([moved.trades[0].price, moved.trades[0].contractDate, moved.trades[0].road], [255_000_000, "2026-11-03", null]);
});

test("주소 나누기: 시도, 시군구(구가 있는 시 포함), 법정동(읍·면은 리까지)", () => {
  assert.deepEqual(splitAddress("경기도 고양시 일산서구 대화동"), { sido: "경기도", sigungu: "고양시 일산서구", dong: "대화동" });
  assert.deepEqual(splitAddress("서울특별시 강남구 역삼동"), { sido: "서울특별시", sigungu: "강남구", dong: "역삼동" });
  assert.deepEqual(splitAddress("경기도 양평군 양평읍 양근리"), { sido: "경기도", sigungu: "양평군", dong: "양평읍 양근리" });
  assert.deepEqual(splitAddress("세종특별자치시 어진동"), { sido: "세종특별자치시", sigungu: "", dong: "어진동" });
});

test("요약: 단지 × 면적대의 건수, 중위·최저·최고, 최근 거래. 짝수 개의 중위값은 가운데 두 값의 평균이다", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  const { trades } = parseTradesCsv(csv(ROWS));
  const { area, complexes } = summariseTrades(trades);
  // 단지: 거래가 많은 순.
  assert.deepEqual(complexes.map((c) => [c.complex, c.dong, c.builtYear, c.count, c.latestDate]), [["가나마을(1단지)", "대화동", 2003, 6, "2026-11-30"], ["다라아파트", "일산동", 1994, 1, "2026-11-29"]]);
  // 면적대: 84.2865와 84.9는 한 묶음, 85.5는 1㎡를 넘어 따로. 거래가 많은 순.
  const [b84, b59, b85] = complexes[0].bands;
  assert.deepEqual(complexes[0].bands.map((b) => [b.label, b.count]), [["84㎡", 3], ["59㎡", 2], ["85㎡", 1]]);
  // 84㎡: 3억 5천, 3억 6천, 3억 7천 → 중위 3억 6천. 최근 거래는 11월 30일 16층 3억 5천.
  assert.deepEqual([b84.medianPrice, b84.minPrice, b84.maxPrice, b84.areaM2, b84.areaMin, b84.areaMax], [360_000_000, 350_000_000, 370_000_000, 84.29, 84.2865, 84.9]);
  assert.deepEqual(b84.latest, { date: "2026-11-30", price: 350_000_000, floor: 16 });
  assert.equal(b84.exclusivePyeong, 25.5); // 84.29 ÷ 3.305785
  assert.equal(b84.medianPricePerM2, Math.round(360_000_000 / 84.2865));
  // 59㎡: 2억 5천, 2억 7천 → 중위 2억 6천 (짝수 개).
  assert.deepEqual([b59.medianPrice, b59.latest.date, b59.latest.floor, b59.exclusivePyeong], [260_000_000, "2026-11-20", null, 18.1]);
  assert.deepEqual([b85.count, b85.medianPrice], [1, 400_000_000]);
  // 지역 전체: 7건, 2.5 2.7 3.5 3.6 3.7 4.0 6.0억 → 중위 3억 6천. 면적대는 전용면적의 정수 부분으로 묶는다.
  assert.deepEqual([area!.count, area!.medianPrice, area!.minPrice, area!.maxPrice, area!.from, area!.to, area!.directDeals], [7, 360_000_000, 250_000_000, 600_000_000, "2026-11-01", "2026-11-30", 1]);
  assert.deepEqual(area!.bands.map((b) => [b.label, b.count]), [["84㎡", 3], ["59㎡", 2], ["85㎡", 1], ["119㎡", 1]]);
  // 같은 입력은 순서를 섞어도 같은 결과.
  assert.deepEqual(summariseTrades([...trades].reverse()), { area, complexes });
  assert.deepEqual(summariseTrades([]), { area: null, complexes: [] });
});

test("면적대 이름이 겹치면 소수 첫째 자리까지 적어 구분한다", () => {
  const t = (areaM2: number, price: number): Trade => ({ sido: "경기도", sigungu: "고양시 일산서구", dong: "대화동", lot: "1", complex: "가나마을", areaM2, contractDate: "2026-11-10", price, floor: 3, builtYear: 2000, dealMethod: "중개거래", road: null });
  // 83.2에서 시작한 묶음(83.2, 84.1, 84.1)과 84.5 하나: 둘 다 "84㎡"가 되므로 84.1㎡, 84.5㎡로 적는다.
  const bands = areaBands([t(83.2, 300_000_000), t(84.1, 310_000_000), t(84.1, 320_000_000), t(84.5, 330_000_000)]);
  assert.deepEqual(bands.map((b) => [b.label, b.count, b.medianPrice]), [["84.1㎡", 3, 310_000_000], ["84.5㎡", 1, 330_000_000]]);
});

test("거르기: 동, 단지 이름의 일부, 전용면적 범위", () => {
  const { trades } = parseTradesCsv(csv(ROWS));
  assert.equal(filterTrades(trades, { dongs: ["대화동"] }).length, 6);
  assert.equal(filterTrades(trades, { apartment: "가나 마을" }).length, 6);
  assert.deepEqual(filterTrades(trades, { areaMin: 84, areaMax: 85 }).map((t) => t.areaM2), [84.2865, 84.9, 84.2865]);
  assert.deepEqual(matchDong(["대화동", "일산동", "주엽동"], "대화동"), { names: ["대화동"], candidates: [] });
  assert.deepEqual(matchDong(["대화동", "일산동", "주엽동"], "대화"), { names: ["대화동"], candidates: [] });
  assert.deepEqual(matchDong(["대화동", "일산동", "주엽동"], "산"), { names: ["일산동"], candidates: [] });
  assert.deepEqual(matchDong(["대화동", "일산동", "주엽동"], "동"), { names: [], candidates: ["대화동", "일산동", "주엽동"] });
  assert.deepEqual(matchDong(["대화동", "일산동"], "장항동"), { names: [], candidates: [] });
  // 읍·면은 그 아래 리 전체.
  assert.deepEqual(matchDong(["양평읍 양근리", "양평읍 공흥리", "용문면 다문리"], "양평읍").names, ["양평읍 공흥리", "양평읍 양근리"]);
});

// ── 지역 이름 맞추기 ─────────────────────────────────────────────────────
const SIDOS: Sido[] = [{ code: "11000", name: "서울특별시" }, { code: "26000", name: "부산광역시" }, { code: "41000", name: "경기도" }, { code: "44000", name: "충청남도" }, { code: "36000", name: "세종특별자치시" }, { code: "12000", name: "전남광주통합특별시" }];
const SIGUNGU: Record<string, [string, string][]> = {
  "11": [["11140", "중구"], ["11680", "강남구"]], "26": [["26110", "중구"]],
  "41": [["41281", "고양시 덕양구"], ["41285", "고양시 일산동구"], ["41287", "고양시 일산서구"], ["41610", "광주시"], ["41135", "성남시 분당구"]],
  "44": [["44131", "천안시 동남구"]], "36": [["36110", "세종특별자치시"]], "12": [["12110", "동구"]],
};
const ALL: Sigungu[] = SIDOS.flatMap((s) => SIGUNGU[s.code.slice(0, 2)].map(([code, name]) => ({ code, name, sido: s.name, sidoCode: s.code })));
const codes = (words: string[]) => matchSigungu(words, ALL).matches.map((s) => s.code);

test("지역 이름: 시도는 줄인 이름으로도 알아보고, 시군구는 그대로·일부·줄여 쓴 이름으로 찾으며, 여러 곳이 맞으면 모두 돌려준다", () => {
  assert.ok(sidoAliases("경기도").includes("경기") && sidoAliases("충청남도").includes("충남") && sidoAliases("서울특별시").includes("서울"));
  assert.ok(sidoAliases("전남광주통합특별시").includes("광주") && sidoAliases("전남광주통합특별시").includes("전남"));
  assert.deepEqual(takeSido("경기도 고양시 일산서구", SIDOS), { sido: SIDOS[2], rest: ["고양시", "일산서구"], onlySido: false });
  assert.deepEqual(takeSido("서울 중구", SIDOS).sido, SIDOS[0]);
  assert.deepEqual(takeSido("일산서구 대화동", SIDOS), { sido: null, rest: ["일산서구", "대화동"], onlySido: false });
  assert.equal(takeSido("광주", SIDOS).onlySido, true); // 한 낱말이면 시도
  assert.equal(takeSido("광주시", SIDOS).sido, null);    // 경기도 광주시
  // 목록에 없는 옛 시도 이름이 앞에 붙어 있으면 버리고 모든 시도에서 찾는다.
  assert.deepEqual(takeSido("전라남도 동구", SIDOS), { sido: null, rest: ["동구"], onlySido: false });
  assert.deepEqual(takeSido("광주광역시 동구", SIDOS).rest, ["동구"]);
  // 그대로.
  assert.deepEqual(matchSigungu(["고양시", "일산서구", "대화동"], ALL), { matches: [ALL.find((s) => s.code === "41287")!], dong: "대화동" });
  assert.deepEqual(codes(["일산서구"]), ["41287"]);
  assert.deepEqual(codes(["고양시일산서구"]), ["41287"]);
  assert.deepEqual(codes(["광주시"]), ["41610"]);
  // 줄여 쓴 이름과 일부.
  assert.deepEqual(codes(["고양", "일산서구"]), ["41287"]);
  assert.deepEqual(codes(["분당"]), ["41135"]);
  assert.deepEqual(codes(["강남"]), ["11680"]);
  assert.deepEqual(matchSigungu(["일산서구", "일산동"], ALL).dong, "일산동"); // 동 이름이 다른 구 이름의 앞부분이어도 동으로 본다
  // 여러 곳이 맞는 경우.
  assert.deepEqual(codes(["고양시"]), ["41281", "41285", "41287"]);
  assert.deepEqual(codes(["일산"]), ["41285", "41287"]);
  assert.deepEqual(codes(["중구"]), ["11140", "26110"]);
  // 못 찾는 경우: 동 이름만으로는 찾지 않는다.
  assert.deepEqual(matchSigungu(["대화동"], ALL), { matches: [], dong: "대화동" });
});

// ── 가짜 사이트 ───────────────────────────────────────────────────────────
type Call = { method: string; path: string; body: string; form: Record<string, string>; headers: Record<string, string> };
type Site = { calls: Call[]; used: number; fetch: RealEstateFetch; csvRows: (month: string) => Row[]; respond: Record<string, (call: Call) => { status?: number; body: string | Buffer } | undefined> };
const answer = (body: string | Buffer, status = 200, cookies: string[] = []) => ({
  status, headers: { get: (name: string) => (name.toLowerCase() === "set-cookie" ? cookies.join(", ") || null : null), getSetCookie: () => cookies },
  arrayBuffer: async () => { const b = Buffer.from(body); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; },
});
function fakeSite(): Site {
  const site: Site = {
    calls: [], used: 0, respond: {},
    // 달마다 대화동 두 건(84㎡)과 일산동 한 건, 해제 한 건.
    csvRows: (month) => [
      { complex: "가나마을(1단지)", area: "84.2865", month, day: "20", price: "35,000" },
      { complex: "가나마을(1단지)", area: "84.2865", month, day: "08", price: "37,000" },
      { complex: "다라아파트", dong: "일산동", area: "59.9700", month, day: "05", price: "30,000" },
      { complex: "가나마을(1단지)", area: "84.2865", month, day: "03", price: "90,000", cancelled: `${month}15` },
    ],
    fetch: async (url, init) => {
      const { origin, pathname } = new URL(url);
      assert.equal(origin, "https://rt.molit.go.kr");
      const call: Call = { method: init.method, path: pathname, body: init.body ?? "", form: Object.fromEntries(new URLSearchParams(init.body ?? "")), headers: init.headers };
      site.calls.push(call);
      const custom = site.respond[pathname]?.(call);
      if (custom) return answer(custom.body, custom.status ?? 200);
      if (init.method === "GET" && pathname === "/pt/xls/xls.do") return answer("<html>양식</html>", 200, ["WMONID=abc; Expires=Thu, 09-Dec-2027 13:31:03 GMT; Path=/", "JSESSIONID=fake-session.RT; path=/"]);
      assert.equal(init.method, "POST");
      assert.match(init.headers.cookie ?? "", /JSESSIONID=fake-session\.RT/);
      if (pathname === "/data/sido.do") return answer(JSON.stringify(SIDOS.map((s) => ({ signguCode: s.code, emdCode: "00000", ctprvnNm: s.name }))));
      if (pathname === "/data/sgg.do") return answer(JSON.stringify((SIGUNGU[call.form.signguCode] ?? []).map(([code, name]) => ({ signguCode: code, emdCode: "00000", signguNm: name }))));
      if (pathname === "/cmm/ptEmdList.do") return answer(JSON.stringify({ emdList: [{ emdCode: "10400", ladNm: "대화동" }, { emdCode: "10100", ladNm: "일산동" }, { emdCode: "10200", ladNm: "주엽동" }] }));
      if (pathname === "/pt/xls/ptXlsDownCheck.do") return answer(JSON.stringify({ cnt: site.used }));
      const month = (call.form.srhFromDt ?? "").slice(0, 7).replace("-", "");
      if (pathname === "/pt/xls/ptXlsDownDataCheck.do") return answer(JSON.stringify({ cnt: site.csvRows(month).length }));
      if (pathname === "/pt/xls/ptXlsCSVDown.do") { site.used++; return answer(csv(site.csvRows(month))); }
      throw new Error(`가짜 사이트에 없는 주소: ${pathname}`);
    },
  };
  return site;
}
const NOW = Date.parse("2026-12-09T03:00:00Z"); // 한국 시각 12월 9일 정오
function setup(options: { limits?: Partial<RealEstateLimits>; cacheDir?: string } = {}) {
  const site = fakeSite();
  const clock = { now: NOW }, sleeps: number[] = [];
  const cacheDir = options.cacheDir ?? mkdtempSync(join(tmpdir(), "open-toss-realestate-"));
  const estate = createRealEstate({ cacheDir, fetch: site.fetch, now: () => clock.now, sleep: async (ms) => { sleeps.push(ms); }, limits: options.limits });
  estate.beginRun("s1");
  const downloads = () => site.calls.filter((c) => c.path === "/pt/xls/ptXlsCSVDown.do").length;
  return { site, clock, sleeps, cacheDir, estate, downloads };
}

test("실거래 조회: 달마다 한 번 받아 요약하고, 받아 둔 달은 다시 받지 않는다. 이번 달·지난달만 몇 시간 뒤에 다시 받는다", async () => {
  const { site, clock, cacheDir, estate, downloads, sleeps } = setup();
  assert.deepEqual(monthsBack("2026-12-09", 3), ["2026-12", "2026-11", "2026-10"]);
  assert.deepEqual(monthsBack("2027-01-31", 3), ["2027-01", "2026-12", "2026-11"]);
  const first = await estate.trades("s1", { sigungu: "고양시 일산서구", dong: "대화동", months: 3 });
  assert.equal(downloads(), 3);
  assert.deepEqual(first.region, { sido: "경기도", sigungu: "고양시 일산서구", sigunguCode: "41287", dong: "대화동" });
  assert.deepEqual([first.period.from, first.period.to, first.period.basis], ["2026-10-01", "2026-12-09", "계약일"]);
  assert.deepEqual(first.period.months.map((m) => [m.month, m.trades, m.cancelled, m.cached]), [["2026-12", 3, 1, false], ["2026-11", 3, 1, false], ["2026-10", 3, 1, false]]);
  // 시군구 전체 12줄 가운데 해제 3건을 빼고, 대화동은 6건.
  assert.deepEqual(first.counts, { reportedInSigungu: 12, cancelledExcluded: 3, unreadableExcluded: 0, matched: 6, directDeals: 0 });
  assert.deepEqual([first.area!.count, first.area!.medianPrice], [6, 360_000_000]);
  assert.deepEqual(first.complexes.map((c) => [c.complex, c.count, c.bands[0].label, c.bands[0].medianPrice]), [["가나마을(1단지)", 6, "84㎡", 360_000_000]]);
  assert.deepEqual(first.recentTrades[0], { date: "2026-12-20", dong: "대화동", complex: "가나마을(1단지)", areaM2: 84.2865, price: 350_000_000, floor: 5, builtYear: 2003, dealMethod: "중개거래" });
  assert.deepEqual(first.dongs, [{ name: "대화동", trades: 6 }, { name: "일산동", trades: 3 }]);
  assert.deepEqual(first.source, { title: "국토교통부 실거래가 공개시스템", url: "https://rt.molit.go.kr/pt/xls/xls.do", asOf: "2026-12-09" });
  assert.deepEqual(first.downloads, { thisAnswer: 3, perAnswerLimit: 6, todayAtSite: 3, todayFromThisApp: 3, siteDailyLimit: 100 });
  assert.ok(first.caveats.some((c) => c.includes("계약일 기준")) && first.caveats.some((c) => c.includes("해제")) && first.caveats.some((c) => c.includes("참고용")) && first.caveats.some((c) => c.includes("호가")));
  // 이번 달은 오늘까지만, 지난 달은 말일까지 묻는다.
  const asked = site.calls.filter((c) => c.path === "/pt/xls/ptXlsCSVDown.do").map((c) => [c.form.srhFromDt, c.form.srhToDt]);
  assert.deepEqual(asked, [["2026-12-01", "2026-12-09"], ["2026-11-01", "2026-11-30"], ["2026-10-01", "2026-10-31"]]);
  // 요청 사이에는 쉰다.
  assert.ok(sleeps.length === site.calls.length - 1 && sleeps.every((ms) => ms === REAL_ESTATE_LIMITS.requestGapMs));

  // 같은 답변 안에서 다른 동을 물어도 새로 받지 않는다 (시군구 단위로 받아 두고 동은 이 컴퓨터에서 거른다).
  const before = site.calls.length;
  const other = await estate.trades("s1", { sigungu: "경기 고양시 일산서구", dong: "일산", apartment: "다라", months: 3 });
  assert.equal(site.calls.length, before);
  assert.deepEqual([other.region.dong, other.counts.matched, other.period.months.every((m) => m.cached), other.downloads.todayAtSite], ["일산동", 3, true, null]);
  // 없는 동이나 조건은 오류가 아니라 0건으로 알리고, 이 시군구의 동을 보여 준다.
  const none = await estate.trades("s1", { sigungu: "41287", dong: "장항동", months: 3 });
  assert.deepEqual([none.counts.matched, none.area, none.complexes.length, none.dongs.length], [0, null, 0, 2]);
  assert.match(none.notes[0], /'장항동'의 거래가 이 기간 자료에 없습니다/);

  // 서버를 다시 켜도(새로 만들어도) 받아 둔 파일을 쓴다. 지역 목록도 다시 묻지 않는다.
  const again = setup({ cacheDir });
  await again.estate.trades("s1", { sigungu: "고양시 일산서구", months: 3 });
  assert.equal(again.site.calls.length, 0);

  // 7시간 뒤: 이번 달과 지난달만 다시 받는다. 그 앞의 달은 며칠 동안 그대로 쓴다.
  clock.now = NOW + 7 * 3_600_000;
  const later = await estate.trades("s1", { sigungu: "고양시 일산서구", months: 3 });
  assert.equal(downloads(), 5);
  assert.deepEqual(later.period.months.map((m) => [m.month, m.cached]), [["2026-12", false], ["2026-11", false], ["2026-10", true]]);
  assert.equal(later.source.asOf, "2026-12-09"); // 가장 오래전에 받은 달의 날짜
  clock.now = NOW + 8 * 86_400_000;
  estate.endRun("s1"); estate.beginRun("s1");
  await estate.trades("s1", { sigungu: "고양시 일산서구", months: 1 });
  assert.equal(downloads(), 6); // 한국 날짜로 12월 17일: 이번 달(12월)만
});

test("밖으로 나가는 요청: 지역 코드, 기간, 거래 종류만 보낸다. 동·단지 이름과 검색어는 보내지 않는다", async () => {
  const { site, estate } = setup();
  await estate.regions("s1", { query: "고양시 일산서구 대화동" });
  await estate.trades("s1", { sigungu: "고양시 일산서구", dong: "대화동", apartment: "가나마을", areaMin: 80, areaMax: 90, months: 2 });
  const allowed = new Set(Object.keys(tradeForm({ code: "41287", sidoCode: "41000" }, "2026-11-01", "2026-11-30")));
  const posts = site.calls.filter((c) => c.method === "POST");
  assert.ok(posts.length >= 8);
  for (const call of posts) {
    for (const [key, value] of Object.entries(call.form)) {
      assert.ok(allowed.has(key) || (call.path === "/data/sgg.do" && key === "signguCode"), `${call.path}: ${key}`);
      // 값은 고정된 종류 표시(A, 1), 지역 코드, 날짜뿐이다.
      assert.match(value, /^(|A|1|\d{2}|\d{5}|\d{4}-\d{2}-\d{2})$/, `${call.path}: ${key}=${value}`);
    }
    assert.ok(!/[^\x00-\x7f]/.test(decodeURIComponent(call.body)), `${call.path}: 한글이 실려 있다`);
  }
  const download = posts.find((c) => c.path === "/pt/xls/ptXlsCSVDown.do")!;
  assert.deepEqual([download.form.srhThingNo, download.form.srhDelngSecd, download.form.srhSidoCd, download.form.srhSggCd, download.form.srhEmdCd, download.form.srhHsmpCd, download.form.srhArea], ["A", "1", "41000", "41287", "", "", ""]);
  // 머리말: 무엇이 접속하는지, 세션 쿠키, 양식 화면 주소. 그 밖의 것은 없다.
  for (const call of site.calls) {
    assert.deepEqual(Object.keys(call.headers).filter((h) => !["user-agent", "accept", "accept-language", "cookie", "referer", "content-type"].includes(h)), []);
    assert.match(call.headers["user-agent"], /open-toss/);
  }
  assert.equal(site.calls[0].headers.cookie, undefined); // 처음 여는 양식 화면에는 쿠키가 없다
  assert.equal(download.headers.referer, "https://rt.molit.go.kr/pt/xls/xls.do?mobileAt=");
});

test("지역 찾기: 한 곳이면 읍면동과 코드까지, 여러 곳이면 후보를 돌려준다", async () => {
  const { site, estate } = setup();
  const one = await estate.regions("s1", { query: "고양 일산서구 대화" });
  assert.deepEqual(one.matches.map((m) => [m.sido, m.sigungu, m.sigunguCode, m.dong, m.dongs.length]), [["경기도", "고양시 일산서구", "41287", { code: "10400", name: "대화동" }, 3]]);
  assert.equal(one.note, null);
  // 시도를 적지 않으면 모든 시도의 시군구 목록을 한 번 받아 둔다.
  assert.equal(site.calls.filter((c) => c.path === "/data/sgg.do").length, SIDOS.length);
  const before = site.calls.length;
  const two = await estate.regions("s1", { query: "중구" });
  assert.deepEqual(two.matches.map((m) => `${m.sido} ${m.sigungu}`), ["서울특별시 중구", "부산광역시 중구"]);
  assert.match(two.note!, /여러 시군구/);
  assert.equal(site.calls.length - before, 2); // 두 곳의 읍면동 목록만 새로 받는다
  const many = await estate.regions("s1", { query: "경기" });
  assert.deepEqual([many.matches.length, many.candidates.length, many.candidates[0]], [0, 5, { name: "경기도 고양시 덕양구", sigunguCode: "41281" }]);
  const sejong = await estate.regions("s1", { query: "세종 대화동" });
  assert.deepEqual(sejong.matches.map((m) => [m.sigungu, m.sigunguCode, m.dong?.name]), [["세종특별자치시", "36110", "대화동"]]);
  const nowhere = await estate.regions("s1", { query: "대화동" });
  assert.deepEqual(nowhere.matches, []);
  assert.match(nowhere.note!, /동 이름만으로는 찾지 못합니다/);
  // 시군구가 한 곳으로 정해지지 않으면 실거래 조회는 후보를 알려 주고 멈춘다.
  await assert.rejects(estate.trades("s1", { sigungu: "중구" }), /시군구가 여러 곳입니다: 서울특별시 중구, 부산광역시 중구.*시도 이름까지/);
  await assert.rejects(estate.trades("s1", { sigungu: "없는구" }), /맞는 시군구를 찾지 못했습니다/);
  await assert.rejects(estate.trades("s1", { sigungu: "고양시 일산서구", dong: "동", months: 1 }), /'동'에 맞는 동이 여러 곳입니다: 대화동, 일산동/);
});

test("내려받기 한도: 답변 한 번에 6번까지만 새로 받고, 다음 답변에서 이어서 받는다", async () => {
  const { estate, downloads } = setup();
  const year = await estate.trades("s1", { sigungu: "고양시 일산서구", months: 12 });
  assert.equal(downloads(), 6);
  assert.deepEqual(year.period.months.map((m) => m.month), ["2026-12", "2026-11", "2026-10", "2026-09", "2026-08", "2026-07"]);
  assert.deepEqual(year.period.notFetched.map((m) => m.month), ["2026-06", "2026-05", "2026-04", "2026-03", "2026-02", "2026-01"]);
  assert.match(year.period.notFetched[0].reason, /이번 답변에서 새로 내려받을 수 있는 6번\(달마다 1번\)을 다 썼습니다/);
  assert.ok(year.notes.some((n) => n.startsWith("2026-06, 2026-05")));
  assert.equal(year.period.from, "2026-07-01");
  // 같은 답변에서 다른 시군구는 받아 둔 것이 없으므로 이유를 말하고 멈춘다. 새 요청은 나가지 않는다.
  await assert.rejects(estate.trades("s1", { sigungu: "고양시 일산동구", months: 3 }), /이번 답변에서 새로 내려받을 수 있는 6번/);
  assert.equal(downloads(), 6);
  // 답변이 끝나면 쓸 수 없고, 다음 답변에서는 횟수를 새로 세어 나머지 달을 받는다.
  estate.endRun("s1");
  await assert.rejects(estate.trades("s1", { sigungu: "고양시 일산서구" }), /채팅에서 답하는 동안에만/);
  await assert.rejects(estate.regions(null, { query: "고양시" }), /채팅에서 답하는 동안에만/);
  estate.beginRun("s1");
  const rest = await estate.trades("s1", { sigungu: "고양시 일산서구", months: 12 });
  assert.equal(downloads(), 12);
  assert.deepEqual([rest.period.months.length, rest.period.notFetched.length, rest.period.from, rest.downloads.thisAnswer], [12, 0, "2026-01-01", 6]);
  // 달 수는 1~12로 맞춘다.
  assert.equal((await estate.trades("s1", { sigungu: "고양시 일산서구", months: 40 })).period.months.length, 12);
});

test("하루 한도: 사이트의 오늘 횟수가 한도에 가까우면 더 받지 않고 그렇게 말한다. 받아 둔 자료가 있으면 그것으로 답한다", async () => {
  const { site, clock, estate, downloads } = setup();
  await estate.trades("s1", { sigungu: "고양시 일산서구", months: 2 });
  assert.equal(downloads(), 2);
  site.used = 95;
  // 받아 둔 것이 없는 시군구: 건수 확인도 내려받기도 하지 않고 멈춘다.
  const before = site.calls.length;
  await assert.rejects(estate.trades("s1", { sigungu: "고양시 일산동구", months: 2 }), /하루에 100번까지만 내려받을 수 있는데 오늘 이미 95번을 써서.*내일 다시/);
  assert.deepEqual(site.calls.slice(before).map((c) => c.path), ["/pt/xls/ptXlsDownCheck.do"]);
  // 받아 둔 것이 오래됐어도 새로 받지 못하면 그것을 쓰고 알린다.
  clock.now = NOW + 7 * 3_600_000;
  const stale = await estate.trades("s1", { sigungu: "고양시 일산서구", months: 3 });
  assert.equal(downloads(), 2);
  assert.deepEqual(stale.period.months.map((m) => [m.month, m.cached, m.stale ?? false]), [["2026-12", true, true], ["2026-11", true, true]]);
  assert.deepEqual(stale.period.notFetched.map((m) => m.month), ["2026-10"]);
  assert.ok(stale.notes.some((n) => n.includes("전에 받아 둔 자료를 썼습니다")) && stale.notes.some((n) => n.includes("하루에 100번")));
  // 사이트가 직접 한도를 알려 오는 경우.
  site.used = 0;
  site.respond["/pt/xls/ptXlsDownDataCheck.do"] = () => ({ body: JSON.stringify({ error: "일일 다운로드 횟수는 최대 100건 입니다." }) });
  await assert.rejects(estate.trades("s1", { sigungu: "성남시 분당구", months: 1 }), /하루 내려받기 한도\(100번\)에 닿았습니다/);
  site.respond["/pt/xls/ptXlsDownDataCheck.do"] = () => ({ body: JSON.stringify({ error: "조회 기간을 확인하세요." }) });
  await assert.rejects(estate.trades("s1", { sigungu: "성남시 분당구", months: 1 }), /요청을 받지 않았습니다: 조회 기간을 확인하세요\./);
});

test("응답이 예상과 다르면 짐작하지 않고 멈춘다: 형식이 바뀐 자료, 웹 화면, 막힌 접속, 엉뚱한 달", async () => {
  const changed = /응답이 예상과 다릅니다.*우회하지 않고 멈춥니다/;
  const cases: [string, (site: Site) => void, RegExp][] = [
    ["/pt/xls/ptXlsCSVDown.do", (site) => { site.respond["/pt/xls/ptXlsCSVDown.do"] = () => ({ body: csv(ROWS, HEADER.map((h) => (h === "단지명" ? "단지" : h))) }); }, /자료 형식이 예상과 다릅니다 \(없는 열: 단지명\)/],
    ["/pt/xls/ptXlsCSVDown.do", (site) => { site.respond["/pt/xls/ptXlsCSVDown.do"] = () => ({ body: "<!DOCTYPE html><html><body>자동입력 방지 문자를 입력하세요</body></html>" }); }, /자료 대신 웹 화면이 왔습니다.*우회하지 않고/],
    ["/pt/xls/ptXlsCSVDown.do", (site) => { site.respond["/pt/xls/ptXlsCSVDown.do"] = () => ({ body: csv([{ complex: "가나마을", area: "84.5", month: "202501", day: "03", price: "30,000" }]) }); }, /요청한 달이 아닌 계약/],
    ["/pt/xls/ptXlsCSVDown.do", (site) => { site.respond["/pt/xls/ptXlsCSVDown.do"] = () => ({ status: 403, body: "Forbidden" }); }, /응답 코드 403/],
    ["/pt/xls/ptXlsDownDataCheck.do", (site) => { site.respond["/pt/xls/ptXlsDownDataCheck.do"] = () => ({ body: JSON.stringify({ count: "많음" }) }); }, /건수 확인/],
    ["/data/sido.do", (site) => { site.respond["/data/sido.do"] = () => ({ body: JSON.stringify({ list: [] }) }); }, /시도 목록/],
    ["/data/sgg.do", (site) => { site.respond["/data/sgg.do"] = () => ({ body: JSON.stringify([{ code: "41287", name: "고양시 일산서구" }]) }); }, /시군구 목록/],
    ["/pt/xls/xls.do", (site) => { site.respond["/pt/xls/xls.do"] = () => ({ body: "<html>점검 중</html>" }); }, /세션을 받지 못했습니다/],
  ];
  for (const [path, breakIt, message] of cases) {
    const { site, estate } = setup();
    breakIt(site);
    await assert.rejects(estate.trades("s1", { sigungu: "고양시 일산서구", months: 1 }), (e: Error) => {
      assert.match(e.message, message, path);
      if (!/자료 형식/.test(e.message)) assert.match(e.message, changed, path);
      return true;
    });
  }
  // 연결이 안 되면 그렇게 말한다. 0건인 달은 내려받지 않는다.
  const down = setup();
  down.site.fetch = async () => { throw new Error("ECONNRESET"); };
  const offline = createRealEstate({ cacheDir: down.cacheDir, fetch: (url, init) => down.site.fetch(url, init), sleep: async () => {} });
  offline.beginRun("s1");
  await assert.rejects(offline.trades("s1", { sigungu: "고양시 일산서구" }), /연결하지 못했습니다/);
  const empty = setup();
  empty.site.csvRows = () => [];
  const nothing = await empty.estate.trades("s1", { sigungu: "고양시 일산서구", months: 2 });
  assert.deepEqual([empty.downloads(), nothing.counts.matched, nothing.period.months.length, nothing.downloads.thisAnswer], [0, 0, 2, 0]);
  assert.match(nothing.notes[0], /조건에 맞는 거래가 없습니다/);
  // 입력 확인.
  await assert.rejects(empty.estate.trades("s1", { sigungu: "고양시 일산서구", dealType: "rent" as "sale" }), /매매\(sale\)만/);
  await assert.rejects(empty.estate.trades("s1", { sigungu: "  " }), /시군구 이름을 주세요/);
  await assert.rejects(empty.estate.trades("s1", { sigungu: "고양시 일산서구", areaMin: -1 }), /전용면적 범위/);
});
