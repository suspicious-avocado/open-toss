// 계좌·거래·보유종목 적재와 조회, 분류 적용.
import { createHash } from "node:crypto";
import { all, get, run, tx, now } from "./db.ts";
import { listAssets } from "./assets.ts";
import type { Category } from "./categories.ts";
import { findInsights, type InsightReport, type InsightTxn } from "./insights.ts";
import {
  buildCandidates, decide, inputHash, normalizeDescription, sanitizeText,
  type Choice, type PendingTxn,
} from "./classify-compute.ts";

const slug = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

export type AccountInput = { institution?: string; kind: "bank" | "savings" | "securities" | "card" | "loan" | "other"; name: string; numberTail?: string; balance: number };
export function accountKey(institution: string, name: string, numberTail?: string) {
  return `acc_${slug(`${institution}|${name}|${numberTail ?? ""}`)}`;
}
export function upsertAccounts(items: AccountInput[]) {
  return tx(() =>
    items.map((a) => {
      const institution = a.institution ?? "기타";
      const id = accountKey(institution, a.name, a.numberTail);
      run(
        `INSERT INTO account (id, institution, kind, name, number_tail, balance, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET balance = excluded.balance, kind = excluded.kind, updated_at = excluded.updated_at`,
        id, institution, a.kind, a.name, a.numberTail ?? null, Math.round(a.balance), now(),
      );
      return { id, name: a.name };
    }),
  );
}

export type TxnInput = { occurredAt: string; amount: number; description: string; counterparty?: string; balanceAfter?: number };
/** 같은 계좌·시각·금액·적요(·잔액)의 거래는 한 번만 적재한다. 사용자가 확정한 같은 적요가 있으면 그 분류를 따른다. */
export function upsertTransactions(accountId: string, items: TxnInput[]) {
  if (!get("SELECT 1 FROM account WHERE id = ?", accountId)) throw new Error(`계좌를 찾을 수 없습니다: ${accountId}`);
  const rules = confirmedRules();
  let inserted = 0;
  tx(() => {
    for (const t of items) {
      const occurredAt = normalizeDateTime(t.occurredAt);
      const amount = Math.round(t.amount);
      const id = `txn_${slug([accountId, occurredAt, amount, t.description, t.balanceAfter ?? ""].join("|"))}`;
      const rule = rules.get(normalizeDescription(t.description));
      const res = run(
        `INSERT OR IGNORE INTO txn (id, account_id, occurred_at, amount, description, counterparty, balance_after, category_id, category_source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, accountId, occurredAt, amount, t.description.trim(), t.counterparty ?? null,
        t.balanceAfter == null ? null : Math.round(t.balanceAfter), rule ?? "pending", rule ? "rule" : "pending", now(),
      );
      inserted += Number(res.changes);
    }
  });
  return { received: items.length, inserted, duplicates: items.length - inserted };
}

export function normalizeDateTime(s: string): string {
  const m = s.trim().match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2}))?/);
  if (!m) throw new Error(`날짜를 해석할 수 없습니다: "${s}" (YYYY-MM-DD HH:MM 형식으로 주세요)`);
  const p = (v: string) => v.padStart(2, "0");
  return `${m[1]}-${p(m[2])}-${p(m[3])} ${p(m[4] ?? "0")}:${m[5] ?? "00"}`;
}

/** 사용자가 직접 확정한 적요 → 분류. 한 적요가 여러 분류로 확정돼 있으면 규칙으로 쓰지 않는다. */
function confirmedRules(): Map<string, string> {
  const rows = all<{ description: string; category_id: string }>(
    "SELECT description, category_id FROM txn WHERE category_source = 'user'",
  );
  const seen = new Map<string, string | null>();
  for (const r of rows) {
    const key = normalizeDescription(r.description);
    if (!key) continue;
    seen.set(key, seen.has(key) && seen.get(key) !== r.category_id ? null : r.category_id);
  }
  return new Map([...seen].filter((e): e is [string, string] => e[1] !== null));
}

export type HoldingInput = { symbol?: string; name: string; quantity: number; avgPrice?: number; currentPrice?: number; value: number; currency?: string };
/** 계좌의 보유종목을 통째로 교체한다 (팔아서 없어진 종목이 남지 않도록). */
export function replaceHoldings(accountId: string, items: HoldingInput[]) {
  if (!get("SELECT 1 FROM account WHERE id = ?", accountId)) throw new Error(`계좌를 찾을 수 없습니다: ${accountId}`);
  tx(() => {
    run("DELETE FROM holding WHERE account_id = ?", accountId);
    for (const h of items) {
      run(
        `INSERT INTO holding (id, account_id, symbol, name, quantity, avg_price, current_price, value, currency, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        `hld_${slug(`${accountId}|${h.symbol ?? h.name}`)}`, accountId, h.symbol ?? null, h.name, h.quantity,
        h.avgPrice ?? null, h.currentPrice ?? null, Math.round(h.value), h.currency ?? "KRW", now(),
      );
    }
  });
  return { count: items.length };
}

export type LoanInput = { institution?: string; name: string; balance: number; rate?: number; monthlyPayment?: number };
export function upsertLoans(items: LoanInput[]) {
  tx(() => {
    for (const l of items) {
      run(
        `INSERT INTO loan (id, institution, name, balance, rate, monthly_payment, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET balance = excluded.balance, rate = excluded.rate, monthly_payment = excluded.monthly_payment, updated_at = excluded.updated_at`,
        `loan_${slug(`${l.institution ?? ""}|${l.name}`)}`, l.institution ?? null, l.name, Math.round(l.balance),
        l.rate ?? null, l.monthlyPayment == null ? null : Math.round(l.monthlyPayment), now(),
      );
    }
  });
  return { count: items.length };
}

export const today = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10); // 한국 날짜

