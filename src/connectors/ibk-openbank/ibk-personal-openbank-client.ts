import { halveDateRange, splitDateRange } from "./config.ts";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page
} from "playwright-core";

import type { IbkPersonalOpenbankConfig } from "./config.ts";
import {
  IBK_LOGIN_URL,
  IBK_NONCE_PATH,
  submitIbkCertificateLogin
} from "./ibk-cert-login.ts";
import {
  accountMask,
  assertMaskedCollection,
  inferAccountType,
  maskSensitiveDigits,
  normalizeTransactionRows,
  parseMoney
} from "./normalize.ts";
import type {
  IbkPersonalOpenbankAccount,
  IbkPersonalOpenbankInspection,
  IbkPersonalOpenbankAccountSource,
  IbkTransactionTableRow
} from "./types.ts";

const ACCOUNT_OVERVIEW_URL =
  "https://mybank.ibk.co.kr/uib/jsp/online/inq/inq10/inq1010/CINQ101000_i.jsp?gourl&isFirst&isLoginInfo";
const ACCOUNT_OVERVIEW_PATH = new URL(ACCOUNT_OVERVIEW_URL).pathname;
const OPENBANK_ACCOUNTS_PATH = "/uib/jsp/online/inq/inq10/inq1010/CINQ101000_i1_opn.jsp";
const IBK_TRANSACTION_PATH = "/uib/jsp/online/inq/inq15/inq1510/CINQ151000_i.jsp";
const OPENBANK_TRANSACTION_PATH = "/uib/jsp/online/inq/inq15/inq1510/CINQ153000_i.jsp";
/** 조회 결과 한 쪽의 행 수(화면의 setCounts). 이 수를 채우면 잘렸을 수 있다. */
const QUERY_PAGE_SIZE = 140;
/**
 * 연결 계좌(오픈뱅킹)는 한 번에 최신 25건까지만 돌려준다(2026-11-15 확인: 31일 조회가 정확히
 * 25건에서 끊김). 이 수를 채우면 기간을 반으로 나눠 다시 조회한다.
 */
const OPENBANK_RESULT_LIMIT = 25;
const WINDOWS_CHROME_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";

interface AccountCandidate {
  source: IbkPersonalOpenbankAccountSource;
  institution: string;
  productName: string;
  accountName: string | null;
  identifierLast4: string;
  balanceText: string;
  actionIndex: number;
}

export class IbkPersonalOpenbankClient {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private loginSubmitted = false;
  private readonly config: IbkPersonalOpenbankConfig;

  constructor(config: IbkPersonalOpenbankConfig) {
    this.config = config;
  }

  async open(): Promise<void> {
    if (this.page) throw new Error("IBK personal open-banking client is already open.");
    const launchOptions: Parameters<typeof chromium.launch>[0] = {
      headless: this.config.headless,
      slowMo: this.config.slowMoMs,
      args: [
        "--disable-blink-features=AutomationControlled",
        "--disable-dev-shm-usage",
        "--lang=ko-KR",
        "--no-sandbox"
      ]
    };
    if (this.config.chromePath) launchOptions.executablePath = this.config.chromePath;
    this.browser = await chromium.launch(launchOptions);
    this.context = await this.browser.newContext({
      locale: "ko-KR",
      timezoneId: "Asia/Seoul",
      viewport: { width: 1440, height: 1050 },
      userAgent: WINDOWS_CHROME_USER_AGENT,
      extraHTTPHeaders: {
        "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7"
      }
    });
    // tsx가 page.evaluate 콜백에 붙이는 함수 이름 helper를 브라우저에도 제공한다.
    // 사이트 런타임이나 인증 흐름에는 관여하지 않는다.
    await this.context.addInitScript("globalThis.__name = (target) => target;");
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

  async inspectLoginPage(): Promise<IbkPersonalOpenbankInspection> {
    const page = this.requirePage();
    const context = this.requireContext();
    await page.goto(IBK_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 60_000 })
      .catch(() => {
        throw new Error("IBK certificate login page did not finish loading.");
      });
    const runtime = await page.evaluate(() => ({
      loginPage: Boolean(document.querySelector("form")),
      certificateLoginFunction: typeof (window as typeof window & {
        uf_certiLoginSubmitAfter?: unknown;
      }).uf_certiLoginSubmitAfter === "function",
      delfinoLoginFunction: typeof (window as typeof window & {
        Delfino?: { login?: unknown };
      }).Delfino?.login === "function"
    }));
    const nonce = await context.request.get(new URL(IBK_NONCE_PATH, IBK_LOGIN_URL).toString(), {
      failOnStatusCode: false
    });
    return { ...runtime, nonceEndpoint: nonce.ok() };
  }

