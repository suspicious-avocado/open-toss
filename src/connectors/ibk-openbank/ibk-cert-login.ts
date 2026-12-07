import type { Page, Response } from "playwright-core";

import type { IbkPersonalOpenbankConfig } from "./config.ts";
import { createDelfinoPkcs7SignedData, decryptNpkiKey } from "../npki.ts";

export const IBK_LOGIN_URL =
  "https://mybank.ibk.co.kr/uib/jsp/guest/main/p_certi_one_login.jsp?chkMenuId=Y";
export const IBK_NONCE_PATH = "/uib/sw/wizvera/delfino/svc/delfino_nonce.jsp";
const IBK_LOGIN_PROCESS_PATH = "/uib/jsp/login/pi_login_proc.jsp";
const IBK_FDS_PATH = "/uib/jsp/common/loginAjaxSendFdsInfo.jsp";
const IBK_LOGIN_ERROR_PATH = "/uib/jsp/common/login_error_info.jsp";
const IBK_INDEX_PATH = "/uib/jsp/index.jsp";
const IBK_ACCOUNT_OVERVIEW_PATH =
  "/uib/jsp/online/inq/inq10/inq1010/CINQ101000_i.jsp";

export function buildIbkDelfinoContent(nonce: string): string {
  const value = nonce.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length < 8 || value.length > 160) {
    throw new Error("IBK certificate nonce was invalid.");
  }
  return `cert-login&delfinoNonce=${encodeURIComponent(value)}`;
}

export async function submitIbkCertificateLogin(input: {
  page: Page;
  config: IbkPersonalOpenbankConfig;
}): Promise<void> {
  const certificate = input.config.certificate;
  if (!certificate) throw new Error("IBK certificate login requires runtime secrets.");
  const nonceResult = await input.page.evaluate(async (noncePath) => {
    const response = await fetch(noncePath, {
      cache: "no-store",
      credentials: "same-origin"
    });
    return { ok: response.ok, value: await response.text() };
  }, IBK_NONCE_PATH);
  if (!nonceResult.ok) throw new Error("IBK certificate nonce request failed.");
  const nonce = nonceResult.value.trim();
  const content = buildIbkDelfinoContent(nonce);
  const privateKey = decryptNpkiKey(
    Buffer.from(certificate.signPriKey, "base64"),
    certificate.password
  );
  if (!privateKey.vidRandom) {
    throw new Error("IBK certificate does not contain a VID random value.");
  }
  const signData = createDelfinoPkcs7SignedData({
    keyObject: privateKey.keyObject,
    signCertDer: Buffer.from(certificate.signCertDer, "base64"),
    content
  });

  await input.page.waitForFunction(
    `typeof window.uf_certiLoginSubmitAfter === "function" &&
      window.Delfino && typeof window.Delfino.login === "function"`,
    undefined,
    { timeout: 30_000 }
  );
  const loginTrace: string[] = [];
  const recordLoginResponse = (response: Response): void => {
    const url = new URL(response.url());
    if (url.hostname !== "mybank.ibk.co.kr") return;
    const resourceType = response.request().resourceType();
    if (resourceType !== "document" && url.pathname !== IBK_FDS_PATH) return;
    loginTrace.push(
      `${response.request().method()} ${url.pathname}:${response.status()}`
    );
    if (loginTrace.length > 12) loginTrace.shift();
  };
  input.page.on("response", recordLoginResponse);
  const loginResponse = input.page.waitForResponse(
    (response) => new URL(response.url()).pathname === IBK_LOGIN_PROCESS_PATH,
    { timeout: 30_000 }
  );
  // 로그인 처리 응답은 NetFunnel을 통과한 뒤 index 또는 계좌조회 문서로
  // 비동기 이동한다. 고정 시간 대기는 Cloud Run에서 이 이동과 경합하므로
  // 실제 후속 문서 응답을 기다린다.
  const authenticatedNavigation = input.page.waitForResponse(
    (response) => {
      const pathname = new URL(response.url()).pathname;
      return response.request().resourceType() === "document" &&
        (pathname === IBK_INDEX_PATH || pathname === IBK_ACCOUNT_OVERVIEW_PATH);
    },
    { timeout: 60_000 }
  ).then((response) => ({ kind: "authenticated" as const, response })).catch(() => null);
  const rejectedNavigation = input.page.waitForResponse(
    (response) => new URL(response.url()).pathname === IBK_LOGIN_ERROR_PATH,
    { timeout: 60_000 }
  ).then((response) => ({ kind: "rejected" as const, response })).catch(() => null);
  await input.page.evaluate(
    ({ signed, random, nonceValue }) => {
      const runtime = window as typeof window & {
        Delfino?: { login?: (...args: unknown[]) => unknown };
        uf_certiLoginSubmitAfter?: () => void;
      };
      if (!runtime.Delfino || !runtime.uf_certiLoginSubmitAfter) {
        throw new Error("IBK certificate login runtime was unavailable.");
      }
      let invoked = false;
      runtime.Delfino.login = (...args: unknown[]): void => {
        if (invoked) throw new Error("IBK certificate login was already submitted.");
        invoked = true;
        const callback = [...args].reverse().find((value) => typeof value === "function") as
          | ((result: Record<string, unknown>) => void)
          | undefined;
        if (!callback) throw new Error("IBK certificate callback was unavailable.");
        queueMicrotask(() => callback({
          status: 1,
          signData: signed,
          vidRandom: random,
          delfinoNonce: nonceValue,
          certStore: "LOCAL_DISK:",
          message: ""
        }));
      };
      runtime.uf_certiLoginSubmitAfter();
    },
    { signed: signData, random: privateKey.vidRandom, nonceValue: nonce }
  );
  const response = await loginResponse;
  if (!response.ok()) {
    input.page.off("response", recordLoginResponse);
    throw new Error(`IBK certificate login request was rejected (${response.status()}).`);
  }
  await response.finished().catch(() => null);
  const outcome = await Promise.race([
    authenticatedNavigation,
    rejectedNavigation,
    input.page.waitForTimeout(60_000).then(() => null)
  ]);
  if (outcome?.kind === "rejected") {
    await outcome.response.finished().catch(() => null);
    await input.page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => {});
    const rejection = await input.page.evaluate(() => ({
      code: (document.querySelector<HTMLInputElement>('input[name="ERROR_CODE"]')?.value ?? "")
        .replace(/[^A-Za-z0-9_-]/g, "")
        .slice(0, 32),
      title: (document.querySelector<HTMLInputElement>('input[name="ERROR_TITLE"]')?.value ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80)
    }));
    input.page.off("response", recordLoginResponse);
    throw new Error(
      "IBK certificate login was rejected" +
      ` (code=${rejection.code || "unknown"}; title=${rejection.title || "unknown"};` +
      ` trace=${loginTrace.join(" | ") || "none"}).`
    );
  }
  if (outcome?.kind !== "authenticated" || !outcome.response.ok()) {
    const currentPath = new URL(input.page.url()).pathname;
    input.page.off("response", recordLoginResponse);
    throw new Error(
      "IBK certificate login did not reach the authenticated account flow" +
      ` (page=${currentPath}; trace=${loginTrace.join(" | ") || "none"}).`
    );
  }
  await outcome.response.finished().catch(() => null);
  await input.page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
  input.page.off("response", recordLoginResponse);
}