export function snapshotNetworth() {
  const n = get<{ cash: number; investments: number; liabilities: number; property: number }>("SELECT * FROM v_networth")!;
  run(
    `INSERT INTO networth_snapshot (as_of, cash, investments, liabilities, property) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(as_of) DO UPDATE SET cash = excluded.cash, investments = excluded.investments, liabilities = excluded.liabilities, property = excluded.property`,
    today(), n.cash, n.investments, n.liabilities, n.property,
  );
  return { ...n, networth: n.cash + n.investments + n.property - n.liabilities };
}

export function categories(): Category[] {
  return all<{ id: string; parent_id: string | null; name: string; kind: Category["kind"]; description: string | null }>(
    "SELECT id, parent_id, name, kind, description FROM category ORDER BY sort, rowid",
  ).map((r) => ({ id: r.id, parentId: r.parent_id, name: r.name, kind: r.kind, description: r.description }));
}

export function addCategory(input: { name: string; parentId?: string; kind?: Category["kind"]; description?: string }) {
  const parent = input.parentId ? categories().find((c) => c.id === input.parentId) : undefined;
  if (input.parentId && !parent) throw new Error(`상위 분류를 찾을 수 없습니다: ${input.parentId}`);
  const kind = parent?.kind ?? input.kind ?? "expense";
  const id = `${parent ? parent.id + "." : ""}u${slug(input.name + Date.now())}`.slice(0, 40);
  const sort = (get<{ m: number }>("SELECT COALESCE(MAX(sort), 0) + 1 AS m FROM category")!).m;
  run("INSERT INTO category (id, parent_id, name, kind, description, is_seed, sort) VALUES (?, ?, ?, ?, ?, 0, ?)",
    id, parent?.id ?? null, input.name, kind, input.description ?? null, sort);
  return { id, name: input.name, kind };
}

