// 기업은행과 현대카드 수집 한 번. 기관마다 로그인은 한 번만 하고, 겹치는 실행은 건너뛴다.
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { collectIbkPersonalOpenbank } from "../connectors/ibk-openbank/collect.ts";
import * as boards from "../core/boards.ts";
import { DATA_DIR, newId, now, run } from "../core/db.ts";
import { snapshotNetworth } from "../core/ledger.ts";
import { collectHyundaiCard } from "./card.ts";
import { credentialStatus, loadIbkSecrets, openTossHome, type CredentialStatus, type PasswordSource } from "./credentials.ts";
import { importIbkCollection } from "./import-ibk.ts";

export const COLLECT_INTERVAL_MS = 3 * 60 * 60 * 1000;
const homeDir = openTossHome();
const lockDir = join(homeDir, "ibk-collect.lock");
const statusPath = join(DATA_DIR, "collect-status.json");

export type CollectState = "idle" | "running" | "ok" | "error";
export type CollectStatus = {
  state: CollectState;
  configured: boolean;
  /** 인증서 비밀번호를 읽는 곳. "file"이면 아직 평문 파일(ibk-cert.json)에 있다. */
  passwordSource: PasswordSource | null;
  startedAt: string | null;
  finishedAt: string | null;
  summary: string | null;
  error: string | null;
  nextAt: string | null;
};
type StoredStatus = Omit<CollectStatus, "configured" | "passwordSource" | "nextAt">;

let inflight = false;
type Collected = { inserted: number; finishedAt: string };
const collectedHooks: ((done: Collected) => void)[] = [];
/** 수집이 끝나 새 거래가 들어왔을 때 할 일(자동 분류 등)을 붙인다. */
export const onCollected = (hook: (done: Collected) => void) => { collectedHooks.push(hook); };
let memory: StoredStatus = readStored();

function readStored(): StoredStatus {
  const empty: StoredStatus = { state: "idle", startedAt: null, finishedAt: null, summary: null, error: null };
  try {
    const saved = JSON.parse(readFileSync(statusPath, "utf8")) as Partial<StoredStatus>;
    return { ...empty, ...saved, state: saved.state === "running" ? "idle" : (saved.state ?? "idle") };
  } catch {
    return empty;
  }
}

function persist(next: StoredStatus) {
  memory = next;
  try { writeFileSync(statusPath, JSON.stringify(next), { mode: 0o600 }); } catch { /* 다음 기록에서 다시 */ }
}

// 비밀 저장소를 확인하려면 명령을 띄워야 한다. 화면이 상태를 물을 때마다 띄우지 않도록 결과를 잠시 기억한다.
const CREDENTIAL_TTL_MS = 60_000;
let credential: CredentialStatus = { configured: false, passwordSource: null };
let credentialAt = 0;
let credentialCheck: Promise<CredentialStatus> | null = null;

/** 인증서와 비밀번호가 준비됐는지 지금 다시 확인한다. */
export function refreshCredentialStatus(): Promise<CredentialStatus> {
  credentialCheck ??= credentialStatus()
    .catch((): CredentialStatus => ({ configured: false, passwordSource: null }))
    .then((next) => { credential = next; credentialAt = Date.now(); return next; })
    .finally(() => { credentialCheck = null; });
  return credentialCheck;
}

/** 마지막으로 확인한 결과. 오래됐으면 뒤에서 다시 확인해 다음 물음에 반영한다. */
export function ibkConfigured(): boolean {
  if (Date.now() - credentialAt > CREDENTIAL_TTL_MS) void refreshCredentialStatus();
  return credential.configured;
}

export function collectStatus(): CollectStatus {
  const configured = ibkConfigured();
  const base = memory.finishedAt ? Date.parse(memory.finishedAt) : null;
  const scheduled = process.env.OPEN_TOSS_DEMO === "1" || process.env.OPEN_TOSS_COLLECT === "off";
  return {
    ...memory,
    state: inflight ? "running" : memory.state,
    configured,
    passwordSource: credential.passwordSource,
    nextAt: !configured || scheduled || base == null || Number.isNaN(base) ? null : new Date(base + COLLECT_INTERVAL_MS).toISOString(),
  };
}

// 실행이 끝난 뒤의 상태. finally 전에 돌려줘도 진행 중으로 보이지 않게 한다.
function finishedStatus(): CollectStatus {
  return { ...collectStatus(), state: memory.state };
}

