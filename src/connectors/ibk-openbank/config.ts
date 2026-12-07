import type {
  IbkPersonalOpenbankCollectParams,
  IbkPersonalOpenbankSecrets
} from "./types.ts";

export interface IbkPersonalOpenbankConfig {
  startDate: string;
  endDate: string;
  headless: boolean;
  slowMoMs: number;
  chromePath: string | undefined;
  dryRun: boolean;
  certificate: {
    signCertDer: string;
    signPriKey: string;
    password: string;
  } | null;
}

const DEFAULT_MAC_CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// IBK 화면은 최근 6개월만 조회할 수 있다. 한 번의 조회는 QUERY_WINDOW_DAYS 일씩 나눠
// 한 로그인 안에서 차례로 보낸다(조회 결과 한 쪽의 행 수 한도를 넘지 않게).
const MAX_RANGE_DAYS = 184;
export const QUERY_WINDOW_DAYS = 31;

export function loadIbkPersonalOpenbankConfig(
  params: IbkPersonalOpenbankCollectParams,
  secrets: IbkPersonalOpenbankSecrets
): IbkPersonalOpenbankConfig {
  const dryRun =
    booleanParam(params.dryRun, false) ||
    !booleanParam(params.confirmLockoutRisk, false);
  const { startDate, endDate } = resolveIbkPersonalOpenbankDateRange(params);
  const certificate = dryRun
    ? null
    : {
        signCertDer: requiredBase64(
          secrets.OPEN_TOSS_IBK_SIGN_CERT_DER,
          "OPEN_TOSS_IBK_SIGN_CERT_DER"
        ),
        signPriKey: requiredBase64(
          secrets.OPEN_TOSS_IBK_SIGN_PRI_KEY,
          "OPEN_TOSS_IBK_SIGN_PRI_KEY"
        ),
        password: requiredText(
          secrets.OPEN_TOSS_IBK_CERT_PASSWORD,
          "OPEN_TOSS_IBK_CERT_PASSWORD"
        )
      };

  return {
    startDate,
    endDate,
    headless: booleanParam(params.headless, true),
    slowMoMs: nonNegativeInteger(params.slowMoMs, 0),
    chromePath: stringParam(params.chromePath) ?? defaultChromePath(),
    dryRun,
    certificate
  };
}

export function resolveIbkPersonalOpenbankDateRange(
  params: Pick<IbkPersonalOpenbankCollectParams, "from" | "to">
): { startDate: string; endDate: string } {
  const today = kstYmd(new Date());
  const endDate = normalizeYmd(params.to) ?? today;
  const startDate = normalizeYmd(params.from) ?? addDays(endDate, -2);
  if (startDate > endDate) {
    throw new Error("IBK collection start date must not be after the end date.");
  }
  const days = Math.round(
    (ymdToUtc(endDate).valueOf() - ymdToUtc(startDate).valueOf()) / 86_400_000
  ) + 1;
  if (days > MAX_RANGE_DAYS) {
    throw new Error(`IBK collection range must be ${MAX_RANGE_DAYS} days or less.`);
  }
  return { startDate, endDate };
}

function defaultChromePath(): string | undefined {
  if (process.platform === "darwin") return DEFAULT_MAC_CHROME_PATH;
  return process.env.OPEN_TOSS_IBK_CHROME_PATH || "/usr/bin/chromium";
}

function kstYmd(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date).replaceAll("-", "");
}

/** YYYYMMDD 범위를 앞에서부터 windowDays 일씩 나눈다(양 끝 포함). */
export function splitDateRange(
  startDate: string,
  endDate: string,
  windowDays = QUERY_WINDOW_DAYS
): Array<{ start: string; end: string }> {
  const windows: Array<{ start: string; end: string }> = [];
  let start = startDate;
  while (start <= endDate) {
    const candidate = addDays(start, windowDays - 1);
    const end = candidate < endDate ? candidate : endDate;
    windows.push({ start, end });
    start = addDays(end, 1);
  }
  return windows;
}

/** YYYYMMDD 범위를 앞뒤 절반으로 나눈다(앞쪽이 하루 더 길 수 있다). 하루짜리는 나눌 수 없다. */
export function halveDateRange(
  startDate: string,
  endDate: string
): [{ start: string; end: string }, { start: string; end: string }] {
  const days = Math.round((ymdToUtc(endDate).valueOf() - ymdToUtc(startDate).valueOf()) / 86_400_000) + 1;
  if (days < 2) throw new Error("A single-day IBK range cannot be split.");
  const leftEnd = addDays(startDate, Math.ceil(days / 2) - 1);
  return [
    { start: startDate, end: leftEnd },
    { start: addDays(leftEnd, 1), end: endDate }
  ];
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
  if (!/^\d{8}$/.test(clean)) throw new Error("IBK collection dates must use YYYYMMDD.");
  const parsed = ymdToUtc(clean);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10).replaceAll("-", "") !== clean) {
    throw new Error("IBK collection date is invalid.");
  }
  return clean;
}

function requiredText(value: string | undefined, name: string): string {
  const clean = stringParam(value);
  if (!clean) throw new Error(`${name} is required for IBK certificate login.`);
  return clean;
}

function requiredBase64(value: string | undefined, name: string): string {
  const clean = requiredText(value, name).replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    throw new Error(`${name} must be valid base64.`);
  }
  return clean;
}

function booleanParam(value: boolean | string | undefined, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  const clean = stringParam(value)?.toLowerCase();
  if (!clean) return fallback;
  if (["1", "true", "yes", "y"].includes(clean)) return true;
  if (["0", "false", "no", "n"].includes(clean)) return false;
  throw new Error(`Invalid boolean value: ${clean}`);
}

function nonNegativeInteger(value: number | string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error("slowMoMs must be a non-negative integer.");
  return parsed;
}

function stringParam(value: string | undefined): string | undefined {
  const clean = value?.trim();
  return clean || undefined;
}
