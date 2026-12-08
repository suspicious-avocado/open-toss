import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Response,
} from "playwright-core";

import { HYUNDAI_NONCE_PATH, submitHyundaiCertificateLogin } from "./cert-login.ts";
import type { HyundaiCardConfig } from "./config.ts";

const LOGIN_URL = "https://www.hyundaicard.com/cpm/mb/CPMMB0101_01.hc";
const LOGIN_ORIGIN = new URL(LOGIN_URL).origin;
const LOGIN_PATH = new URL(LOGIN_URL).pathname;
const AUTHENTICATED_PATH = "/cpm/mb/CPMMB0101_02.hc";
const USAGE_URL = "https://www.hyundaicard.com/cpa/cb/CPACB0101_01.hc";
const USAGE_PATH = new URL(USAGE_URL).pathname;
const APPROVAL_ENDPOINT = "/cpa/cb/apiCPACB0101_21.hc";
const RESULT_LIMIT = 630;
const WINDOWS_CHROME_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";

export interface HyundaiApprovalSourceRow {
  acplCrncAmt: string;
  acplCrncCd: string;
  avAmt: string;
  avAmtPrcp: string;
  avAmtSrfe: string;
  avAmtTax: string;
  avClsf: string;
  avDt: string;
  avDttm: string;
  avHmsc: string;
  avNo: string;
  avTrxTpCd: string;
  avUseClsfCd: string;
  cancDttm: string;
  cardCd: string;
  cardClsf: string;
  cardNm: string;
  cardNoLast4: string;
  cdapStatCd: string;
  dmfrClsf: string;
  dmfrMcno: string;
  enptTpCd: string;
  isMth: string;
  mccbCd: string;
  mrchClsf: string;
  mrchNm: string;
  useClsf: string;
  useMrchNm: string;
}

export interface HyundaiApprovalFetchResult {
  rows: HyundaiApprovalSourceRow[];
  totalCount: number | null;
}

export interface HyundaiPreSubmitInspection {
  loginForm: boolean;
  /** 공동인증서 탭·버튼과 Delfino 실행기가 있는지 */
  certificateLogin: boolean;
  /** 서명 nonce 를 받을 수 있는지. 로그인은 제출하지 않는다. */
  certificateNonce: boolean;
}

export interface HyundaiApprovalPageInspection {
  pathname: string;
  loginForm: boolean;
  approvalForm: boolean;
  startDateField: boolean;
  endDateField: boolean;
  queryRuntime: boolean;
}

export interface HyundaiPostLoginInspection {
  origin: string;
  pathname: string;
  bounceCode: string | null;
}

/** 로그인 처리가 로그인 화면으로 되돌릴 때 남기는 사유 코드만 고정 문구로 바꾼다. */
export function hyundaiLoginBounceError(bounceCode: string): string | null {
  const code = bounceCode.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  if (!code) return null;
  return `현대카드가 이 인증서 로그인을 받아들이지 않았습니다 (code=${code}).`;
}

/** 630건 응답 한도에 걸린 결과를 성공으로 보지 않는다. */
export function assertHyundaiApprovalComplete(result: HyundaiApprovalFetchResult): void {
  if (
    result.rows.length >= RESULT_LIMIT ||
    (result.totalCount !== null && result.totalCount > result.rows.length)
  ) {
    throw new Error("현대카드 승인 내역이 한도에 걸려 잘렸을 수 있습니다. 기간을 줄여 주세요.");
  }
}

/** 주소는 유지된 채 로그인 화면이 다시 뜨는 세션 만료도 실패로 본다. */
export function assertHyundaiApprovalPageReady(inspection: HyundaiApprovalPageInspection): void {
  if (inspection.pathname !== USAGE_PATH || inspection.loginForm) {
    throw new Error("현대카드 로그인 세션으로 승인 내역을 조회하지 못했습니다.");
  }
  if (!inspection.approvalForm || !inspection.startDateField || !inspection.endDateField || !inspection.queryRuntime) {
    throw new Error("현대카드 승인 조회 화면이 준비되지 않았습니다.");
  }
}