function publicError(error: unknown): string {
  const message = error instanceof Error ? error.message : "수집에 실패했습니다.";
  return message.replace(/\d[\d\s-]{5,}\d/g, "****").slice(0, 300);
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function acquireLock(): Promise<boolean> {
  await mkdir(homeDir, { recursive: true, mode: 0o700 });
  try {
    await mkdir(lockDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const pid = Number(await readFile(join(lockDir, "pid"), "utf8").catch(() => ""));
    if (pid && alive(pid)) return false;
    await rm(lockDir, { recursive: true, force: true });
    await mkdir(lockDir);
  }
  await writeFile(join(lockDir, "pid"), String(process.pid), { mode: 0o600 });
  return true;
}

export async function runIbkCollect(input: {
  trigger: "schedule" | "manual" | "cli";
  check?: boolean;
  from?: string;
  to?: string;
}): Promise<CollectStatus> {
  if (inflight) return collectStatus();
  inflight = true;
  const previous = memory;
  const startedAt = new Date().toISOString();
  persist({ ...previous, state: "running", startedAt, error: null });
  let locked = false;
  let bankSaved = false;
  let cardDone = false;
  let summary: string | null = previous.summary;
  let inserted = 0;
  const notify = (finishedAt: string) => {
    for (const hook of collectedHooks) { try { hook({ inserted, finishedAt }); } catch { /* 뒤처리 실패가 수집 결과를 바꾸지 않게 */ } }
  };
  try {
    locked = await acquireLock();
    if (!locked) {
      persist(previous);
      return { ...collectStatus(), state: "running" };
    }
    // 방금 저장한 비밀번호도 바로 쓰도록, 기억해 둔 결과가 아니라 지금 상태를 본다.
    if (!input.check && !(await refreshCredentialStatus()).configured) throw new Error("공동인증서 파일과 비밀번호를 확인하세요.");
    const secrets = input.check ? {} : await loadIbkSecrets();
    const headless = process.env.OPEN_TOSS_IBK_HEADED === "1" ? false : true;
    const result = await collectIbkPersonalOpenbank({
      from: input.from, to: input.to, confirmLockoutRisk: !input.check, dryRun: !!input.check, headless,
    }, secrets);
    if (result.dryRun) {
      const inspection = result.inspection;
      const ready = !!inspection?.loginPage && !!inspection.certificateLoginFunction && !!inspection.delfinoLoginFunction && !!inspection.nonceEndpoint;
      if (!ready) throw new Error("기업은행 로그인 화면 구조를 확인하지 못했습니다.");
      summary = "기업은행 로그인 화면 확인";
    } else {
      const collection = result.collection;
      if (!collection) throw new Error("수집 결과가 없습니다.");
      const imported = importIbkCollection(collection);
      inserted = imported.inserted;
      bankSaved = true;
      summary = `기업은행 수집 · 계좌 ${imported.accounts} · 신규 ${imported.inserted}건 · 중복 ${imported.duplicates}건`;
      snapshotNetworth();
      boards.checkinGoals();
      boards.evaluateAlerts();
    }
    const card = await collectHyundaiCard({
      check: !!input.check, from: input.from, to: input.to, headless, secrets,
    });
    cardDone = true;
    summary = `${summary} · ${card.summary}`;
    inserted += card.inserted;
    const finishedAt = new Date().toISOString();
    if (!result.dryRun) {
      snapshotNetworth();
      boards.checkinGoals();
      boards.evaluateAlerts();
      run("INSERT INTO sync_run (id, finished_at, summary) VALUES (?, ?, ?)", newId("sync"), now(), summary);
      notify(finishedAt);
    }
    persist({ state: "ok", startedAt, finishedAt, summary, error: null });
    return finishedStatus();
  } catch (error) {
    const finishedAt = new Date().toISOString();
    const failedSummary = bankSaved && !cardDone && summary ? `${summary} · 현대카드 수집 실패` : previous.summary;
    persist({ state: "error", startedAt, finishedAt, summary: failedSummary, error: publicError(error) });
    if (bankSaved && !cardDone && inserted > 0) notify(finishedAt);
    return finishedStatus();
  } finally {
    inflight = false;
    if (locked) await rm(lockDir, { recursive: true, force: true }).catch(() => {});
  }
}
