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
import { notifyCollected, onCollected } from "./hooks.ts";
import { importIbkCollection } from "./import-ibk.ts";
import { runSteps } from "./steps.ts";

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
/** 수집이 끝나 새 거래가 들어왔을 때 할 일(자동 분류 등)을 붙인다. 파일 가져오기도 같은 자리를 쓴다. */
export { onCollected };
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
    // 기관마다 따로 돈다. 하나가 실패해도 나머지는 수집하고, 실패한 기관은 이 실행에서 다시 로그인하지 않는다.
    const outcome = await runSteps([
      {
        name: "기업은행",
        run: async () => {
          const result = await collectIbkPersonalOpenbank({
            from: input.from, to: input.to, confirmLockoutRisk: !input.check, dryRun: !!input.check, headless,
          }, secrets);
          if (result.dryRun) {
            const inspection = result.inspection;
            const ready = !!inspection?.loginPage && !!inspection.certificateLoginFunction && !!inspection.delfinoLoginFunction && !!inspection.nonceEndpoint;
            if (!ready) throw new Error("기업은행 로그인 화면 구조를 확인하지 못했습니다.");
            return { summary: "기업은행 로그인 화면 확인", inserted: 0, saved: false };
          }
          const collection = result.collection;
          if (!collection) throw new Error("수집 결과가 없습니다.");
          const imported = importIbkCollection(collection);
          return {
            summary: `기업은행 수집 · 계좌 ${imported.accounts} · 신규 ${imported.inserted}건 · 중복 ${imported.duplicates}건`,
            inserted: imported.inserted, saved: true,
          };
        },
      },
      {
        name: "현대카드",
        run: async () => {
          const card = await collectHyundaiCard({ check: !!input.check, from: input.from, to: input.to, headless, secrets });
          return { summary: card.summary, inserted: card.inserted, saved: !input.check };
        },
      },
    ], publicError);
    const finishedAt = new Date().toISOString();
    if (outcome.savedAny) {
      snapshotNetworth();
      boards.checkinGoals();
      boards.evaluateAlerts();
      run("INSERT INTO sync_run (id, finished_at, summary) VALUES (?, ?, ?)", newId("sync"), now(), outcome.summary);
      notifyCollected({ inserted: outcome.inserted, finishedAt });
    }
    // 모두 실패했으면 지난 요약을 남겨 두고, 하나라도 됐으면 이번 결과를 보인다.
    const summary = outcome.succeeded.length ? outcome.summary : previous.summary;
    const error = outcome.failed.length ? outcome.failed.map((f) => `${f.name}: ${f.error}`).join(" / ").slice(0, 400) : null;
    persist({ state: error ? "error" : "ok", startedAt, finishedAt, summary, error });
    return finishedStatus();
  } catch (error) {
    persist({ state: "error", startedAt, finishedAt: new Date().toISOString(), summary: previous.summary, error: publicError(error) });
    return finishedStatus();
  } finally {
    inflight = false;
    if (locked) await rm(lockDir, { recursive: true, force: true }).catch(() => {});
  }
}