/** 사용자가 직접 분류를 정한다. 이후 같은 적요의 새 거래와 분류 예시에 반영된다. */
export function setCategoryByUser(txnId: string, categoryId: string) {
  if (!get("SELECT 1 FROM category WHERE id = ?", categoryId)) throw new Error(`분류를 찾을 수 없습니다: ${categoryId}`);
  const res = run("UPDATE txn SET category_id = ?, category_source = 'user' WHERE id = ?", categoryId, txnId);
  if (!res.changes) throw new Error(`거래를 찾을 수 없습니다: ${txnId}`);
}

/**
 * 분류 예시: 분류별로 확정된 적요를 빈도순으로 모은다.
 * 에이전트가 배정했고 사용자가 손대지 않은 거래는 뺀다 (오분류의 자기 강화 방지).
 */
function examplesByCategory(): Map<string, string[]> {
  const rows = all<{ category_id: string; description: string; n: number }>(
    `SELECT category_id, description, COUNT(*) AS n FROM txn
     WHERE category_source IN ('user', 'rule') GROUP BY category_id, description ORDER BY n DESC`,
  );
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const list = out.get(r.category_id) ?? [];
    const text = sanitizeText(r.description);
    if (!list.includes(text)) list.push(text);
    out.set(r.category_id, list);
  }
  return out;
}

type PendingRow = { id: string; occurred_at: string; amount: number; description: string; counterparty: string | null; account_kind: string };
const toPending = (r: PendingRow): PendingTxn => ({
  id: r.id, occurredAt: r.occurred_at, amount: r.amount, description: r.description, counterparty: r.counterparty, accountKind: r.account_kind,
});

/** 분류 대기 거래와 후보를 돌려준다. 입력이 지난 판정과 같은 거래는 다시 묻지 않는다. */
export function pendingForClassification(limit = 40) {
  const cats = categories();
  const examples = examplesByCategory();
  const rows = all<PendingRow & { input_hash: string | null }>(
    `SELECT t.id, t.occurred_at, t.amount, t.description, t.counterparty, a.kind AS account_kind, c.input_hash
     FROM txn t JOIN account a ON a.id = t.account_id LEFT JOIN classification c ON c.txn_id = t.id
     WHERE t.category_source = 'pending' ORDER BY t.occurred_at DESC`,
  );
  const fresh = rows.filter((r) => inputHash(toPending(r), buildCandidates(toPending(r), cats, examples)) !== r.input_hash);
  // 후보 목록은 입금용(소득 포함)과 출금용 두 벌뿐이므로 한 번씩만 싣는다.
  const sample = (amount: number) => buildCandidates({ ...toPending(fresh[0] ?? rows[0]), amount }, cats, examples);
  return {
    remaining: fresh.length,
    alreadyJudged: rows.length - fresh.length,
    transactions: fresh.slice(0, limit).map((r) => ({
      id: r.id, date: r.occurred_at, amount: r.amount, direction: r.amount > 0 ? "입금" : "출금",
      description: sanitizeText(r.description), counterparty: r.counterparty ? sanitizeText(r.counterparty) : undefined,
      accountKind: r.account_kind,
    })),
    candidates: rows.length
      ? { forOutflow: fresh.some((r) => r.amount <= 0) ? sample(-1) : [], forInflow: fresh.some((r) => r.amount > 0) ? sample(1) : [] }
      : { forOutflow: [], forInflow: [] },
  };
}