  async collectAccounts(): Promise<IbkPersonalOpenbankAccount[]> {
    if (this.loginSubmitted) throw new Error("IBK login cannot be submitted twice.");
    this.loginSubmitted = true;
    const page = this.requirePage();
    await page.goto(IBK_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 60_000 })
      .catch(() => {
        throw new Error("IBK certificate login page did not finish loading.");
      });
    await submitIbkCertificateLogin({ page, config: this.config });
    await this.openAccountOverview();

    const candidates = await this.readAccountCandidates();
    if (candidates.length === 0) {
      throw new Error("IBK account overview did not expose any transaction-enabled accounts.");
    }

    const accounts: IbkPersonalOpenbankAccount[] = [];
    for (const candidate of candidates) {
      await this.openAccountOverview();
      await this.openTransactionPage(candidate.source, candidate.actionIndex);
      const rows: IbkTransactionTableRow[] = [];
      for (const window of splitDateRange(this.config.startDate, this.config.endDate)) {
        rows.push(...await this.queryWindow(candidate.source, window.start, window.end));
      }
      accounts.push({
        source: candidate.source,
        institution: maskSensitiveDigits(candidate.institution) || "은행",
        productName: maskSensitiveDigits(candidate.productName) || "은행 계좌",
        accountName: candidate.accountName ? maskSensitiveDigits(candidate.accountName) : null,
        accountNoMasked: accountMask(candidate.identifierLast4),
        identifierLast4: candidate.identifierLast4,
        accountType: inferAccountType(candidate.productName),
        balance: parseMoney(candidate.balanceText),
        currency: "KRW",
        transactions: normalizeTransactionRows({
          institution: candidate.institution,
          identifierLast4: candidate.identifierLast4,
          range: { start: this.config.startDate, end: this.config.endDate },
          rows
        })
      });
    }
    assertMaskedCollection(accounts);
    return accounts;
  }

  /**
   * 거래내역 조회 화면의 구조만 점검한다(로그인 1회). 연결 계좌 하나의 조회 화면을 열고
   * 조회 양식의 필드 이름·기간 선택지, 화면의 조회 함수, 결과 표의 열 이름, 날짜 형식별로
   * 돌려받는 행 수와 날짜 범위만 기록한다. 계좌번호·이름·금액·거래 내용은 담지 않는다.
   */
  async diagnoseTransactionQuery(): Promise<Record<string, unknown>> {
    if (this.loginSubmitted) throw new Error("IBK login cannot be submitted twice.");
    this.loginSubmitted = true;
    const page = this.requirePage();
    await page.goto(IBK_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 60_000 })
      .catch(() => {
        throw new Error("IBK certificate login page did not finish loading.");
      });
    await submitIbkCertificateLogin({ page, config: this.config });
    await this.openAccountOverview();
    const candidates = await this.readAccountCandidates();
    const target = candidates.find((item) => item.source === "OPEN_BANKING" && /토스/.test(item.institution))
      ?? candidates.find((item) => item.source === "OPEN_BANKING")
      ?? candidates[0];
    if (!target) throw new Error("IBK account overview did not expose any transaction-enabled accounts.");
    await this.openAccountOverview();
    await this.openTransactionPage(target.source, target.actionIndex);
    const report = await page.evaluate(async ({ startDate, endDate }) => {
      const compact = (value: unknown): string => String(value ?? "").replace(/\s+/g, " ").trim();
      const mask = (value: unknown): string =>
        compact(value).replace(/\d[\d\s-]{5,}\d/g, (candidate) =>
          candidate.replace(/\D/g, "").length >= 7 ? "#" : candidate
        );
      // 값은 날짜·기간·건수처럼 개인정보가 아닌 필드만 보인다.
      const SENSITIVE = /acnt|acct|account|pwd|passwd|pw$|nm$|name|cust|rrn|juminno|tel|hp|addr|token|sign|cert|key|sess/i;
      const SAFE_VALUE = /ymd|dt$|_dt|date|term|prd|period|cnt|count|sort|ord|gb$|_gb|div|kind|type|yn$|_yn|page|row/i;
      const form = document.querySelector<HTMLFormElement>('form[name="form1"], #form1');
      const fields = form
        ? [...form.elements].map((element) => {
            const input = element as HTMLInputElement;
            const name = input.name || input.id || "";
            const showValue = name && !SENSITIVE.test(name) && SAFE_VALUE.test(name);
            return {
              tag: element.tagName.toLowerCase(),
              type: input.type ?? "",
              name,
              value: showValue ? mask(input.value).slice(0, 40) : (input.value ? `(${String(input.value).length}자)` : ""),
              checked: "checked" in input ? Boolean(input.checked) : undefined,
              options: element.tagName === "SELECT"
                ? [...(element as HTMLSelectElement).options].map((option) => `${mask(option.value).slice(0, 20)}=${mask(option.text).slice(0, 20)}${option.selected ? "*" : ""}`)
                : undefined
            };
          }).filter((field) => field.name)
        : [];
      // 조회 버튼과 그 함수의 소스(화면 코드, 개인정보 아님).
      const buttons = [...document.querySelectorAll<HTMLElement>("a, button, input[type=button], span")]
        .filter((element) => /^조\s*회$|조회하기/.test(compact(element.textContent ?? (element as HTMLInputElement).value)))
        .map((element) => mask(element.getAttribute("onclick") ?? element.getAttribute("href") ?? "").slice(0, 200));
      const runtime = window as unknown as Record<string, unknown>;
      const functionNames = [...new Set(buttons.flatMap((value) => [...value.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)].map((match) => match[1])))]
        .filter((name) => typeof runtime[name] === "function");
      const functions = Object.fromEntries(functionNames.slice(0, 4).map((name) => [name, mask(String(runtime[name])).slice(0, 4000)]));
      const pageEndpoints = [...new Set((document.documentElement.innerHTML.match(/[A-Za-z0-9_/]*CINQ\d+_[a-z0-9]+\.jsp/g) ?? []))].slice(0, 20);
      const dateInputs = ["inqy_sttg_ymd", "inqy_eymd", "inqy_sttg_ymd1", "inqy_eymd1"].map((name) => ({
        name,
        count: document.querySelectorAll(`input[name="${name}"]`).length,
        before: [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)].map((input) => mask(input.value))
      }));

      const toDash = (ymd: string) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
      const toDot = (ymd: string) => `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6, 8)}`;
      const variants = [
        { label: "YYYYMMDD", start: startDate, end: endDate },
        { label: "YYYY-MM-DD", start: toDash(startDate), end: toDash(endDate) },
        { label: "YYYY.MM.DD", start: toDot(startDate), end: toDot(endDate) }
      ];
      const results: Array<Record<string, unknown>> = [];
      let columns: Array<Record<string, string>> = [];
      for (const variant of variants) {
        for (const name of ["inqy_sttg_ymd", "inqy_sttg_ymd1"]) {
          for (const input of document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) input.value = variant.start;
        }
        for (const name of ["inqy_eymd", "inqy_eymd1"]) {
          for (const input of document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) input.value = variant.end;
        }
        (window as typeof window & { setCounts?: (count: number) => void }).setCounts?.(140);
        if (!form) break;
        const body = new URLSearchParams();
        const sent: Record<string, string> = {};
        for (const [name, value] of new FormData(form).entries()) {
          if (typeof value !== "string") continue;
          body.append(name, value);
          if (!SENSITIVE.test(name) && SAFE_VALUE.test(name)) sent[name] = mask(value).slice(0, 30);
        }
        const endpoint = location.pathname.replace(/_i\.jsp$/, "_i1.jsp");
        const response = await fetch(endpoint, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
          body: body.toString()
        });
        const text = await response.text();
        const alerts = [...text.matchAll(/alert\(\s*["'`]([^"'`]{0,160})/g)].map((match) => mask(match[1])).slice(0, 5);
        const messages = [...text.matchAll(/(?:errMsg|msg|message)\s*[:=]\s*["']([^"']{0,160})/gi)].map((match) => mask(match[1])).slice(0, 5);
        const gridIds = [...text.matchAll(/RgUtil\.(?:getGridRowCount|getGridView|clearGrid)\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g)].map((match) => match[1]);
        const fragment = new DOMParser().parseFromString(text, "text/html");
        for (const script of fragment.querySelectorAll("script")) {
          const code = String(script.textContent ?? "").trim();
          try {
            if (code) (0, eval)(code);
          } catch {
            // 점검 중에는 화면 스크립트 오류를 무시한다.
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 800));
        const grid = gridIds[0]
          ? ((window as unknown as { RgUtil?: { getGridView?: (id: string) => unknown } }).RgUtil?.getGridView?.(gridIds[0]) as Record<string, (...args: unknown[]) => unknown> | null)
          : null;
        const count = Math.max(0, Number(grid?.getItemCount?.() ?? 0));
        const names = (grid?.getColumnNames?.() as string[] | undefined) ?? [];
        if (columns.length === 0) {
          columns = names.map((name) => {
            const header = grid?.getColumnProperty?.(name, "header") as unknown;
            const headerText = typeof header === "string" ? header : compact((header as { text?: unknown } | null)?.text);
            return {
              name,
              fieldName: compact(grid?.getColumnProperty?.(name, "fieldName") ?? name),
              header: mask(headerText).slice(0, 30)
            };
          });
        }
        // 날짜처럼 보이는 열의 값만, 범위를 알기 위해 본다.
        const dateColumn = names.find((name) => /DT|DATE|일/i.test(name)) ?? null;
        const dates: string[] = [];
        for (let index = 0; index < count; index += 1) {
          const display = (grid?.getDisplayValues?.(index) ?? {}) as Record<string, unknown>;
          for (const value of Object.values(display)) {
            const match = String(value ?? "").match(/(20\d{2})\D?(\d{2})\D?(\d{2})/);
            if (match) {
              dates.push(`${match[1]}-${match[2]}-${match[3]}`);
              break;
            }
          }
        }
        dates.sort();
        // 시각처럼 보이는 값이 어느 열에 있는지(값 자체는 담지 않는다).
        const timeLike = count > 0
          ? Object.entries((grid?.getDisplayValues?.(0) ?? {}) as Record<string, unknown>)
              .filter(([, value]) => /\d{1,2}:\d{2}/.test(String(value ?? "")))
              .map(([key]) => key)
          : [];
        results.push({
          variant: variant.label,
          status: response.status,
          sent,
          gridIds: [...new Set(gridIds)],
          rowCount: count,
          firstDate: dates[0] ?? null,
          lastDate: dates[dates.length - 1] ?? null,
          dateColumn,
          timeLikeColumns: timeLike,
          alerts,
          messages
        });
      }
      return { path: location.pathname, fields, buttons, functions, pageEndpoints, dateInputs, columns, results };
    }, { startDate: this.config.startDate, endDate: this.config.endDate });
    return { account: { source: target.source, institution: target.institution }, ...report };
  }

  private async openAccountOverview(): Promise<void> {
    const page = this.requirePage();
    const openbankAccounts = page.waitForResponse(
      (response) => new URL(response.url()).pathname === OPENBANK_ACCOUNTS_PATH,
      { timeout: 15_000 }
    ).catch(() => null);
    const response = await page.goto(ACCOUNT_OVERVIEW_URL, {
      waitUntil: "commit",
      timeout: 60_000
    }).catch(() => {
      throw new Error("IBK account overview did not finish loading.");
    });
    if (!response?.ok()) {
      throw new Error(`IBK account overview request failed with status ${response?.status() ?? 0}.`);
    }
    await page.waitForLoadState("domcontentloaded", { timeout: 30_000 }).catch(() => {});
    await page.evaluate(() => {
      const runtime = window as typeof window & { inqOpnAcnt?: () => void };
      if (typeof runtime.inqOpnAcnt !== "function") {
        throw new Error("IBK open-banking account query runtime was unavailable.");
      }
      runtime.inqOpnAcnt();
    });
    const linkedResponse = await openbankAccounts;
    if (!linkedResponse?.ok()) {
      throw new Error("IBK open-banking account query failed.");
    }
    await linkedResponse.finished().catch(() => null);
    await page.waitForTimeout(1_000);
    const inspection = await page.evaluate((overviewPath) => ({
      path: location.pathname,
      login: Boolean(document.querySelector('form[action*="login"], #form_login')),
      actions: [...document.querySelectorAll<HTMLElement>("[onclick]")].filter((element) => {
        const value = element.getAttribute("onclick") ?? "";
        return /(?:^|\W)InquiryMove\s*\(/.test(value) || /opnInquiryMove\s*\(/.test(value);
      }).length,
      overviewPath
    }), ACCOUNT_OVERVIEW_PATH);
    if (inspection.path !== ACCOUNT_OVERVIEW_PATH || inspection.login) {
      throw new Error("IBK certificate login did not establish an authenticated session.");
    }
    if (inspection.actions === 0) {
      await page.waitForTimeout(2_000);
    }
  }

  private async readAccountCandidates(): Promise<AccountCandidate[]> {
    const page = this.requirePage();
    const candidates = await page.evaluate(() => {
      const compact = (value: string | null | undefined): string =>
        String(value ?? "").replace(/\s+/g, " ").trim();
      const maskLongDigits = (value: string): string =>
        compact(value).replace(/(?:\d[\d\s-]{5,}\d)/g, (candidate) => {
          const digits = candidate.replace(/\D/g, "");
          return digits.length >= 7 ? `****${digits.slice(-4)}` : candidate;
        });
      const headerIndex = (headers: string[], patterns: RegExp[]): number =>
        headers.findIndex((header) => patterns.some((pattern) => pattern.test(header)));
      const cellAt = (cells: string[], index: number): string =>
        index >= 0 && index < cells.length ? cells[index] : "";
      const elements = [...document.querySelectorAll<HTMLElement>("[onclick]")].filter((element) => {
        const value = element.getAttribute("onclick") ?? "";
        const own = /(?:^|\W)InquiryMove\s*\(\s*['\"]?1['\"]?\s*,\s*['\"]?2['\"]?/.test(value) &&
          !/opnInquiryMove/.test(value);
        const linked = /opnInquiryMove\s*\(\s*['\"]?2['\"]?/.test(value);
        return own || linked;
      });
      const output: Array<{
        source: "IBK" | "OPEN_BANKING";
        institution: string;
        productName: string;
        accountName: string | null;
        identifierLast4: string;
        balanceText: string;
        actionIndex: number;
      }> = [];
      const sourceOffsets = { IBK: 0, OPEN_BANKING: 0 };
      for (let actionIndex = 0; actionIndex < elements.length; actionIndex += 1) {
        const element = elements[actionIndex];
        const onclick = element.getAttribute("onclick") ?? "";
        const source = /opnInquiryMove/.test(onclick) ? "OPEN_BANKING" : "IBK";
        const sourceActionIndex = sourceOffsets[source];
        sourceOffsets[source] += 1;
        const accountNumbers = onclick.match(/\d[\d-]{6,}\d/g) ?? [];
        const accountDigits = accountNumbers
          .map((value) => value.replace(/\D/g, ""))
          .find((value) => value.length >= 7);
        if (!accountDigits) continue;
        const row = element.closest("tr");
        const table = element.closest("table");
        if (!row || !table) continue;
        const headers = [...table.querySelectorAll("thead th")].map((node) => compact(node.textContent));
        const fallbackHeaders = headers.length > 0
          ? headers
          : [...table.querySelectorAll("tr:first-child th")].map((node) => compact(node.textContent));
        const cells = [...row.querySelectorAll(":scope > th, :scope > td")].map((node) => compact(node.textContent));
        const institutionIndex = headerIndex(fallbackHeaders, [/^은행$/, /금융기관/]);
        const productIndex = headerIndex(fallbackHeaders, [/예금종류/, /상품명/, /계좌종류/]);
        const accountNameIndex = headerIndex(fallbackHeaders, [/계좌별명/, /계좌명/]);
        const balanceIndex = headerIndex(fallbackHeaders, [/잔액/, /출금가능/]);
        output.push({
          source,
          institution: maskLongDigits(source === "IBK"
            ? "IBK기업은행"
            : cellAt(cells, institutionIndex) || "연결은행"),
          productName: maskLongDigits(cellAt(cells, productIndex) || "은행 계좌"),
          accountName: cellAt(cells, accountNameIndex)
            ? maskLongDigits(cellAt(cells, accountNameIndex))
            : null,
          identifierLast4: accountDigits.slice(-4),
          balanceText: cellAt(cells, balanceIndex),
          actionIndex: sourceActionIndex
        });
      }
      return output;
    });
    const keys = candidates.map((item) => `${item.institution}:${item.identifierLast4}`);
    if (new Set(keys).size !== keys.length) {
      throw new Error("IBK account overview contains an ambiguous masked account suffix.");
    }
    return candidates;
  }

  private async openTransactionPage(
    source: IbkPersonalOpenbankAccountSource,
    actionIndex: number
  ): Promise<void> {
    const page = this.requirePage();
    const expectedPath = source === "IBK" ? IBK_TRANSACTION_PATH : OPENBANK_TRANSACTION_PATH;
    const navigation = page.waitForURL(
      (url) => url.pathname === expectedPath,
      { timeout: 30_000, waitUntil: "domcontentloaded" }
    );
    await page.evaluate(({ accountSource, index }) => {
      const elements = [...document.querySelectorAll<HTMLElement>("[onclick]")].filter((element) => {
        const value = element.getAttribute("onclick") ?? "";
        if (accountSource === "IBK") {
          return /(?:^|\W)InquiryMove\s*\(\s*['\"]?1['\"]?\s*,\s*['\"]?2['\"]?/.test(value) &&
            !/opnInquiryMove/.test(value);
        }
        return /opnInquiryMove\s*\(\s*['\"]?2['\"]?/.test(value);
      });
      const target = elements[index];
      if (!target) throw new Error("IBK account transaction action was unavailable.");
      target.click();
    }, { accountSource: source, index: actionIndex });
    await navigation;
    // 화면이 열리며 스스로 보내는 기본 조회가 끝난 뒤에 조회해야 결과 표가 덮어쓰이지 않는다.
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  }

  /**
   * 한 기간을 조회한다. 결과가 한도를 채우면 기간을 반으로 나눠 다시 조회한다(같은 로그인 안에서).
   * 조회 화면은 열릴 때 기본 1주일 조회를 스스로 보내는데, 그 응답이 늦게 오면 결과 표를 덮어쓴다.
   * 결과에 요청 기간 밖의 날짜가 섞이면 덮어쓰인 것으로 보고 한 번 다시 조회한다.
   * (요청 기간에 거래가 없어 앞 조회의 행이 남는 경우는 queryTransactionRows가 표를 먼저 비워 막는다.)
   */
  private async queryWindow(
    source: IbkPersonalOpenbankAccountSource,
    startDate: string,
    endDate: string
  ): Promise<IbkTransactionTableRow[]> {
    let rows = await this.queryTransactionRows(startDate, endDate);
    if (rows.some((row) => outsideRange(row.dateText, startDate, endDate))) {
      const page = this.requirePage();
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(1_500);
      rows = await this.queryTransactionRows(startDate, endDate);
      if (rows.some((row) => outsideRange(row.dateText, startDate, endDate))) {
        throw new Error("IBK transaction result did not match the requested period.");
      }
    }
    const limit = source === "OPEN_BANKING" ? OPENBANK_RESULT_LIMIT : QUERY_PAGE_SIZE;
    if (rows.length < limit) return rows;
    if (startDate >= endDate) {
      throw new Error("IBK transaction result may be truncated; use a smaller date range.");
    }
    const [left, right] = halveDateRange(startDate, endDate);
    return [
      ...await this.queryWindow(source, left.start, left.end),
      ...await this.queryWindow(source, right.start, right.end)
    ];
  }

  private async queryTransactionRows(startDate: string, endDate: string): Promise<IbkTransactionTableRow[]> {
    const page = this.requirePage();
    return page.evaluate(async ({ startDate, endDate, pageSize }) => {
      const compact = (value: string | null | undefined): string =>
        String(value ?? "").replace(/\s+/g, " ").trim();
      const maskLongDigits = (value: string): string =>
        compact(value).replace(/(?:\d[\d\s-]{5,}\d)/g, (candidate) => {
          const digits = candidate.replace(/\D/g, "");
          return digits.length >= 7 ? `****${digits.slice(-4)}` : candidate;
        });
      const runtime = window as typeof window & {
        setCounts?: (count: number) => void;
      };
      const setValue = (name: string, value: string): void => {
        for (const element of document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) {
          element.value = value;
        }
      };
      const setSelect = (name: string, value: string): void => {
        for (const select of document.querySelectorAll<HTMLSelectElement>(`select[name="${name}"]`)) {
          // 일(日) 선택지는 화면의 현재 달 기준이라 31일 같은 값이 없을 수 있다.
          if (![...select.options].some((option) => option.value === value)) select.add(new Option(value, value));
          select.value = value;
        }
      };
      // 화면의 조회 함수(uf_submit)는 연·월·일 선택값으로 start_day/end_day(YYYYMMDD)와
      // inqy_sttg_ymd0/inqy_eymd0(YYYY-MM-DD)를 채워 보낸다. 서버는 이 값을 쓰므로 모두 맞춘다.
      // inqy_sttg_ymd/inqy_eymd(·1)는 예전 화면이 쓰던 필드다.
      const setDate = (prefix: "inqy_sttg_ymd" | "inqy_eymd", value: string, dayField: string): void => {
        const year = value.slice(0, 4);
        const month = value.slice(4, 6);
        const day = value.slice(6, 8);
        setSelect(`${prefix}_yy`, year);
        setSelect(`${prefix}_mm`, month);
        setSelect(`${prefix}_dd`, day);
        setValue(prefix, value);
        setValue(`${prefix}1`, value);
        setValue(`${prefix}0`, `${year}-${month}-${day}`);
        setValue(dayField, value);
      };
      setDate("inqy_sttg_ymd", startDate, "start_day");
      setDate("inqy_eymd", endDate, "end_day");
      // 화면의 조회 함수가 새 조회('M')마다 비우는 이어보기 값. 앞 조회의 값이 남아 있으면
      // 서버가 다음 쪽 요청으로 처리해 엉뚱한 결과를 돌려준다.
      for (const name of ["pageIndex", "W_SRVR_DATA_DLPR_EN", "W_SRVR_DATA_DLPR", "grid_cnt", "TTNO_CON"]) {
        setValue(name, "");
      }
      setValue("rebound_yn", "N");
      runtime.setCounts?.(pageSize);
      const form = document.querySelector<HTMLFormElement>('form[name="form1"], #form1');
      if (!form) throw new Error("IBK transaction query form was unavailable.");
      const body = new URLSearchParams();
      for (const [name, value] of new FormData(form).entries()) {
        if (typeof value === "string") body.append(name, value);
      }
      const endpoint = location.pathname.replace(/_i\.jsp$/, "_i1.jsp");
      if (endpoint === location.pathname) {
        throw new Error("IBK transaction query endpoint was unavailable.");
      }
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: body.toString()
      });
      if (!response.ok) {
        throw new Error("IBK transaction query request failed.");
      }
      const responseText = await response.text();
      const documentFragment = new DOMParser().parseFromString(responseText, "text/html");
      const gridIdPattern = /RgUtil\.(?:getGridRowCount|getGridView|clearGrid)\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g;
      const gridIds = [...responseText.matchAll(gridIdPattern)].map((match) => match[1]);
      const gridRuntime = window as typeof window & {
        RgUtil?: { getGridView?: (name: string) => unknown; clearGrid?: (name: string) => unknown };
      };
      // 새 조회는 결과 표를 비우고 시작한다. 요청한 기간에 거래가 없으면 응답이 표를 채우지 않아서,
      // 화면이 열릴 때 스스로 한 기본 1주일 조회(또는 앞 조회)의 행이 그대로 남아 이번 결과로 읽힌다.
      const pageGridIds = [...document.documentElement.innerHTML.matchAll(gridIdPattern)].map((match) => match[1]);
      const knownGridIds = [...new Set([...gridIds, ...pageGridIds])];
      for (const id of knownGridIds) {
        const view = gridRuntime.RgUtil?.getGridView?.(id) as null | {
          getItemCount?: () => number;
          getDataSource?: () => { clearRows?: () => void } | null;
        };
        if (!view) continue;
        try { gridRuntime.RgUtil?.clearGrid?.(id); } catch { /* 아래에서 직접 비운다 */ }
        if (Number(view.getItemCount?.() ?? 0) > 0) {
          try { view.getDataSource?.()?.clearRows?.(); } catch { /* 못 비웠으면 기간 검사가 걸러 낸다 */ }
        }
      }
      for (const script of documentFragment.querySelectorAll("script")) {
        const code = String(script.textContent ?? "").trim();
        if (code) (0, eval)(code);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
      const gridId = gridIds[0] ?? knownGridIds[0] ?? null;
      const gridView = gridId ? gridRuntime.RgUtil?.getGridView?.(gridId) as Record<string, unknown> | null : null;
      const gridApi = gridView as null | {
        getItemCount?: () => number;
        getDataRow?: (itemIndex: number) => number;
        getDataSource?: () => {
          getJsonRow?: (dataRow: number) => Record<string, unknown>;
        };
        getValues?: (itemIndex: number) => Record<string, unknown>;
        getDisplayValues?: (itemIndex: number) => Record<string, unknown>;
        getColumnNames?: () => string[];
        getColumnProperty?: (name: string, property: string) => unknown;
        columnByName?: (name: string) => Record<string, unknown> | null;
      };
      const gridItemCount = Math.max(0, Number(gridApi?.getItemCount?.() ?? 0));
      // 한 쪽을 꽉 채웠으면 다음 쪽이 있을 수 있다. 잘린 결과를 완료로 오인하지 않는다.
      if (gridItemCount >= pageSize) {
        throw new Error("IBK transaction result may be truncated; use a smaller date range.");
      }
      const columnNames = gridApi?.getColumnNames?.() ?? [];
      const columnMetadata = columnNames.map((name) => {
        const column = gridApi?.columnByName?.(name) ?? {};
        const headerProperty = gridApi?.getColumnProperty?.(name, "header") ?? column.header;
        const header = typeof headerProperty === "string"
          ? headerProperty
          : String((headerProperty as { text?: unknown } | null)?.text ?? "");
        return {
          name,
          fieldName: String(
            gridApi?.getColumnProperty?.(name, "fieldName") ?? column.fieldName ?? name
          ),
          header: maskLongDigits(header)
        };
      });
      const dataSource = gridApi?.getDataSource?.();
      const gridRecords = Array.from({ length: gridItemCount }, (_, itemIndex) => {
        const dataRow = gridApi?.getDataRow?.(itemIndex) ?? itemIndex;
        const source = dataSource?.getJsonRow?.(dataRow) ?? gridApi?.getValues?.(itemIndex) ?? {};
        const display = gridApi?.getDisplayValues?.(itemIndex) ?? {};
        return { source, display };
      });
      const findColumn = (headerPatterns: RegExp[], fieldPatterns: RegExp[]) =>
        columnMetadata.find((column) => headerPatterns.some((pattern) => pattern.test(column.header))) ??
        columnMetadata.find((column) => fieldPatterns.some(
          (pattern) => pattern.test(column.fieldName) || pattern.test(column.name)
        ));
      const columns = {
        date: findColumn([/거래일/, /거래일시/, /^일자$/], [/TR.*DTTM/i, /TR.*DT/i, /DEAL.*DT/i]),
        time: findColumn([/^시간$/, /거래시간/], [/TR.*TM/i, /DEAL.*TM/i]),
        deposit: findColumn([/입금/], [/DPST.*AMT/i, /RCV.*AMT/i, /IN.*AMT/i]),
        withdrawal: findColumn([/출금/], [/WDR.*AMT/i, /PAY.*AMT/i, /OUT.*AMT/i]),
        balance: findColumn([/거래후.*잔액/, /잔액/], [/AF.*BAL/i, /BAL/i]),
        description: findColumn([/거래내용/, /적요/, /내용/], [/TR.*CTNT/i, /TR.*TXT/i, /REMARK/i, /MEMO/i]),
        counterparty: findColumn([/상대계좌예금주/, /예금주/, /보낸분/, /받는분/], [/OPP.*NM/i, /ACNM/i, /CSTM.*NM/i]),
        branch: findColumn([/취급점/, /거래점/, /상대은행/, /지점/], [/BNK.*NM/i, /BR.*NM/i])
      };
      const gridRows = gridRecords.map((record) => {
        const read = (column: (typeof columns)[keyof typeof columns]): string => {
          if (!column) return "";
          const displayValue = record.display[column.fieldName] ?? record.display[column.name];
          const sourceValue = record.source[column.fieldName] ?? record.source[column.name];
          return compact(String(displayValue ?? sourceValue ?? ""));
        };
        const dateText = read(columns.date);
        return {
          dateText,
          timeText: read(columns.time) || dateText,
          depositText: read(columns.deposit),
          withdrawalText: read(columns.withdrawal),
          balanceText: read(columns.balance),
          descriptionText: maskLongDigits(read(columns.description)),
          counterpartyText: maskLongDigits(read(columns.counterparty)),
          branchText: maskLongDigits(read(columns.branch))
        };
      });
      return gridRows;
    }, { startDate, endDate, pageSize: QUERY_PAGE_SIZE });
  }

  private requirePage(): Page {
    if (!this.page) throw new Error("IBK personal open-banking client is not open.");
    return this.page;
  }

  private requireContext(): BrowserContext {
    if (!this.context) throw new Error("IBK personal open-banking context is not open.");
    return this.context;
  }
}

/** 결과 행의 거래일이 요청 기간(YYYYMMDD, 양 끝 포함) 밖인지 판정한다. 날짜를 못 읽으면 판정하지 않는다. */
export function outsideRange(dateText: string, startDate: string, endDate: string): boolean {
  const match = String(dateText ?? "").match(/(20\d{2})\D?(\d{1,2})\D?(\d{1,2})/);
  if (!match) return false;
  const ymd = `${match[1]}${match[2].padStart(2, "0")}${match[3].padStart(2, "0")}`;
  return ymd < startDate || ymd > endDate;
}
