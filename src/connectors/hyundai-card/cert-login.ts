import type { Page } from "playwright-core";

import { createDelfinoPkcs7SignedData, decryptNpkiKey } from "../npki.ts";
import type { HyundaiCertificate } from "./config.ts";

// 현대카드 로그인 화면의 '인증서 → 공동인증서' 탭은 Wizvera Delfino G3 로 서명한다.
// 사이트 흐름: 인증서 로그인 버튼 → Delfino.setModule("G3") → Delfino.login("login=certLogin", cb)
// → cb 가 서명값(signed_msg)과 VID 난수(vid_msg)를 #form1 에 붙이고 lgonAuthMns=4 로
// /cpm/mb/CPMMB0101_02.hc 에 제출한다. Delfino 의 서명 창은 네이티브 프로그램이 필요하므로
// 같은 서명을 서버 쪽에서 만들어 Delfino.login 의 결과로만 돌려준다(IBK 와 같은 방식).
export const HYUNDAI_NONCE_PATH = "/solution/wizvera/delfino/svc/delfino_nonce.jsp";
export const HYUNDAI_SERVER_TIME_PATH = "/solution/wizvera/delfino/svc/delfino_serverTime.jsp";
export const HYUNDAI_CERT_LOGIN_DATA = "login=certLogin";
const HYUNDAI_CERT_LOGIN_PROCESS_PATH = "/cpm/mb/CPMMB0101_02.hc";

/** Delfino 는 서명 원문 뒤에 nonceKeyName=delfinoNonce 로 서버 nonce 를 붙여 서명한다. */
export function buildHyundaiDelfinoContent(nonce: string): string {
  const value = nonce.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length < 8 || value.length > 160) {
    throw new Error("현대카드 nonce가 올바르지 않습니다.");
  }
  return `${HYUNDAI_CERT_LOGIN_DATA}&delfinoNonce=${encodeURIComponent(value)}`;
}

/**
 * Delfino._addCompleteIfNeedToHex 와 동일하게 outputEncoding="hex" 일 때
 * base64 서명값·VID 난수를 소문자 hex 문자열로 변환한다.
 * 현대카드 delfino_config.js 는 DelfinoConfig.outputEncoding = "hex" 를 사용한다.
 */
export function encodeHyundaiDelfinoField(
  base64Value: string,
  outputEncoding: string | null | undefined
): string {
  if (outputEncoding?.trim().toLowerCase() === "hex") {
    return Buffer.from(base64Value, "base64").toString("hex");
  }
  return base64Value;
}