/** 에이전트가 낸 선택지별 확률에 판정 규칙을 적용한다. 그 사이 사용자가 분류를 바꾼 거래는 덮어쓰지 않는다. */
export function applyClassifications(items: { txnId: string; choices: Choice[] }[], classifier: string) {
  const cats = categories();
  const examples = examplesByCategory();
  const summary = { applied: 0, lowConfidence: 0, noMatch: 0, skipped: 0 };
  tx(() => {
    for (const item of items) {
      const row = get<PendingRow & { category_source: string; category_id: string }>(
        `SELECT t.id, t.occurred_at, t.amount, t.description, t.counterparty, a.kind AS account_kind, t.category_source, t.category_id
         FROM txn t JOIN account a ON a.id = t.account_id WHERE t.id = ?`, item.txnId,
      );
      if (!row || row.category_source !== "pending") { summary.skipped++; continue; }
      const candidates = buildCandidates(toPending(row), cats, examples);
      const d = decide(item.choices, candidates, cats);
      if (d.outcome === "APPLIED" && d.categoryId) {
        run("UPDATE txn SET category_id = ?, category_source = 'agent' WHERE id = ? AND category_source = 'pending'", d.categoryId, row.id);
        summary.applied++;
      } else if (d.outcome === "LOW_CONFIDENCE") summary.lowConfidence++;
      else summary.noMatch++;
      run(
        `INSERT INTO classification (txn_id, outcome, category_id, previous_category_id, probability, basis, candidates, classifier, input_hash, classified_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(txn_id) DO UPDATE SET outcome = excluded.outcome, category_id = excluded.category_id,
           previous_category_id = excluded.previous_category_id, probability = excluded.probability, basis = excluded.basis,
           candidates = excluded.candidates, classifier = excluded.classifier, input_hash = excluded.input_hash, classified_at = excluded.classified_at`,
        row.id, d.outcome, d.categoryId, row.category_id, d.probability, d.basis, JSON.stringify(d.candidates),
        classifier, inputHash(toPending(row), candidates), now(),
      );
    }
  });
  return summary;
}

export type CardUsage = {
  month: string; total: number;
  cards: { id: string; institution: string; name: string; number_tail: string | null; amount: number; count: number }[];
  monthly: { month: string; amount: number }[];
};
const CARD_MONTHS = 6;
/**
 * 카드별로 한 달에 쓴 돈(승인에서 취소를 뺀 값)과 이번 달까지 여섯 달의 카드값.
 * 분류와 상관없이 카드 승인만 더한다. 승인이 없는 카드는 0원으로 나온다.
 */
export function cardUsage(month = today().slice(0, 7)): CardUsage {
  const cards = all<CardUsage["cards"][number]>(
    `SELECT a.id, a.institution, a.name, a.number_tail, COALESCE(SUM(-t.amount), 0) AS amount, COUNT(t.id) AS count
     FROM account a LEFT JOIN txn t ON t.account_id = a.id AND substr(t.occurred_at, 1, 7) = ?
     WHERE a.kind = 'card' GROUP BY a.id ORDER BY amount DESC, a.name, a.number_tail`, month,
  );
  const [year, monthNo] = today().slice(0, 7).split("-").map(Number);
  const months = Array.from({ length: CARD_MONTHS }, (_, i) => new Date(Date.UTC(year, monthNo - CARD_MONTHS + i, 1)).toISOString().slice(0, 7));
  const byMonth = new Map(all<{ month: string; amount: number }>(
    `SELECT substr(t.occurred_at, 1, 7) AS month, SUM(-t.amount) AS amount FROM txn t JOIN account a ON a.id = t.account_id
     WHERE a.kind = 'card' AND substr(t.occurred_at, 1, 7) >= ? GROUP BY month`, months[0],
  ).map((r) => [r.month, r.amount]));
  // 카드를 쓰기 전의 빈 달은 보여 주지 않는다.
  const first = months.findIndex((m) => byMonth.has(m));
  return {
    month, total: cards.reduce((sum, c) => sum + c.amount, 0), cards,
    monthly: first < 0 ? [] : months.slice(first).map((m) => ({ month: m, amount: byMonth.get(m) ?? 0 })),
  };
}

