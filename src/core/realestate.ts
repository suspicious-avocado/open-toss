// 국토교통부 실거래가 공개시스템에서 내려받은 아파트 매매 자료(CSV)를 읽고 요약한다. 순수 함수이며 같은 입력에는 늘 같은 결과를 낸다.
//  - 해제된 계약(해제사유발생일이 있는 줄)은 빼고 몇 건인지 센다.
//  - 단지마다 전용면적이 1㎡ 안쪽으로 붙어 있는 거래를 한 묶음(면적대)으로 보고 건수, 중위·최저·최고 가격, 가장 최근 거래를 낸다.
//  - 머리글 줄이 예상과 다르면 짐작해서 읽지 않고 오류를 낸다. 이 자료는 문서로 약속된 API가 아니라 사이트의 내려받기 파일이라 언제든 바뀔 수 있다.
import { parseTabular } from "../collect/tabular.ts";

export type Trade = {
  sido: string;
  /** "고양시 일산서구"처럼 시·군·구. 세종처럼 시도 바로 아래가 동이면 빈 글자다. */
  sigungu: string;
  /** 법정동. 읍·면 지역은 "양평읍 양근리"처럼 리까지 붙는다. */
  dong: string;
  /** 번지. */
  lot: string;
  complex: string;
  /** 전용면적 (㎡). */
  areaM2: number;
  /** 계약일 (YYYY-MM-DD). 신고일이 아니다. */
  contractDate: string;
  /** 거래금액 (원). */
  price: number;
  floor: number | null;
  builtYear: number | null;
  /** 거래유형: 중개거래, 직거래. 자료에 없으면 null. */
  dealMethod: string | null;
  road: string | null;
};
export type ParsedTrades = {
  trades: Trade[];
  /** 자료에 있던 거래 줄 수 (해제·못 읽은 줄 포함). */
  rows: number;
  /** 계약이 해제되어 뺀 줄 수. */
  cancelled: number;
  /** 금액·면적·날짜를 읽지 못해 뺀 줄 수. */
  unreadable: number;
};

const CHANGED = "국토교통부 실거래가 공개시스템의 자료 형식이 예상과 다릅니다";
const GIVE_UP = "사이트가 바뀌었을 수 있어 짐작해서 읽지 않았습니다. 실거래가 공개시스템(rt.molit.go.kr)에서 직접 확인해 주세요.";
/** 꼭 있어야 하는 열. 열 순서가 아니라 이름으로 찾는다. */
const REQUIRED = { address: "시군구", complex: "단지명", area: "전용면적(㎡)", month: "계약년월", day: "계약일", price: "거래금액(만원)", floor: "층", built: "건축년도", cancelled: "해제사유발생일" } as const;
const OPTIONAL = { lot: "번지", method: "거래유형", road: "도로명" } as const;

const dash = (cell: string | undefined) => (cell === undefined || cell === "" || cell === "-" ? null : cell);

/** "경기도 고양시 일산서구 대화동"을 시도, 시군구, 법정동으로 나눈다. */
export function splitAddress(address: string): { sido: string; sigungu: string; dong: string } {
  const parts = address.trim().split(/\s+/);
  const sido = parts.shift() ?? "";
  const sigungu: string[] = [];
  // 시·군·구로 끝나는 말이 앞에서 최대 둘("고양시" "일산서구"). 둘째는 구일 때만 시군구로 본다.
  if (parts.length > 1 && /[시군구]$/.test(parts[0])) sigungu.push(parts.shift()!);
  if (sigungu.length === 1 && sigungu[0].endsWith("시") && parts.length > 1 && parts[0].endsWith("구")) sigungu.push(parts.shift()!);
  return { sido, sigungu: sigungu.join(" "), dong: parts.join(" ") };
}

/** 최근 계약이 먼저. 같은 날이면 단지 이름, 면적, 금액, 층 순으로 늘 같은 순서를 만든다. */
function byRecent(a: Trade, b: Trade): number {
  return (a.contractDate < b.contractDate ? 1 : a.contractDate > b.contractDate ? -1 : 0)
    || (a.complex < b.complex ? -1 : a.complex > b.complex ? 1 : 0)
    || a.areaM2 - b.areaM2 || b.price - a.price || (b.floor ?? -999) - (a.floor ?? -999);
}

