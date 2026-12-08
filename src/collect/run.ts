// 기업은행과 현대카드 수집 한 번. 기관마다 로그인은 한 번만 하고, 겹치는 실행은 건너뛴다.
import { constants, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { collectIbkPersonalOpenbank } from "../connectors/ibk-openbank/collect.ts";
import type { IbkPersonalOpenbankSecrets } from "../connectors/ibk-openbank/types.ts";
import * as boards from "../core/boards.ts";
import { DATA_DIR, newId, now, run } from "../core/db.ts";
import { snapshotNetworth } from "../core/ledger.ts";
import { collectHyundaiCard } from "./card.ts";
import { importIbkCollection } from "./import-ibk.ts";

export const COLLECT_INTERVAL_MS = 3 * 60 * 60 * 1000;
const homeDir = join(homedir(), ".open-toss");
const certDir = join(homeDir, "ibk-npki");
const passwordPath = join(homeDir, "ibk-cert.json");
const lockDir = join(homeDir, "ibk-collect.lock");
const statusPath = join(DATA_DIR, "collect-status.json");

export type CollectState = "idle" | "running" | "ok" | "error";
export type CollectStatus = {
  state: CollectState;
  configured: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  summary: string | null;
  error: string | null;
  nextAt: string | null;
};
type StoredStatus = Omit<CollectStatus, "configured" | "nextAt">;

const passwordSchema = z.object({ password: z.string().min(1) }).strict();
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

export function ibkConfigured(): boolean {
  if (process.env.OPEN_TOSS_IBK_SIGN_CERT_DER && process.env.OPEN_TOSS_IBK_SIGN_PRI_KEY && process.env.OPEN_TOSS_IBK_CERT_PASSWORD) return true;
  return existsSync(join(certDir, "signCert.der")) && existsSync(join(certDir, "signPri.key")) && existsSync(passwordPath);
}

export function collectStatus(): CollectStatus {
  const configured = ibkConfigured();
  const base = memory.finishedAt ? Date.parse(memory.finishedAt) : null;
  const scheduled = process.env.OPEN_TOSS_DEMO === "1" || process.env.OPEN_TOSS_COLLECT === "off";
  return {
    ...memory,
    state: inflight ? "running" : memory.state,
    configured,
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

async function readPrivate(path: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) {
      throw new Error("인증서 파일은 소유자만 읽을 수 있어야 합니다.");
    }
    return await file.readFile();
  } finally {
    await file.close();
  }
}

async function loadSecrets(): Promise<IbkPersonalOpenbankSecrets> {
  const fromEnv = process.env.OPEN_TOSS_IBK_SIGN_CERT_DER || process.env.OPEN_TOSS_IBK_SIGN_PRI_KEY || process.env.OPEN_TOSS_IBK_CERT_PASSWORD;
  if (fromEnv) {
    return {
      OPEN_TOSS_IBK_SIGN_CERT_DER: process.env.OPEN_TOSS_IBK_SIGN_CERT_DER,
      OPEN_TOSS_IBK_SIGN_PRI_KEY: process.env.OPEN_TOSS_IBK_SIGN_PRI_KEY,
      OPEN_TOSS_IBK_CERT_PASSWORD: process.env.OPEN_TOSS_IBK_CERT_PASSWORD,
    };
  }
  const [cert, key, passwordFile] = await Promise.all([
    readPrivate(join(certDir, "signCert.der")),
    readPrivate(join(certDir, "signPri.key")),
    readPrivate(passwordPath),
  ]);
  let password: string;
  try { password = passwordSchema.parse(JSON.parse(passwordFile.toString("utf8"))).password; }
  catch { throw new Error("ibk-cert.json의 내용과 권한을 확인하세요."); }
  return {
    OPEN_TOSS_IBK_SIGN_CERT_DER: cert.toString("base64"),
    OPEN_TOSS_IBK_SIGN_PRI_KEY: key.toString("base64"),
    OPEN_TOSS_IBK_CERT_PASSWORD: password,
  };
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function acquireLock(): Promise<boolean> {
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
    if (!input.check && !ibkConfigured()) throw new Error("공동인증서 파일을 확인하세요.");
    const secrets = input.check ? {} : await loadSecrets();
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