export function assertHyundaiPostLoginReady(inspection: HyundaiPostLoginInspection): void {
  if (inspection.origin !== LOGIN_ORIGIN || inspection.pathname === LOGIN_PATH) {
    const bounceError = inspection.bounceCode ? hyundaiLoginBounceError(inspection.bounceCode) : null;
    const code = (inspection.bounceCode ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
    throw new Error(bounceError ?? `현대카드 로그인이 세션을 만들지 못했습니다${code ? ` (code=${code})` : ""}.`);
  }
}

/**
 * 로그인 처리 응답에서 진단용 코드만 뽑는다. 본문과 자유 문구는 남기지 않는다.
 * lgonStat 은 로그인 상태, rtnValue 는 되돌림 사유, paths 는 사이트가 가리키는 경로다.
 */
export function extractHyundaiLoginSignals(body: string): {
  lgonStat: string | null;
  rtnValue: string | null;
  paths: string[];
} {
  const clean = (value: string | undefined): string | null => {
    const text = (value ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
    return text || null;
  };
  const paths = Array.from(
    new Set(Array.from(body.matchAll(/\/c[a-z]{2}\/[a-z]{2}\/[A-Za-z]{2,8}\d{4}_\d{2}(?:_\d{2})?\.hc/g), (match) => match[0]))
  ).slice(0, 12);
  return {
    lgonStat: clean(/lgon_stat\s*:\s*["']([^"']*)["']/.exec(body)?.[1]),
    rtnValue: clean(/name="rtnValue" value="([^"]*)"/.exec(body)?.[1]),
    paths,
  };
}

export class HyundaiCardClient {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private loginInFlight = false;
  private loginSubmitted = false;
  private querySubmitted = false;
  private readonly config: HyundaiCardConfig;

  constructor(config: HyundaiCardConfig) {
    this.config = config;
  }

  async open(): Promise<void> {
    if (this.page) throw new Error("현대카드 수집이 이미 열려 있습니다.");
    const launchOptions: Parameters<typeof chromium.launch>[0] = {
      headless: this.config.headless,
      slowMo: this.config.slowMoMs,
      args: ["--disable-blink-features=AutomationControlled", "--disable-dev-shm-usage", "--lang=ko-KR", "--no-sandbox"],
    };
    if (this.config.chromePath) launchOptions.executablePath = this.config.chromePath;
    this.browser = await chromium.launch(launchOptions);
    this.context = await this.browser.newContext({
      locale: "ko-KR",
      timezoneId: "Asia/Seoul",
      viewport: { width: 1440, height: 1000 },
      userAgent: WINDOWS_CHROME_USER_AGENT,
      extraHTTPHeaders: { "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7" },
    });
    // 로그인 페이지의 보안 모듈이 네이티브 프로그램을 기다리며 멈추지 않게 한다.
    await this.context.addInitScript(hyundaiBrowserInitScript());
    this.page = await this.context.newPage();
    this.page.on("dialog", async (dialog) => {
      await dialog.dismiss().catch(() => {});
    });
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => {});
    await this.browser?.close().catch(() => {});
    this.page = null;
    this.context = null;
    this.browser = null;
  }

  async inspectPreSubmit(): Promise<HyundaiPreSubmitInspection> {
    const page = this.requirePage();
    await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
    const structure = await page.evaluate(`(() => ({
      loginForm: Boolean(document.querySelector("#form1")),
      certificateLogin: Boolean(
        window.Delfino && typeof window.Delfino.login === "function" &&
        typeof window.changeMethod === "function" &&
        document.querySelector("#loginMethod4") &&
        document.querySelector("#jointCerti") &&
        document.querySelector("#loginCertChkBtn")
      ),
    }))()`) as { loginForm: boolean; certificateLogin: boolean };
    const certificateNonce = await page.evaluate(async (noncePath) => {
      const response = await fetch(noncePath, { cache: "no-store", credentials: "same-origin" });
      const value = (await response.text()).trim();
      return response.ok && /^[A-Za-z0-9+/]{8,160}={0,2}$/.test(value);
    }, HYUNDAI_NONCE_PATH).catch(() => false);
    return { ...structure, certificateNonce };
  }

  /** 공동인증서 로그인을 한 번만 제출한다. 거부되면 다시 제출하지 않는다. */
  async login(): Promise<void> {
    if (this.loginInFlight || this.loginSubmitted) {
      throw new Error("현대카드 로그인은 이 실행에서 이미 제출했습니다.");
    }
    this.loginInFlight = true;
    try {
      await this.loginWithCertificate(this.requirePage());
    } finally {
      this.loginInFlight = false;
    }
  }

  async fetchApprovalHistory(): Promise<HyundaiApprovalFetchResult> {
    if (this.querySubmitted) throw new Error("현대카드 승인 조회는 이 실행에서 이미 제출했습니다.");
    const page = this.requirePage();
    await page.goto(USAGE_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
    const approvalPage = await page.evaluate(`(() => {
      const form = document.querySelector("#form1");
      const runtime = window.$;
      return {
        loginForm: Boolean(document.querySelector("#webMbrId, #webPwd, #loginMethod3")),
        approvalForm: Boolean(form),
        startDateField: Boolean(form && form.querySelector('[name="srtDt"], #iqrySrtDt')),
        endDateField: Boolean(form && form.querySelector('[name="endDt"], #iqryEndDt')),
        queryRuntime: Boolean(runtime && typeof runtime.hcAjax === "function"),
      };
    })()`) as Omit<HyundaiApprovalPageInspection, "pathname">;
    assertHyundaiApprovalPageReady({ pathname: new URL(page.url()).pathname, ...approvalPage });
    this.querySubmitted = true;
    const result = await page.evaluate(
      buildHyundaiApprovalQueryScript(this.config.startDate, this.config.endDate)
    ) as HyundaiApprovalFetchResult;
    assertHyundaiApprovalComplete(result);
    return result;
  }

  /**
   * 인증서 비밀번호는 이 프로세스에서 개인키를 여는 데만 쓴다.
   * 제출은 한 번이고, 오류 문구에는 경로와 코드만 남긴다.
   */
  private async loginWithCertificate(page: Page): Promise<void> {
    const certificate = this.config.certificate;
    if (!certificate) throw new Error("현대카드 로그인에 공동인증서 값이 필요합니다.");
    await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});

    const trace: string[] = [];
    let signals: ReturnType<typeof extractHyundaiLoginSignals> | null = null;
    let tracing = false;
    const onResponse = (response: Response): void => {
      if (!tracing) return;
      void (async () => {
        try {
          const url = new URL(response.url());
          if (url.origin !== LOGIN_ORIGIN) return;
          const type = response.request().resourceType();
          const isApi = /\/api[A-Z]{5}\d{4}/.test(url.pathname);
          if (type !== "document" && !isApi) return;
          trace.push(`${response.request().method()} ${url.pathname}:${response.status()}`);
          if (trace.length > 16) trace.shift();
          if (url.pathname === AUTHENTICATED_PATH && response.request().method() === "POST") {
            signals = extractHyundaiLoginSignals(await response.text());
          }
        } catch {
          // 진단 실패는 로그인 흐름을 막지 않는다.
        }
      })();
    };
    page.on("response", onResponse);
    const describe = (): string => {
      const signal = signals as ReturnType<typeof extractHyundaiLoginSignals> | null;
      return [
        `page=${new URL(page.url()).pathname}`,
        `lgon=${signal?.lgonStat ?? "none"}`,
        `rtn=${signal?.rtnValue ?? "none"}`,
        `trace=${trace.join(" | ") || "none"}`,
      ].join("; ");
    };
    try {
      const reachedLoginProcess = page.waitForURL(
        (url) => url.pathname === AUTHENTICATED_PATH,
        { timeout: 60_000 }
      ).then(() => true, () => false);
      tracing = true;
      this.loginSubmitted = true;
      const submission = await submitHyundaiCertificateLogin({ page, certificate });
      if (!(await reachedLoginProcess)) {
        throw new Error(`현대카드 인증서 로그인이 처리 화면에 닿지 못했습니다 (path=${submission.path}; ${describe()}).`);
      }
      await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
      // 로그인 처리 페이지가 다음 화면으로 스스로 이동할 때까지 기다린다.
      await page.waitForURL((url) => url.pathname !== AUTHENTICATED_PATH, { timeout: 20_000 }).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
      const postLoginUrl = new URL(page.url());
      const finalLoginState = await page.evaluate(`(() => {
        const text = Array.from(document.scripts).map((node) => node.textContent || "").join("\\n");
        const match = /lgon_stat\\s*:\\s*["']([^"']*)["']/.exec(text);
        return match ? match[1].replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) : null;
      })()`).catch(() => null) as string | null;
      const summary = `${describe()}; finalLgon=${finalLoginState ?? "none"}`;
      try {
        assertHyundaiPostLoginReady({
          origin: postLoginUrl.origin,
          pathname: postLoginUrl.pathname,
          bounceCode: (signals as ReturnType<typeof extractHyundaiLoginSignals> | null)?.rtnValue ?? null,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${message.replace(/\.$/, "")} (certificate; ${summary}).`);
      }
      if (finalLoginState === "logout") {
        throw new Error(`현대카드 인증서 로그인이 세션을 만들지 못했습니다 (certificate; ${summary}).`);
      }
    } finally {
      tracing = false;
      page.off("response", onResponse);
    }
  }

  private requirePage(): Page {
    if (!this.page) throw new Error("현대카드 브라우저가 열려 있지 않습니다.");
    return this.page;
  }
}

/** 보안 모듈이 네이티브 프로그램을 기다리지 않도록 호출 플래그만 끈다. */
export function hyundaiBrowserInitScript(): string {
  return `
    Object.defineProperty(Navigator.prototype, "platform", {
      configurable: true,
      get: () => "Win32",
    });
    if (navigator.userAgentData) {
      Object.defineProperty(navigator.userAgentData, "platform", {
        configurable: true,
        get: () => "Windows",
      });
    }
    document.addEventListener("DOMContentLoaded", () => {
      const original = window.npPfsStartup;
      if (typeof original !== "function") return;
      window.npPfsStartup = (...args) => {
        const [form, , , , keypad, e2eattr, e2eval] = args;
        return original(form, false, false, false, keypad, e2eattr, e2eval);
      };
    }, { capture: true, once: true });
  `;
}

export function buildHyundaiApprovalQueryScript(startDate: string, endDate: string, timeoutMs = 30_000): string {
  const requestTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 30_000;
  return `new Promise((resolve, reject) => {
    const runtime = window.$;
    const form = document.querySelector("#form1");
    if (!runtime || typeof runtime.hcAjax !== "function" || !(form instanceof HTMLFormElement)) {
      reject(new Error("현대카드 승인 조회 화면을 찾지 못했습니다."));
      return;
    }
    const setValue = (name, value) => {
      const input = form.querySelector('[name="' + name + '"]');
      if (input) input.value = value;
    };
    const setById = (id, value) => {
      const input = document.getElementById(id);
      if (input) input.value = value;
    };
    setValue("crno", "");
    setValue("dmfrClsf", "");
    setValue("sortType", "1");
    setValue("listClsf", "0");
    setValue("dtClsf", "9");
    setValue("srtDt", ${JSON.stringify(startDate)});
    setValue("endDt", ${JSON.stringify(endDate)});
    setValue("zoneClsf", "9");
    setValue("useClsf", "9");
    setValue("usplClsf", "9");
    setById("iqrySrtDt", ${JSON.stringify(startDate)});
    setById("iqryEndDt", ${JSON.stringify(endDate)});

    let settled = false;
    const finishResolve = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      resolve(value);
    };
    const finishReject = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      reject(error);
    };
    const timeoutId = setTimeout(
      () => finishReject(new Error("현대카드 승인 조회 시간이 초과되었습니다.")),
      ${requestTimeoutMs},
    );

    try {
      runtime.hcAjax({
        showLoading: true,
        category: "data",
        type: "post",
        url: ${JSON.stringify(APPROVAL_ENDPOINT)},
        data: runtime(form).serialize(),
        success: (data) => {
          try {
            const body = data && typeof data === "object" && data.bdy && typeof data.bdy === "object"
              ? data.bdy
              : data;
            const text = (value) => value === null || value === undefined || typeof value === "object"
              ? ""
              : String(value).replace(/\\s+/g, " ").trim();
            if (!body || typeof body !== "object" || Array.isArray(body)) {
              throw new Error("invalid body");
            }
            const summaryValue = body.rcntSummaryInfo;
            const summary = Array.isArray(summaryValue) ? summaryValue[0] : summaryValue;
            if (!summary || typeof summary !== "object" || Array.isArray(summary)) {
              throw new Error("invalid summary");
            }
            const countText = text(summary.totUseCnt).replace(/,/g, "");
            if (!/^\\d+$/.test(countText)) {
              throw new Error("invalid total count");
            }
            const totalCount = Number(countText);
            if (!Number.isSafeInteger(totalCount)) {
              throw new Error("invalid total count");
            }
            const groupsValue = body.rcntAvItm;
            const groups = Array.isArray(groupsValue)
              ? groupsValue
              : groupsValue == null && totalCount === 0
                ? []
                : null;
            if (!groups) {
              throw new Error("invalid approval items");
            }
            const rows = [];
            for (const group of groups) {
              const items = group && Array.isArray(group.avUseItm)
                ? group.avUseItm
                : group && group.avUseItm && typeof group.avUseItm === "object"
                  ? [group.avUseItm]
                  : [];
              for (const row of items) {
                if (!row || typeof row !== "object") continue;
                const cardDigits = text(row.cdno || row.crno).replace(/\\D/g, "");
                rows.push({
                  acplCrncAmt: text(row.acplCrncAmt),
                  acplCrncCd: text(row.acplCrncCd),
                  avAmt: text(row.avAmt),
                  avAmtPrcp: text(row.avAmtPrcp),
                  avAmtSrfe: text(row.avAmtSrfe),
                  avAmtTax: text(row.avAmtTax),
                  avClsf: text(row.avClsf),
                  avDt: text(row.avDt),
                  avDttm: text(row.avDttm),
                  avHmsc: text(row.avHmsc),
                  avNo: text(row.avNo),
                  avTrxTpCd: text(row.avTrxTpCd),
                  avUseClsfCd: text(row.avUseClsfCd),
                  cancDttm: text(row.cancDttm),
                  cardCd: text(row.cardCd),
                  cardClsf: text(row.cardClsf),
                  cardNm: text(row.cardNm),
                  cardNoLast4: cardDigits.length >= 4 ? cardDigits.slice(-4) : "",
                  cdapStatCd: text(row.cdapStatCd),
                  dmfrClsf: text(row.dmfrClsf),
                  dmfrMcno: text(row.dmfrMcno),
                  enptTpCd: text(row.enptTpCd),
                  isMth: text(row.isMth),
                  mccbCd: text(row.mccbCd),
                  mrchClsf: text(row.mrchClsf),
                  mrchNm: text(row.mrchNm),
                  useClsf: text(row.useClsf),
                  useMrchNm: text(row.useMrchNm),
                });
              }
            }
            finishResolve({ rows, totalCount });
          } catch {
            finishReject(new Error("현대카드 승인 응답을 해석하지 못했습니다."));
          }
        },
        error: () => finishReject(new Error("현대카드 승인 조회에 실패했습니다.")),
      });
    } catch {
      finishReject(new Error("현대카드 승인 조회에 실패했습니다."));
    }
  })`;
}