/** delfino_serverTime.jsp 가 돌려주는 Unix 초를 파싱한다. */
export function parseHyundaiDelfinoServerTime(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!/^\d{9,12}$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * 서버 nonce 를 받아 "login=certLogin" 원문을 서명하고, Delfino.setModule/login 을
 * 그 서명값을 돌려주는 함수로 바꾼다. Delfino.login 은 한 번만 서명값을 돌려준다.
 * 서명은 이 원문에만 만들고, 로그인 제출은 한 번만 한다.
 */
export async function installHyundaiDelfinoSigner(
  page: Page,
  certificate: HyundaiCertificate
): Promise<{ signData: string; vidRandom: string }> {
  const delfinoMeta = await page.evaluate(
    async ({ noncePath, serverTimePath }) => {
      const runtime = window as typeof window & {
        DelfinoConfig?: {
          outputEncoding?: unknown;
          nonceUrl?: unknown;
          serverTimeUrl?: unknown;
        };
      };
      const resolvedNoncePath =
        typeof runtime.DelfinoConfig?.nonceUrl === "string" && runtime.DelfinoConfig.nonceUrl.trim()
          ? runtime.DelfinoConfig.nonceUrl.trim()
          : noncePath;
      const resolvedServerTimePath =
        typeof runtime.DelfinoConfig?.serverTimeUrl === "string" &&
          runtime.DelfinoConfig.serverTimeUrl.trim()
          ? runtime.DelfinoConfig.serverTimeUrl.trim()
          : serverTimePath;
      const outputEncoding =
        typeof runtime.DelfinoConfig?.outputEncoding === "string"
          ? runtime.DelfinoConfig.outputEncoding
          : null;

      const nonceResponse = await fetch(resolvedNoncePath, {
        cache: "no-store",
        credentials: "same-origin"
      });
      const nonceValue = nonceResponse.ok ? await nonceResponse.text() : "";

      let serverTimeValue = "";
      try {
        const timeResponse = await fetch(resolvedServerTimePath, {
          cache: "no-store",
          credentials: "same-origin"
        });
        if (timeResponse.ok) serverTimeValue = await timeResponse.text();
      } catch {
        // 서버 시각 조회 실패 시 로컬 시각으로 대체한다.
      }
      return {
        nonceOk: nonceResponse.ok,
        nonceValue,
        serverTimeValue,
        outputEncoding
      };
    },
    { noncePath: HYUNDAI_NONCE_PATH, serverTimePath: HYUNDAI_SERVER_TIME_PATH }
  );
  if (!delfinoMeta.nonceOk) throw new Error("현대카드 nonce를 받지 못했습니다.");
  const nonce = delfinoMeta.nonceValue.trim();
  const content = buildHyundaiDelfinoContent(nonce);
  const signingTimeSeconds = parseHyundaiDelfinoServerTime(delfinoMeta.serverTimeValue);
  const privateKey = decryptNpkiKey(
    Buffer.from(certificate.signPriKey, "base64"),
    certificate.password
  );
  if (!privateKey.vidRandom) {
    throw new Error("공동인증서에 VID 난수가 없습니다.");
  }
  const signDataBase64 = createDelfinoPkcs7SignedData({
    keyObject: privateKey.keyObject,
    signCertDer: Buffer.from(certificate.signCertDer, "base64"),
    content,
    signingTimeSeconds
  });
  const signData = encodeHyundaiDelfinoField(signDataBase64, delfinoMeta.outputEncoding);
  const vidRandom = encodeHyundaiDelfinoField(privateKey.vidRandom, delfinoMeta.outputEncoding);

  // Delfino 서명 창 대신 서명값을 돌려준다. 제출은 한 번만 허용한다.
  await page.evaluate(
    ({ signed, random, nonceValue, expectedData }) => {
      const runtime = window as typeof window & {
        Delfino?: Record<string, unknown>;
        __otCert?: { invoked: boolean; submitted: boolean; error: string };
      };
      const delfino = runtime.Delfino;
      if (!delfino) throw new Error("현대카드 인증서 실행 환경이 없습니다.");
      const state = { invoked: false, submitted: false, error: "" };
      runtime.__otCert = state;
      delfino.setModule = (): void => {};
      delfino.login = (...args: unknown[]): void => {
        if (state.invoked || state.submitted) {
          state.error = "duplicate";
          return;
        }
        state.invoked = true;
        if (args[0] !== expectedData) {
          state.error = "unexpected-data";
          return;
        }
        const callback = [...args].reverse().find((value) => typeof value === "function") as
          | ((result: Record<string, unknown>) => void)
          | undefined;
        if (!callback) {
          state.error = "no-callback";
          return;
        }
        state.submitted = true;
        queueMicrotask(() => callback({
          status: 1,
          signData: signed,
          vidRandom: random,
          delfinoNonce: nonceValue,
          certStore: "LOCAL_DISK:",
          message: ""
        }));
      };
    },
    { signed: signData, random: vidRandom, nonceValue: nonce, expectedData: HYUNDAI_CERT_LOGIN_DATA }
  );
  return { signData, vidRandom };
}

export interface HyundaiCertificateSubmission {
  /** native: 사이트의 인증서 로그인 버튼 흐름, direct: 버튼이 반응하지 않아 같은 필드를 직접 채워 제출 */
  path: "native" | "direct";
}

/**
 * 인증서 로그인 양식을 한 번만 제출한다. 제출 뒤의 세션 판정은 호출한 쪽이 한다.
 * 서명은 "login=certLogin" 원문에만 만든다 — 페이지가 다른 원문을 요구하면 서명하지 않고 실패한다.
 */
export async function submitHyundaiCertificateLogin(input: {
  page: Page;
  certificate: HyundaiCertificate;
}): Promise<HyundaiCertificateSubmission> {
  const { page, certificate } = input;
  await page.waitForFunction(
    `Boolean(window.Delfino && typeof window.Delfino.login === "function" &&
      typeof window.changeMethod === "function" && typeof window.$ === "function" &&
      document.querySelector("#form1") && document.querySelector("#loginCertChkBtn"))`,
    undefined,
    { timeout: 30_000 }
  );
  // 화면을 사용자가 고르는 것과 같은 '인증서 → 공동인증서' 탭으로 바꾼다.
  await page.evaluate(`(() => {
    const runtime = window;
    runtime.changeMethod("#loginMethod4", runtime.$("#tab4"));
    if (typeof runtime.changeCerti === "function") {
      runtime.changeCerti("#jointCerti", runtime.$("#tabsub1"));
    }
    const certDiv = document.querySelector("#loginCertDiv");
    if (certDiv) certDiv.value = "G3";
  })()`);

  const { signData, vidRandom } = await installHyundaiDelfinoSigner(page, certificate);

  // 사이트 콜백은 버튼 클릭과 같은 작업 안에서 #form1 을 제출해 페이지가 곧바로 바뀐다.
  // 그래서 제출 여부는 페이지 상태가 아니라 로그인 처리 POST 요청으로 판정한다.
  const nativeSubmit = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === HYUNDAI_CERT_LOGIN_PROCESS_PATH,
    { timeout: 5_000 }
  ).then(() => true, () => false);
  await page.evaluate(`(() => { window.$("#loginCertChkBtn").trigger("click"); })()`);
  if (await nativeSubmit) return { path: "native" };
  const nativeState = await page.evaluate(() => {
    const state = (window as typeof window & {
      __otCert?: { invoked: boolean; submitted: boolean; error: string };
    }).__otCert;
    return state ? { ...state } : null;
  }).catch(() => null);
  if (!nativeState) {
    throw new Error("현대카드 로그인 화면이 바뀌어 제출 여부를 확인하지 못했습니다.");
  }
  if (nativeState.error) {
    throw new Error(`현대카드 인증서 로그인을 제출하지 못했습니다 (${nativeState.error}).`);
  }
  if (nativeState.invoked || nativeState.submitted) {
    throw new Error("현대카드 인증서 로그인을 호출했지만 로그인 요청이 없었습니다.");
  }

  // 버튼 흐름이 반응하지 않으면 사이트 콜백이 하는 일을 그대로 한다:
  // ofrcAuthYn=Y, signed_msg·vid_msg 추가, defaultTab=D, lgonAuthMns=4, #form1 제출.
  await page.evaluate(
    ({ signed, random, action }) => {
      const runtime = window as typeof window & {
        __otCert?: { invoked: boolean; submitted: boolean; error: string };
      };
      const state = runtime.__otCert;
      if (!state || state.invoked || state.submitted) {
        throw new Error("현대카드 인증서 로그인 상태가 맞지 않습니다.");
      }
      state.invoked = true;
      state.submitted = true;
      const form = document.querySelector<HTMLFormElement>("#form1");
      if (!form) throw new Error("현대카드 로그인 양식을 찾지 못했습니다.");
      const setValue = (name: string, value: string): void => {
        const field = form.querySelector<HTMLInputElement>(`[name="${name}"]`);
        if (field) field.value = value;
      };
      setValue("ofrcAuthYn", "Y");
      setValue("defaultTab", "D");
      setValue("lgonAuthMns", "4");
      for (const [name, value] of [["signed_msg", signed], ["vid_msg", random]] as const) {
        form.querySelectorAll(`#${name}`).forEach((node) => node.remove());
        const field = document.createElement("input");
        field.type = "hidden";
        field.id = name;
        field.name = name;
        field.value = value;
        form.appendChild(field);
      }
      form.setAttribute("action", action);
      form.submit();
    },
    { signed: signData, random: vidRandom, action: HYUNDAI_CERT_LOGIN_PROCESS_PATH }
  );
  return { path: "direct" };
}