/** 내려받은 CSV(EUC-KR)를 거래 목록으로 바꾼다. 안내문 줄을 지나 머리글 줄을 찾고, 그 아래 줄만 읽는다. */
export function parseTradesCsv(data: Buffer): ParsedTrades {
  const table = parseTabular(data);
  if (table.format !== "csv") throw new Error(`${CHANGED} (CSV가 아닙니다). ${GIVE_UP}`);
  if (table.truncated) throw new Error("실거래가 자료가 너무 길어 끝까지 읽지 못했습니다. 기간이나 지역을 좁혀 주세요.");
  const at = table.rows.findIndex((row) => row[0] === "NO" && row.length > 5);
  if (at < 0) throw new Error(`${CHANGED} (머리글 줄이 없습니다). ${GIVE_UP}`);
  const header = table.rows[at];
  const absent = Object.values(REQUIRED).filter((name) => !header.includes(name));
  if (absent.length) throw new Error(`${CHANGED} (없는 열: ${absent.join(", ")}). ${GIVE_UP}`);
  const col = (name: string) => header.indexOf(name);
  const c = { ...Object.fromEntries(Object.entries(REQUIRED).map(([k, name]) => [k, col(name)])), ...Object.fromEntries(Object.entries(OPTIONAL).map(([k, name]) => [k, col(name)])) } as Record<keyof typeof REQUIRED | keyof typeof OPTIONAL, number>;

  const trades: Trade[] = [];
  let rows = 0, cancelled = 0, unreadable = 0;
  for (const row of table.rows.slice(at + 1)) {
    if (!row.length) continue;
    rows++;
    if (dash(row[c.cancelled]) !== null) { cancelled++; continue; }
    const month = row[c.month] ?? "", day = (row[c.day] ?? "").padStart(2, "0");
    const priceText = row[c.price] ?? "", area = Number(row[c.area]);
    const contractDate = `${month.slice(0, 4)}-${month.slice(4, 6)}-${day}`;
    const address = splitAddress(row[c.address] ?? "");
    const complex = (row[c.complex] ?? "").trim();
    const dated = /^\d{6}$/.test(month) && /^\d{2}$/.test(day) && new Date(`${contractDate}T00:00:00Z`).toISOString().slice(0, 10) === contractDate;
    if (!dated || !/^\d[\d,]*$/.test(priceText) || !(Number.isFinite(area) && area > 0) || !complex || !address.sido || !address.dong) { unreadable++; continue; }
    const floor = dash(row[c.floor]), built = dash(row[c.built]);
    trades.push({
      ...address, lot: dash(row[c.lot]) ?? "", complex, areaM2: area, contractDate,
      price: Number(priceText.replaceAll(",", "")) * 10_000,
      floor: floor !== null && /^-?\d+$/.test(floor) ? Number(floor) : null,
      builtYear: built !== null && /^(19|20)\d{2}$/.test(built) ? Number(built) : null,
      dealMethod: dash(row[c.method]), road: dash(row[c.road]),
    });
  }
  return { trades: trades.sort(byRecent), rows, cancelled, unreadable };
}

// ── 요약 ──────────────────────────────────────────────────────────────────
/** 한 면적대로 묶는 폭: 가장 작은 면적에서 1㎡ 안쪽까지. 같은 단지의 84.93㎡와 84.99㎡ 같은 타입 차이를 하나로 본다. */
export const BAND_WIDTH_M2 = 1;
const M2_PER_PYEONG = 3.305785;
const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

