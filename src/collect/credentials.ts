// 공동인증서 파일과 그 비밀번호를 찾는다.
// 비밀번호는 환경 변수 → 비밀 저장소 → 예전 평문 파일(~/.open-toss/ibk-cert.json) 순서로 본다.
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { IbkPersonalOpenbankSecrets } from "../connectors/ibk-openbank/types.ts";
import { readPrivate } from "../core/private-file.ts";
import { defaultSecretStore, readPasswordFile, type SecretBackend, type SecretStore } from "../core/secrets.ts";

/** 비밀 저장소에서 공동인증서 비밀번호를 가리키는 이름. */
export const CERT_SECRET = "ibk-cert";
/** 비밀번호를 어디서 읽는지. "file"이면 평문 파일이다. */
export type PasswordSource = "env" | SecretBackend;
export type CredentialStatus = { configured: boolean; passwordSource: PasswordSource | null };
export type CredentialDeps = {
  env?: Record<string, string | undefined>;
  /** ~/.open-toss 에 해당하는 폴더. */
  home?: string;
  store?: SecretStore;
  platform?: NodeJS.Platform;
};

export const openTossHome = () => join(homedir(), ".open-toss");

export function credentialPaths(home = openTossHome()) {
  const certDir = join(home, "ibk-npki");
  return { certDir, cert: join(certDir, "signCert.der"), key: join(certDir, "signPri.key"), legacyPassword: join(home, `${CERT_SECRET}.json`) };
}

function resolve(deps: CredentialDeps) {
  const home = deps.home ?? openTossHome();
  return {
    env: deps.env ?? process.env,
    paths: credentialPaths(home),
    store: deps.store ?? defaultSecretStore(),
    platform: deps.platform ?? process.platform,
  };
}

/** 수집에 필요한 것이 다 있는지, 비밀번호는 어디에 있는지. 값은 꺼내지 않는다. */
export async function credentialStatus(deps: CredentialDeps = {}): Promise<CredentialStatus> {
  const { env, paths, store } = resolve(deps);
  if (env.OPEN_TOSS_IBK_SIGN_CERT_DER && env.OPEN_TOSS_IBK_SIGN_PRI_KEY && env.OPEN_TOSS_IBK_CERT_PASSWORD) return { configured: true, passwordSource: "env" };
  const stored = await store.has(CERT_SECRET).catch(() => false);
  const passwordSource = stored ? store.backend : existsSync(paths.legacyPassword) ? "file" : null;
  return { configured: existsSync(paths.cert) && existsSync(paths.key) && passwordSource !== null, passwordSource };
}

async function readPassword(deps: CredentialDeps): Promise<string> {
  const { paths, store, platform } = resolve(deps);
  let storeError: unknown = null;
  try {
    const stored = await store.get(CERT_SECRET);
    if (stored !== null) return stored;
  } catch (error) {
    storeError = error;
  }
  // 저장소가 파일이면 위에서 이미 같은 파일을 읽었다.
  if (store.backend !== "file") {
    const legacy = await readPasswordFile(paths.legacyPassword, platform);
    if (legacy !== null) return legacy;
  }
  if (storeError) throw storeError;
  throw new Error("공동인증서 비밀번호가 없습니다. `npm run secret -- set ibk-cert`로 저장하세요.");
}

export async function loadIbkSecrets(deps: CredentialDeps = {}): Promise<IbkPersonalOpenbankSecrets> {
  const { env, paths, platform } = resolve(deps);
  if (env.OPEN_TOSS_IBK_SIGN_CERT_DER || env.OPEN_TOSS_IBK_SIGN_PRI_KEY || env.OPEN_TOSS_IBK_CERT_PASSWORD) {
    return {
      OPEN_TOSS_IBK_SIGN_CERT_DER: env.OPEN_TOSS_IBK_SIGN_CERT_DER,
      OPEN_TOSS_IBK_SIGN_PRI_KEY: env.OPEN_TOSS_IBK_SIGN_PRI_KEY,
      OPEN_TOSS_IBK_CERT_PASSWORD: env.OPEN_TOSS_IBK_CERT_PASSWORD,
    };
  }
  const [cert, key, password] = await Promise.all([readPrivate(paths.cert, platform), readPrivate(paths.key, platform), readPassword(deps)]);
  return {
    OPEN_TOSS_IBK_SIGN_CERT_DER: cert.toString("base64"),
    OPEN_TOSS_IBK_SIGN_PRI_KEY: key.toString("base64"),
    OPEN_TOSS_IBK_CERT_PASSWORD: password,
  };
}

export type MigrateResult = "moved" | "no-file" | "no-store";

/**
 * 예전 평문 파일의 비밀번호를 비밀 저장소로 옮긴다.
 * 저장소에서 같은 값을 다시 읽은 뒤에만 파일을 지운다. 중간에 실패하면 파일은 그대로 남는다.
 */
export async function migrateLegacyPassword(deps: CredentialDeps = {}): Promise<MigrateResult> {
  const { paths, store, platform } = resolve(deps);
  // 저장소가 파일뿐이면 옮길 곳이 그 파일 자신이다.
  if (store.backend === "file") return "no-store";
  const password = await readPasswordFile(paths.legacyPassword, platform);
  if (password === null) return "no-file";
  await store.set(CERT_SECRET, password);
  if ((await store.get(CERT_SECRET)) !== password) throw new Error("저장한 값을 다시 읽지 못해 파일을 그대로 두었습니다.");
  await rm(paths.legacyPassword);
  return "moved";
}
