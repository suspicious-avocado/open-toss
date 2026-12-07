// 거래 자동 분류의 순수 규칙. DB·네트워크에 의존하지 않는다.
// 후보 트리 → 선택지별 확률 → 기준 확률·상위 묶음·보류 순으로 판정한다.
import { createHash } from "node:crypto";
import type { Category } from "./categories.ts";

export const MIN_PROBABILITY = 0.8;
export const MAX_EXAMPLES = 8;

export type PendingTxn = { id: string; occurredAt: string; amount: number; description: string; counterparty?: string | null; accountKind: string };
export type Candidate = { key: string; categoryId: string; path: string; description?: string | null; examples: string[] };
export type Choice = { key: string; p: number };
export type Outcome = "APPLIED" | "LOW_CONFIDENCE" | "NO_MATCH";
export type Decision = {
  outcome: Outcome;
  categoryId: string | null;
  probability: number;
  basis: "DIRECT" | "ROLLUP" | null;
  candidates: { categoryId: string; p: number }[];
};

/** 외부 모델에 보내기 전 식별 정보를 가린다: 7자리 이상 숫자열과 마스킹 꼬리. */
export function sanitizeText(s: string): string {
  return s
    .replace(/\*{2,}\d{1,4}/g, "****")
    .replace(/\d(?:[\d\s-]{5,})\d/g, (m) => (m.replace(/\D/g, "").length >= 7 ? "#".repeat(4) : m))
    .trim();
}

export function categoryPath(cat: Category, byId: Map<string, Category>): string {
  const names = [cat.name];
  let cur = cat;
  while (cur.parentId && byId.has(cur.parentId)) {
    cur = byId.get(cur.parentId)!;
    names.unshift(cur.name);
  }
  return names.join(" › ");
}

/**
 * 후보 계정. 분류 대기는 제외한다. 소득 분류는 입금에만 낸다
 * (출금이 소득일 수 없고, 환불 입금은 원래 지출 분류로 돌아가야 하므로 지출 후보는 양쪽에 낸다).
 */
export function buildCandidates(txn: PendingTxn, cats: Category[], examples: Map<string, string[]>): Candidate[] {
  const byId = new Map(cats.map((c) => [c.id, c]));
  // 키는 걸러내기 전 순서로 붙여, 입금·출금 후보 목록에서 같은 분류가 같은 키를 갖게 한다.
  return cats
    .map((c, i) => ({
      key: `a${i + 1}`,
      categoryId: c.id,
      path: categoryPath(c, byId),
      description: c.description,
      examples: (examples.get(c.id) ?? []).slice(0, MAX_EXAMPLES),
      kind: c.kind,
    }))
    .filter((c) => c.kind !== "pending" && (c.kind !== "income" || txn.amount > 0))
    .map(({ kind: _kind, ...rest }) => rest);
}

/** 선택지·예시·거래 내용이 같으면 다시 묻지 않기 위한 해시. */
export function inputHash(txn: PendingTxn, candidates: Candidate[]): string {
  const payload = JSON.stringify([
    sanitizeText(txn.description), txn.amount, txn.occurredAt,
    candidates.map((c) => [c.categoryId, c.path, c.examples]),
  ]);
  return createHash("sha256").update(payload).digest("hex").slice(0, 32);
}

/**
 * 판정 규칙.
 * - 가장 유력한 선택지의 확률이 기준 이상이면 그 분류에 배정한다 (DIRECT).
 * - 확률이 같은 가지의 상위·하위에 나뉘어 기준에 못 미치면, 위로 올라가며
 *   그 분류와 하위 분류 확률의 합이 기준을 넘는 가장 가까운 분류에 배정한다 (ROLLUP).
 * - 'unknown'이 가장 유력하면 배정하지 않는다 (NO_MATCH). 그 밖에는 제안만 남긴다 (LOW_CONFIDENCE).
 */
export function decide(choices: Choice[], candidates: Candidate[], cats: Category[], min = MIN_PROBABILITY): Decision {
  const byKey = new Map(candidates.map((c) => [c.key, c.categoryId]));
  const byId = new Map(cats.map((c) => [c.id, c]));
  const probs = new Map<string, number>();
  let unknown = 0;
  for (const ch of choices) {
    if (!Number.isFinite(ch.p) || ch.p <= 0) continue;
    if (ch.key === "unknown") unknown += ch.p;
    else if (byKey.has(ch.key)) probs.set(byKey.get(ch.key)!, (probs.get(byKey.get(ch.key)!) ?? 0) + ch.p);
  }
  const total = unknown + [...probs.values()].reduce((a, b) => a + b, 0);
  if (total <= 0) return { outcome: "NO_MATCH", categoryId: null, probability: 0, basis: null, candidates: [] };
  // 합이 1을 넘게 답한 경우에만 정규화한다. 모자란 부분은 모델이 밝히지 않은 불확실성으로 둔다.
  const scale = total > 1 ? 1 / total : 1;
  for (const [k, v] of probs) probs.set(k, v * scale);
  unknown *= scale;

  const ranked = [...probs.entries()].sort((a, b) => b[1] - a[1]);
  const top3 = ranked.slice(0, 3).map(([categoryId, p]) => ({ categoryId, p: round(p) }));
  if (!ranked.length || unknown >= ranked[0][1]) {
    return { outcome: "NO_MATCH", categoryId: ranked[0]?.[0] ?? null, probability: round(unknown), basis: null, candidates: top3 };
  }
  const [topId, topP] = ranked[0];
  if (topP >= min) return { outcome: "APPLIED", categoryId: topId, probability: round(topP), basis: "DIRECT", candidates: top3 };

  const inSubtree = (id: string, root: string) => {
    for (let cur: string | null | undefined = id; cur; cur = byId.get(cur)?.parentId) if (cur === root) return true;
    return false;
  };
  for (let anc = byId.get(topId)?.parentId; anc; anc = byId.get(anc)?.parentId) {
    const sum = ranked.filter(([id]) => inSubtree(id, anc!)).reduce((a, [, p]) => a + p, 0);
    if (sum >= min) return { outcome: "APPLIED", categoryId: anc, probability: round(sum), basis: "ROLLUP", candidates: top3 };
  }
  return { outcome: "LOW_CONFIDENCE", categoryId: topId, probability: round(topP), basis: null, candidates: top3 };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** 적요 비교용 정규화: 공백·지점명 꼬리·숫자 차이를 줄인다. */
export function normalizeDescription(s: string): string {
  return sanitizeText(s).replace(/\s+/g, " ").replace(/\d+/g, "").trim().toLowerCase();
}
