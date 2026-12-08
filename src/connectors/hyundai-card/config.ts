import type { HyundaiCardCollectParams, HyundaiCardSecrets } from "./types.ts";

export interface HyundaiCertificate {
  signCertDer: string;
  signPriKey: string;
  password: string;
}

export interface HyundaiCardConfig {
  /** 구조 점검에서는 인증서를 읽지 않는다. */
  certificate: HyundaiCertificate | null;
  startDate: string;
  endDate: string;
  headless: boolean;
  slowMoMs: number;
  chromePath: string | undefined;
  dryRun: boolean;
}

const DEFAULT_MAC_CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const MAX_RANGE_DAYS = 93;

export function loadHyundaiCardConfig(
  params: HyundaiCardCollectParams,
  secrets: HyundaiCardSecrets
): HyundaiCardConfig {
  const dryRun =
    booleanParam(params.dryRun, false) ||
    !booleanParam(params.confirmLockoutRisk, false);
  const { startDate, endDate } = resolveHyundaiCardDateRange(params);
  const certificate = dryRun
    ? null
    : {
        signCertDer: requiredBase64(secrets.OPEN_TOSS_IBK_SIGN_CERT_DER, "OPEN_TOSS_IBK_SIGN_CERT_DER"),
        signPriKey: requiredBase64(secrets.OPEN_TOSS_IBK_SIGN_PRI_KEY, "OPEN_TOSS_IBK_SIGN_PRI_KEY"),
        password: requiredText(secrets.OPEN_TOSS_IBK_CERT_PASSWORD, "OPEN_TOSS_IBK_CERT_PASSWORD"),
      };

  return {
    certificate,
    startDate,
    endDate,
    headless: booleanParam(params.headless, true),
    slowMoMs: nonNegativeInteger(params.slowMoMs, 0),
    chromePath: stringParam(params.chromePath) ?? defaultChromePath(),
    dryRun,
  };
}

/** 기본은 오늘을 포함한 최근 3일이다. 한 번에 93일을 넘기지 않는다. */
export function resolveHyundaiCardDateRange(
  params: Pick<HyundaiCardCollectParams, "from" | "to">,
  now = new Date()
): { startDate: string; endDate: string } {
  const today = kstYmd(now);
  const endDate = normalizeYmd(params.to) ?? today;
  const startDate = normalizeYmd(params.from) ?? addDays(endDate, -2);
  if (startDate > endDate) throw new Error("현대카드 조회 시작일이 종료일보다 늦습니다.");
  const days = Math.round((ymdToUtc(endDate).valueOf() - ymdToUtc(startDate).valueOf()) / 86_400_000) + 1;
  if (days > MAX_RANGE_DAYS) throw new Error("현대카드 조회 기간은 93일을 넘길 수 없습니다.");
  return { startDate, endDate };
}

function defaultChromePath(): string | undefined {
  const fromEnv = stringParam(process.env.OPEN_TOSS_IBK_CHROME_PATH);
  if (fromEnv) return fromEnv;
  if (process.platform === "darwin") return DEFAULT_MAC_CHROME_PATH;
  return "/usr/bin/chromium";
}

function kstYmd(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date).replaceAll("-", "");
}

function addDays(value: string, days: number): string {
  const date = ymdToUtc(value);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10).replaceAll("-", "");
}

function ymdToUtc(value: string): Date {
  return new Date(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T00:00:00Z`);
}

function normalizeYmd(value: string | undefined): string | undefined {
  const clean = stringParam(value)?.replaceAll("-", "");
  if (!clean) return undefined;
  if (!/^\d{8}$/.test(clean)) throw new Error("조회 날짜는 YYYYMMDD여야 합니다.");
  const parsed = ymdToUtc(clean);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10).replaceAll("-", "") !== clean) {
    throw new Error("조회 날짜가 달력에 없습니다.");
  }
  return clean;
}

function requiredText(value: string | undefined, name: string): string {
  const clean = stringParam(value);
  if (!clean) throw new Error(`${name} 값이 필요합니다.`);
  return clean;
}

function requiredBase64(value: string | undefined, name: string): string {
  const clean = requiredText(value, name).replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    throw new Error(`${name} 값은 base64여야 합니다.`);
  }
  return clean;
}

function booleanParam(value: boolean | string | undefined, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  const clean = stringParam(value)?.toLowerCase();
  if (!clean) return fallback;
  if (["1", "true", "yes", "y"].includes(clean)) return true;
  if (["0", "false", "no", "n"].includes(clean)) return false;
  throw new Error("논리값은 true 또는 false여야 합니다.");
}

function nonNegativeInteger(value: number | string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error("slowMoMs는 0 이상의 정수여야 합니다.");
  return parsed;
}

function stringParam(value: string | undefined): string | undefined {
  const clean = value?.trim();
  return clean || undefined;
}