export function overview() {
  const accounts = all("SELECT id, institution, kind, name, number_tail, balance, updated_at FROM account ORDER BY kind, name");
  const holdings = all("SELECT h.*, a.name AS account FROM holding h JOIN account a ON a.id = h.account_id ORDER BY value DESC");
  const loans = all("SELECT * FROM loan ORDER BY balance DESC");
  const n = get<{ cash: number; investments: number; liabilities: number; property: number }>("SELECT * FROM v_networth")!;
  const month = today().slice(0, 7);
  const monthly = all<{ month: string; spend: number; income: number }>(
    `SELECT month, SUM(CASE WHEN amount < 0 AND category_kind IN ('expense','pending') THEN -amount ELSE 0 END) AS spend,
            SUM(CASE WHEN category_kind = 'income' THEN amount ELSE 0 END) AS income
     FROM v_txn GROUP BY month ORDER BY month DESC LIMIT 6`,
  ).reverse();
  const byCategory = all(
    `SELECT category_group AS name, SUM(spend) AS amount FROM v_spending WHERE month = ? GROUP BY category_group ORDER BY amount DESC`, month,
  );
  const counts = get<{ txns: number; pending: number }>(
    "SELECT COUNT(*) AS txns, COALESCE(SUM(category_source = 'pending'), 0) AS pending FROM txn",
  )!;
  const lastSync = get<{ finished_at: string; summary: string }>("SELECT finished_at, summary FROM sync_run ORDER BY finished_at DESC LIMIT 1");
  return {
    networth: n.cash + n.investments + n.property - n.liabilities, ...n, accounts, holdings, loans, assets: listAssets(), month, monthly, byCategory, cardUsage: cardUsage(month),
    txnCount: counts.txns, pendingCount: counts.pending, lastSync: lastSync ?? null,
  };
}

/** 시뮬레이션 기본값으로 쓰는 실제 수치: 최근 완결된 달들의 평균 소비·소득. */
/** 발견: 모든 거래와 지금의 잔액으로 계산한다. 계산 규칙은 core/insights.ts에 있다. */
export function insightReport(): InsightReport {
  const n = get<{ cash: number; investments: number; liabilities: number; property: number }>("SELECT * FROM v_networth")!;
  const txns = all<InsightTxn>("SELECT id, occurred_at, amount, description, category_id, category, category_group, category_kind, account_kind FROM v_txn");
  return findInsights({ txns, ...n });
}

export function financialBaseline() {
  const n = get<{ cash: number; investments: number; liabilities: number; property: number }>("SELECT * FROM v_networth")!;
  const current = today().slice(0, 7);
  const months = all<{ month: string; spend: number; income: number }>(
    `SELECT month, SUM(CASE WHEN amount < 0 AND category_kind IN ('expense','pending') THEN -amount ELSE 0 END) AS spend,
            SUM(CASE WHEN category_kind = 'income' THEN amount ELSE 0 END) AS income
     FROM v_txn WHERE month < ? GROUP BY month ORDER BY month DESC LIMIT 3`, current,
  );
  const avg = (k: "spend" | "income") => (months.length ? Math.round(months.reduce((a, m) => a + m[k], 0) / months.length) : 0);
  const profile = Object.fromEntries(all<{ key: string; value: string }>("SELECT key, value FROM profile_fact").map((r) => [r.key, r.value]));
  const loanPayments = get<{ s: number }>("SELECT COALESCE(SUM(monthly_payment), 0) AS s FROM loan")!.s;
  return {
    cash: n.cash, investments: n.investments, liabilities: n.liabilities, property: n.property, networth: n.cash + n.investments + n.property - n.liabilities,
    avgMonthlySpend: avg("spend"), avgMonthlyIncome: avg("income"), monthsObserved: months.map((m) => m.month),
    monthlyLoanPayments: loanPayments, profile,
  };
}

/** 급여로 보이는 입금: 급여로 분류된 입금과, 아직 분류되지 않았지만 적요에 급여·월급·상여가 있는 통장 입금. */
const salarySql = (beforeMonth: string) => `SELECT month, SUM(amount) AS income FROM v_txn
WHERE amount > 0 AND account_kind = 'bank' AND month < '${beforeMonth}'
  AND (category_id = 'income.salary' OR (category_source = 'pending' AND (description LIKE '%급여%' OR description LIKE '%월급%' OR description LIKE '%상여%')))
GROUP BY month ORDER BY month DESC LIMIT 3`;
const MORTGAGE_NAME = /주택담보|주담대|모기지|보금자리|디딤돌|아파트담보/;
const INSURANCE_NAME = /해지환급금|해약환급금|보험/;

