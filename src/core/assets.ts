// 사용자가 직접 적어 두는 자산: 집·보증금, 자동차, 그 밖의 것(금, 코인, 받을 돈 등).
// 은행 수집으로는 알 수 없는 자산이라 사용자가 금액을 넣고, 순자산에 함께 더한다.
import { all, get, newId, now, run } from "./db.ts";

export type AssetKind = "real_estate" | "car" | "other";
/** 부동산일 때: 내 집(시세)인지, 전세·월세(돌려받을 보증금)인지. */
export type Tenure = "own" | "jeonse" | "monthly";
export type Asset = { id: string; kind: AssetKind; name: string; value: number; tenure: Tenure | null; memo: string | null; updated_at: string };
export type AssetInput = { id?: string; kind: AssetKind; name: string; value: number; tenure?: Tenure | null; memo?: string | null };

const KINDS: AssetKind[] = ["real_estate", "car", "other"];
const TENURES: Tenure[] = ["own", "jeonse", "monthly"];

export const listAssets = () => all<Asset>("SELECT id, kind, name, value, tenure, memo, updated_at FROM asset ORDER BY kind, value DESC");

/** 자산을 더하거나(id 없음) 고친다(id 있음). 금액은 원 단위 정수로 맞춘다. */
export function saveAsset(input: AssetInput): Asset {
  if (!KINDS.includes(input.kind)) throw new Error("자산 종류가 올바르지 않습니다.");
  const name = String(input.name ?? "").trim().slice(0, 40);
  if (!name) throw new Error("자산 이름을 적어 주세요.");
  const value = Math.round(Number(input.value));
  if (!Number.isFinite(value) || value < 0) throw new Error("금액은 0 이상의 숫자로 적어 주세요.");
  const tenure = input.kind === "real_estate" ? (TENURES.includes(input.tenure as Tenure) ? (input.tenure as Tenure) : "own") : null;
  const memo = input.memo ? String(input.memo).trim().slice(0, 200) || null : null;
  const id = input.id ?? newId("asset");
  if (input.id && !get("SELECT 1 FROM asset WHERE id = ?", input.id)) throw new Error("없는 자산입니다.");
  run(
    `INSERT INTO asset (id, kind, name, value, tenure, memo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, name = excluded.name, value = excluded.value, tenure = excluded.tenure,
       memo = excluded.memo, updated_at = excluded.updated_at`,
    id, input.kind, name, value, tenure, memo, now(), now(),
  );
  return get<Asset>("SELECT id, kind, name, value, tenure, memo, updated_at FROM asset WHERE id = ?", id)!;
}

export function deleteAsset(id: string): boolean {
  return Number(run("DELETE FROM asset WHERE id = ?", id).changes) > 0;
}