/** 가운데 값. 짝수 개면 가운데 두 값의 평균. */
export function median(values: number[]): number {
  if (!values.length) throw new Error("값이 없습니다.");
  const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export type BandSummary = {
  /** "84㎡"처럼 부르는 이름 (전용면적의 소수점 아래를 버린 값). */
  label: string;
  /** 이 면적대 거래들의 전용면적 가운데 값과 범위 (㎡). */
  areaM2: number; areaMin: number; areaMax: number;
  /** 전용면적을 평으로 바꾼 값. 흔히 말하는 "34평" 같은 공급면적 평형이 아니다. */
  exclusivePyeong: number;
  count: number;
  /** 그 가운데 직거래 건수. 가족 간 거래 등으로 시세와 다를 수 있다. */
  directDeals: number;
  medianPrice: number; minPrice: number; maxPrice: number;
  /** 거래마다 금액÷전용면적을 구한 값의 가운데 값 (원/㎡). */
  medianPricePerM2: number;
  latest: { date: string; price: number; floor: number | null };
};
export type ComplexSummary = { complex: string; dong: string; builtYear: number | null; count: number; latestDate: string; bands: BandSummary[] };
export type AreaSummary = {
  count: number; from: string; to: string;
  medianPrice: number; minPrice: number; maxPrice: number; medianPricePerM2: number; directDeals: number;
  /** 지역 전체를 전용면적의 정수 부분으로 묶은 것 (59㎡, 84㎡ …). 거래가 많은 면적대 먼저. */
  bands: BandSummary[];
};

function bandOf(group: Trade[]): BandSummary {
  const areas = group.map((t) => t.areaM2), prices = group.map((t) => t.price);
  const areaM2 = round(median(areas), 2);
  const latest = [...group].sort(byRecent)[0];
  return {
    label: `${Math.floor(areaM2)}㎡`, areaM2, areaMin: Math.min(...areas), areaMax: Math.max(...areas), exclusivePyeong: round(areaM2 / M2_PER_PYEONG, 1),
    count: group.length, directDeals: group.filter((t) => t.dealMethod === "직거래").length,
    medianPrice: Math.round(median(prices)), minPrice: Math.min(...prices), maxPrice: Math.max(...prices),
    medianPricePerM2: Math.round(median(group.map((t) => t.price / t.areaM2))),
    latest: { date: latest.contractDate, price: latest.price, floor: latest.floor },
  };
}

const byCount = (a: BandSummary, b: BandSummary) => b.count - a.count || a.areaM2 - b.areaM2;

/**
 * 한 단지 안에서 전용면적이 붙어 있는 거래끼리 묶는다. 작은 면적부터 보며, 묶음의 가장 작은 면적에서 1㎡를 넘으면 새 묶음을 연다.
 * 두 묶음의 이름이 같아지면(83.6㎡와 84.9㎡) 소수 첫째 자리까지 적어 구분한다. 거래가 많은 면적대가 먼저다.
 */
export function areaBands(trades: Trade[]): BandSummary[] {
  const sorted = [...trades].sort((a, b) => a.areaM2 - b.areaM2 || byRecent(a, b));
  const groups: Trade[][] = [];
  for (const trade of sorted) {
    const open = groups.at(-1);
    if (open && trade.areaM2 - open[0].areaM2 <= BAND_WIDTH_M2 + 1e-9) open.push(trade);
    else groups.push([trade]);
  }
  const bands = groups.map(bandOf);
  const repeated = new Set(bands.map((b) => b.label).filter((label, i, labels) => labels.indexOf(label) !== i));
  return bands.map((b) => (repeated.has(b.label) ? { ...b, label: `${b.areaM2.toFixed(1)}㎡` } : b)).sort(byCount);
}

/** 지역 전체는 단지마다 면적이 조금씩 달라 위의 방법으로는 경계가 흔들린다. 전용면적의 정수 부분이 같은 거래끼리 묶는다 (84.29㎡와 84.99㎡ → 84㎡). */
export function sizeBands(trades: Trade[]): BandSummary[] {
  const groups = new Map<number, Trade[]>();
  for (const trade of trades) {
    const size = Math.floor(trade.areaM2);
    const list = groups.get(size);
    if (list) list.push(trade); else groups.set(size, [trade]);
  }
  return [...groups].map(([size, list]) => ({ ...bandOf(list), label: `${size}㎡` })).sort(byCount);
}

/** 단지 × 면적대 요약과 지역 전체 요약. 단지는 거래가 많은 순, 같으면 최근 거래가 있는 순, 그다음 이름 순이다. */
export function summariseTrades(trades: Trade[]): { area: AreaSummary | null; complexes: ComplexSummary[] } {
  if (!trades.length) return { area: null, complexes: [] };
  const byComplex = new Map<string, Trade[]>();
  for (const trade of trades) {
    const key = `${trade.dong}\u0000${trade.complex}`;
    const list = byComplex.get(key);
    if (list) list.push(trade); else byComplex.set(key, [trade]);
  }
  const complexes = [...byComplex.values()].map((list): ComplexSummary => {
    const years = list.map((t) => t.builtYear).filter((y): y is number => y !== null);
    return {
      complex: list[0].complex, dong: list[0].dong, builtYear: years.length ? Math.min(...years) : null, count: list.length,
      latestDate: list.reduce((latest, t) => (t.contractDate > latest ? t.contractDate : latest), ""), bands: areaBands(list),
    };
  }).sort((a, b) => b.count - a.count || (a.latestDate < b.latestDate ? 1 : a.latestDate > b.latestDate ? -1 : 0)
    || (a.complex < b.complex ? -1 : a.complex > b.complex ? 1 : 0) || (a.dong < b.dong ? -1 : a.dong > b.dong ? 1 : 0));
  const prices = trades.map((t) => t.price), dates = trades.map((t) => t.contractDate).sort();
  return {
    area: {
      count: trades.length, from: dates[0], to: dates.at(-1)!,
      medianPrice: Math.round(median(prices)), minPrice: Math.min(...prices), maxPrice: Math.max(...prices),
      medianPricePerM2: Math.round(median(trades.map((t) => t.price / t.areaM2))), directDeals: trades.filter((t) => t.dealMethod === "직거래").length,
      bands: sizeBands(trades),
    },
    complexes,
  };
}

// ── 고르기 ────────────────────────────────────────────────────────────────
const squash = (text: string) => text.replace(/\s+/g, "").toLowerCase();

/**
 * 자료에 나온 법정동 이름들 가운데 사용자가 말한 동을 찾는다.
 * 같은 이름(읍·면이면 그 아래 리 전체)이 먼저고, 없으면 "대화" → "대화동"처럼 앞이 같은 것, 그다음 이름에 들어 있는 것이다.
 * 하나로 좁혀지지 않으면 names는 비우고 candidates에 후보를 준다.
 */
export function matchDong(known: string[], query: string): { names: string[]; candidates: string[] } {
  const wanted = query.trim().replace(/\s+/g, " ");
  const names = [...new Set(known)].sort();
  if (!wanted) return { names: [], candidates: [] };
  const exact = names.filter((n) => n === wanted || n.startsWith(`${wanted} `));
  if (exact.length) return { names: exact, candidates: [] };
  const head = (n: string) => n.split(" ")[0];
  for (const test of [(n: string) => squash(n).startsWith(squash(wanted)), (n: string) => squash(n).includes(squash(wanted))]) {
    const found = names.filter(test);
    const heads = [...new Set(found.map(head))];
    if (heads.length === 1) return { names: found, candidates: [] };
    if (heads.length > 1) return { names: [], candidates: heads };
  }
  return { names: [], candidates: [] };
}

export type TradeFilter = { dongs?: string[]; apartment?: string; areaMin?: number; areaMax?: number };
/** 동, 단지 이름(일부만 적어도 됨), 전용면적 범위로 거른다. */
export function filterTrades(trades: Trade[], filter: TradeFilter): Trade[] {
  const name = filter.apartment ? squash(filter.apartment) : "";
  return trades.filter((t) =>
    (!filter.dongs || filter.dongs.includes(t.dong))
    && (!name || squash(t.complex).includes(name))
    && (filter.areaMin === undefined || t.areaM2 >= filter.areaMin)
    && (filter.areaMax === undefined || t.areaM2 <= filter.areaMax));
}

// ── 지역 이름 맞추기 ─────────────────────────────────────────────────────
export type Sido = { code: string; name: string };
export type Sigungu = { code: string; name: string; sido: string; sidoCode: string };

/** 시도를 부르는 여러 이름: 경기도 → 경기, 충청남도 → 충남, 서울특별시 → 서울. */
export function sidoAliases(name: string): string[] {
  const bare = name.replace(/(특별자치시|특별자치도|통합특별시|특별시|광역시|도)$/, "");
  const out = new Set([name, bare]);
  const split = /^(충청|경상|전라)(남|북)$/.exec(bare);
  if (split) out.add(split[1][0] + split[2]);
  // 두 지역 이름을 붙인 시도는 반쪽씩으로도 부른다.
  else if (bare.length === 4) { out.add(bare.slice(0, 2)); out.add(bare.slice(2)); }
  return [...out].filter((alias) => alias.length >= 2);
}

const tokens = (query: string) => query.trim().split(/[\s,·]+/).filter(Boolean);

/**
 * 맨 앞 낱말이 시도 이름이면 떼어 낸다. 낱말이 하나뿐이면 시도 전체를 물은 것으로 본다(onlySido).
 * 목록에 없는 시도 이름(행정구역이 합쳐지거나 이름이 바뀌기 전의 "전라남도" 등)이 앞에 붙어 있으면 그 낱말은 버리고 모든 시도에서 찾는다.
 */
export function takeSido(query: string, sidos: Sido[]): { sido: Sido | null; rest: string[]; onlySido: boolean } {
  const words = tokens(query);
  const sido = words.length ? sidos.find((s) => sidoAliases(s.name).includes(words[0])) ?? null : null;
  if (sido) return { sido, rest: words.slice(1), onlySido: words.length === 1 };
  const unknownSido = words.length > 1 && /(특별시|광역시|특별자치시|특별자치도|[남북]도)$/.test(words[0]);
  return { sido: null, rest: unknownSido ? words.slice(1) : words, onlySido: false };
}

/** 낱말 하나가 시군구 이름의 한 마디와 얼마나 맞는지: 3 = 그대로, 2 = 시·군·구를 뗀 이름, 1 = 앞부분만, 0 = 안 맞음. */
function partScore(word: string, part: string): number {
  if (word === part) return 3;
  if (part.length > 2 && word === part.slice(0, -1)) return 2;
  return word.length >= 2 && part.startsWith(word) ? 1 : 0;
}
function sigunguScore(words: string[], name: string): number {
  const parts = name.split(" ");
  if (words.length === 1 && squash(words[0]) === squash(name)) return 6;
  if (words.length > parts.length) return 0;
  if (words.length === parts.length) {
    const scores = words.map((w, i) => partScore(w, parts[i]));
    return scores.every((s) => s > 0) ? scores.reduce((a, b) => a + b, 0) : 0;
  }
  // 낱말 하나로 두 마디 이름("고양시 일산서구")을 찾는 경우: 어느 마디든 맞으면 된다.
  return Math.max(...parts.map((p) => partScore(words[0], p)));
}

/**
 * 시도를 뗀 나머지 낱말로 시군구를 찾는다. 앞에서부터 가장 많은 낱말이 시군구 이름과 맞는 데까지를 시군구로 보고,
 * 남은 낱말은 읍면동으로 돌려준다 ("고양시 일산서구 대화동" → 고양시 일산서구 + 대화동).
 * 가장 잘 맞는 것만 남기므로 "일산서구"는 한 곳, "고양시"나 "중구"는 여러 곳이 나온다.
 */
export function matchSigungu(words: string[], list: Sigungu[]): { matches: Sigungu[]; dong: string | null } {
  for (let take = Math.min(2, words.length); take >= 1; take--) {
    const scored = list.map((s) => ({ s, score: sigunguScore(words.slice(0, take), s.name) })).filter((x) => x.score > 0);
    if (!scored.length) continue;
    const best = Math.max(...scored.map((x) => x.score));
    const matches = scored.filter((x) => x.score === best).map((x) => x.s).sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    return { matches, dong: words.slice(take).join(" ") || null };
  }
  return { matches: [], dong: words.join(" ") || null };
}
