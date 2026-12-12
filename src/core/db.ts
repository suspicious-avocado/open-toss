// SQLite 저장소. 모든 금액은 원(KRW) 정수, 출금은 음수·입금은 양수.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { SEED_CATEGORIES } from "./categories.ts";

export const DATA_DIR = resolve(process.env.OPEN_TOSS_DATA ?? "./data/main");
mkdirSync(DATA_DIR, { recursive: true });
export const DB_PATH = join(DATA_DIR, "open-toss.db");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY, institution TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
  number_tail TEXT, balance INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS category (
  id TEXT PRIMARY KEY, parent_id TEXT REFERENCES category(id), name TEXT NOT NULL,
  kind TEXT NOT NULL, description TEXT, is_seed INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS txn (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES account(id),
  occurred_at TEXT NOT NULL, amount INTEGER NOT NULL, description TEXT NOT NULL,
  counterparty TEXT, balance_after INTEGER,
  category_id TEXT NOT NULL DEFAULT 'pending' REFERENCES category(id),
  category_source TEXT NOT NULL DEFAULT 'pending',
  memo TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS txn_occurred ON txn(occurred_at);
CREATE INDEX IF NOT EXISTS txn_category ON txn(category_id);
CREATE TABLE IF NOT EXISTS classification (
  txn_id TEXT PRIMARY KEY REFERENCES txn(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL, category_id TEXT, previous_category_id TEXT,
  probability REAL, basis TEXT, candidates TEXT, classifier TEXT, input_hash TEXT, classified_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS holding (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES account(id), symbol TEXT, name TEXT NOT NULL,
  quantity REAL NOT NULL, avg_price REAL, current_price REAL, value INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'KRW', updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS loan (
  id TEXT PRIMARY KEY, institution TEXT, name TEXT NOT NULL, balance INTEGER NOT NULL,
  rate REAL, monthly_payment INTEGER, updated_at TEXT NOT NULL
);
-- 사용자가 직접 적어 두는 자산 (집·보증금, 자동차, 그 밖의 것). 순자산에 더한다.
CREATE TABLE IF NOT EXISTS asset (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, value INTEGER NOT NULL,
  tenure TEXT, memo TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS networth_snapshot (
  as_of TEXT PRIMARY KEY, cash INTEGER NOT NULL, investments INTEGER NOT NULL, liabilities INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS profile_fact (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'user', updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS goal (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, target_amount INTEGER NOT NULL, target_date TEXT NOT NULL,
  monthly_saving INTEGER, status TEXT NOT NULL DEFAULT 'active', plan TEXT NOT NULL DEFAULT '[]',
  note TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS goal_checkin (
  goal_id TEXT NOT NULL REFERENCES goal(id) ON DELETE CASCADE, month TEXT NOT NULL,
  networth INTEGER NOT NULL, saved INTEGER NOT NULL, note TEXT, PRIMARY KEY (goal_id, month)
);
CREATE TABLE IF NOT EXISTS dashboard (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, widgets TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS alert (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, sql TEXT NOT NULL, op TEXT NOT NULL, threshold REAL NOT NULL,
  message TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, last_value REAL, last_state INTEGER NOT NULL DEFAULT 0,
  last_checked_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY, alert_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS approval (
  id TEXT PRIMARY KEY, session_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, details TEXT NOT NULL,
  amount INTEGER, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL,
  decided_at TEXT, expires_at TEXT, finished_at TEXT, result TEXT
);
CREATE TABLE IF NOT EXISTS chat_session (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, engine TEXT NOT NULL, engine_session_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_message (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES chat_session(id) ON DELETE CASCADE,
  role TEXT NOT NULL, parts TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_run (
  id TEXT PRIMARY KEY, finished_at TEXT NOT NULL, summary TEXT NOT NULL
);
-- 에이전트 실행 기록. 채팅의 한 차례 답변도, 사용자 없이 도는 백그라운드 작업도 한 줄씩 남는다.
-- 실행을 시작하기 전에 먼저 적어 두므로, 서버가 꺼져도 무엇이 끊겼는지 알 수 있다.
CREATE TABLE IF NOT EXISTS agent_run (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, job TEXT, trigger TEXT NOT NULL, trigger_key TEXT,
  session_id TEXT, engine TEXT, status TEXT NOT NULL, title TEXT NOT NULL,
  parts TEXT, summary TEXT, error TEXT, error_code TEXT,
  tool_calls INTEGER NOT NULL DEFAULT 0, turns INTEGER, input_tokens INTEGER, output_tokens INTEGER,
  created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
);
CREATE INDEX IF NOT EXISTS agent_run_recent ON agent_run (created_at DESC);
-- 답하는 중에 들어온 메시지. 앞의 답이 끝나면 차례대로 보낸다.
CREATE TABLE IF NOT EXISTS chat_queue (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES chat_session(id) ON DELETE CASCADE,
  client_id TEXT, display TEXT NOT NULL, prompt TEXT NOT NULL, engine TEXT, created_at TEXT NOT NULL
);
-- 채팅에 첨부한 파일의 목록. 파일 자체는 데이터 폴더의 uploads 아래에 둔다.
CREATE TABLE IF NOT EXISTS upload (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, created_at TEXT NOT NULL
);
-- 사용자가 정해 둔 주기로 에이전트가 알아서 하는 일 (예: 매주 월요일 지난주 소비 요약).
CREATE TABLE IF NOT EXISTS routine (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, prompt TEXT NOT NULL,
  cadence TEXT NOT NULL, hour INTEGER NOT NULL, weekday INTEGER, month_day INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1, next_run_at TEXT NOT NULL, last_run_at TEXT, created_at TEXT NOT NULL
);

-- 분석용 뷰: 에이전트의 SQL과 대시보드 위젯이 이 뷰를 기준으로 쓴다.
DROP VIEW IF EXISTS v_txn;
CREATE VIEW v_txn AS
SELECT t.id, t.occurred_at, substr(t.occurred_at, 1, 10) AS date, substr(t.occurred_at, 1, 7) AS month,
       t.amount, CASE WHEN t.amount < 0 THEN -t.amount ELSE 0 END AS spend,
       CASE WHEN t.amount > 0 THEN t.amount ELSE 0 END AS income_amount,
       t.description, t.counterparty, t.balance_after, t.memo,
       t.account_id, a.name AS account, a.kind AS account_kind,
       c.id AS category_id, c.name AS category, c.kind AS category_kind,
       COALESCE(p.name, c.name) AS category_group, t.category_source
FROM txn t JOIN account a ON a.id = t.account_id
JOIN category c ON c.id = t.category_id LEFT JOIN category p ON p.id = c.parent_id;
DROP VIEW IF EXISTS v_spending;
CREATE VIEW v_spending AS
SELECT * FROM v_txn WHERE amount < 0 AND category_kind IN ('expense', 'pending');
DROP VIEW IF EXISTS v_networth;
CREATE VIEW v_networth AS
SELECT (SELECT COALESCE(SUM(balance), 0) FROM account WHERE kind IN ('bank', 'savings')) AS cash,
       (SELECT COALESCE(SUM(value), 0) FROM holding)
         + (SELECT COALESCE(SUM(balance), 0) FROM account WHERE kind = 'securities') AS investments,
       (SELECT COALESCE(SUM(balance), 0) FROM loan) AS liabilities,
       (SELECT COALESCE(SUM(value), 0) FROM asset) AS property;
`;

export const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
db.exec(SCHEMA);
// 나중에 더한 열. 이미 있으면 그대로 둔다.
function addColumn(table: string, column: string, definition: string) {
  const has = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
  if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumn("chat_session", "unread", "INTEGER NOT NULL DEFAULT 0");
addColumn("networth_snapshot", "property", "INTEGER NOT NULL DEFAULT 0");
addColumn("chat_message", "client_id", "TEXT");
addColumn("chat_queue", "attachments", "TEXT");
// 미니앱: 대시보드에 입력값·원장 값·아이콘(meta)과 사용자가 정한 입력값(state)을 더한다.
addColumn("dashboard", "meta", "TEXT");
addColumn("dashboard", "state", "TEXT");

const seed = db.prepare(
  "INSERT OR IGNORE INTO category (id, parent_id, name, kind, description, is_seed, sort) VALUES (?, ?, ?, ?, ?, 1, ?)",
);
SEED_CATEGORIES.forEach((c, i) => seed.run(c.id, c.parentId, c.name, c.kind, c.description ?? null, i));

// 에이전트 SQL·대시보드·알림 전용 읽기 전용 연결. 쓰기 문장은 엔진 수준에서 거부된다.
const ro = new DatabaseSync(DB_PATH, { readOnly: true });

type Param = string | number | null;
export const all = <T = Record<string, unknown>>(sql: string, ...p: Param[]) => db.prepare(sql).all(...p) as T[];
export const get = <T = Record<string, unknown>>(sql: string, ...p: Param[]) => db.prepare(sql).get(...p) as T | undefined;
export const run = (sql: string, ...p: Param[]) => db.prepare(sql).run(...p);
export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

export function tx<T>(fn: () => T): T {
  db.exec("SAVEPOINT ledger_write");
  try {
    const out = fn();
    db.exec("RELEASE ledger_write");
    return out;
  } catch (e) {
    db.exec("ROLLBACK TO ledger_write; RELEASE ledger_write");
    throw e;
  }
}

/** 읽기 전용 SELECT 한 문장만 실행한다. 행 수를 제한한다. */
export function readQuery(sql: string, limit = 500): Record<string, unknown>[] {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  if (!/^(select|with)\b/i.test(trimmed)) throw new Error("SELECT 또는 WITH로 시작하는 조회 문장만 실행할 수 있습니다.");
  if (trimmed.includes(";")) throw new Error("한 번에 한 문장만 실행할 수 있습니다.");
  const stmt = ro.prepare(trimmed);
  const rows: Record<string, unknown>[] = [];
  for (const row of stmt.iterate()) {
    rows.push(row as Record<string, unknown>);
    if (rows.length >= limit) break;
  }
  return rows;
}

export const SCHEMA_DOC = `
## open-toss 온톨로지 (SQLite)
금액은 모두 원(KRW) 정수. txn.amount는 출금 음수 / 입금 양수. 날짜는 한국 시각 'YYYY-MM-DD HH:MM' 문자열.

엔티티와 관계
- account(id, institution, kind[bank|savings|securities|card|loan|other], name, number_tail, balance, updated_at) — card는 승인 내역(잔액 0, 현금 제외). 현금은 bank·savings만
- txn(id, account_id→account, occurred_at, amount, description, counterparty, balance_after, category_id→category, category_source[pending|rule|agent|user], memo)
- category(id, parent_id→category, name, kind[expense|income|transfer|pending]) — transfer는 손익 제외(본인 이체·저축·카드대금)
- classification(txn_id→txn, outcome, category_id, probability, basis, candidates) — 자동 분류 판정 이력
- holding(id, account_id→account, symbol, name, quantity, avg_price, current_price, value, currency)
- loan(id, institution, name, balance, rate, monthly_payment)
- asset(id, kind[real_estate|car|other], name, value, tenure[own|jeonse|monthly], memo) — 사용자가 직접 적은 자산. 집은 시세, 전세·월세는 돌려받을 보증금
- networth_snapshot(as_of, cash, investments, liabilities, property) — 수집 시점마다 1행
- profile_fact(key, value, source) — 나이·직업·월소득 등 사용자 정보
- goal(id, title, target_amount, target_date, monthly_saving, status, plan JSON) / goal_checkin(goal_id, month, networth, saved)
- dashboard, alert, notification, approval
- routine(id, title, prompt, cadence[daily|weekly|monthly], hour, weekday, month_day, enabled, next_run_at) — 주기적으로 도는 에이전트 작업
- agent_run(id, kind[chat|job], job, status, title, summary, tool_calls, created_at, finished_at) — 에이전트 실행 기록

분석용 뷰 (가급적 이 뷰를 쓴다)
- v_txn: id, occurred_at, date, month('YYYY-MM'), amount, spend(출금 양수), income_amount, description, counterparty, account_id, account, account_kind, category_id, category, category_kind, category_group(상위 분류명), category_source
- v_spending: v_txn 중 실제 소비만 (출금이면서 expense/pending). 소비 분석은 반드시 이 뷰로.
- v_networth: cash, investments, liabilities, property (현재 시점 1행). 순자산 = cash + investments + property - liabilities
`;