/**
 * 대출 경로 계산에 쓰는 원장 값: 지금의 대출, 급여로 보이는 입금(계산에 쓴 SQL 포함), 담보가 될 수 있는 자산, 사용자가 알려 준 정보.
 * 원장에 없는 값은 0이 아니라 null로 둔다 (모르는 것과 없는 것을 섞지 않는다).
 */
export function borrowingBasis() {
  const loans = all<{ name: string; institution: string | null; balance: number; rate: number | null; monthly_payment: number | null }>(
    "SELECT name, institution, balance, rate, monthly_payment FROM loan WHERE balance > 0 ORDER BY balance DESC, name",
  ).map((l) => ({ name: l.name, institution: l.institution, balance: l.balance, rate: l.rate, monthlyPayment: l.monthly_payment }));
  const sql = salarySql(today().slice(0, 7));
  const months = all<{ month: string; income: number }>(sql);
  const accounts = all<{ name: string; institution: string; kind: string; balance: number }>(
    "SELECT name, institution, kind, balance FROM account WHERE kind IN ('bank', 'savings') AND balance > 0 ORDER BY balance DESC, name",
  );
  const subscription = accounts.filter((a) => a.name.includes("청약"));
  const deposits = accounts.filter((a) => a.kind === "savings" && !a.name.includes("청약"));
  const securities = get<{ value: number; n: number }>("SELECT COALESCE(SUM(value), 0) AS value, COUNT(*) AS n FROM holding")!;
  const assets = listAssets();
  const homes = assets.filter((a) => a.kind === "real_estate" && a.tenure === "own");
  const insurance = assets.filter((a) => a.kind === "other" && INSURANCE_NAME.test(`${a.name} ${a.memo ?? ""}`));
  const mortgages = loans.filter((l) => MORTGAGE_NAME.test(l.name));
  const total = <T,>(list: T[], pick: (item: T) => number) => (list.length ? list.reduce((sum, item) => sum + pick(item), 0) : null);
  const profile = Object.fromEntries(all<{ key: string; value: string }>("SELECT key, value FROM profile_fact").map((r) => [r.key, r.value]));
  return {
    loans,
    income: {
      /** 최근 완결된 달들의 급여 입금 평균 (실수령액). 급여로 보이는 입금이 없으면 null. */
      monthlyFromDeposits: months.length ? Math.round(months.reduce((sum, m) => sum + m.income, 0) / months.length) : null,
      months, sql,
    },
    collateral: {
      deposits: deposits.map((a) => ({ name: a.name, institution: a.institution, balance: a.balance })), depositBalance: total(deposits, (a) => a.balance),
      subscription: subscription.map((a) => ({ name: a.name, institution: a.institution, balance: a.balance })), subscriptionBalance: total(subscription, (a) => a.balance),
      securitiesValue: securities.n ? securities.value : null,
      homes: homes.map((a) => ({ name: a.name, value: a.value })), homeValue: total(homes, (a) => a.value),
      mortgageLoans: mortgages.map((l) => l.name), existingMortgage: homes.length ? (total(mortgages, (l) => l.balance) ?? 0) : null,
      insurance: insurance.map((a) => ({ name: a.name, value: a.value })), insuranceSurrenderValue: total(insurance, (a) => a.value),
      /** 전세·월세 보증금. 계산에는 쓰지 않고 참고로만 보여 준다. */
      leaseDeposits: assets.filter((a) => a.kind === "real_estate" && a.tenure !== "own").map((a) => ({ name: a.name, value: a.value, tenure: a.tenure })),
    },
    profile: {
      credit_score: profile.credit_score ?? null, annual_income: profile.annual_income ?? null,
      employment_type: profile.employment_type ?? null, housing_status: profile.housing_status ?? null,
    },
  };
}
