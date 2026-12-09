// 거래 파일 가져오기에서 미리보기와 확정 사이에만 잠깐 두는 파일.
// 데이터 폴더의 tmp 아래에 두고, 확정하거나 시간이 지나면 지운다. 원본 파일은 보관하지 않는다.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, newId } from "../core/db.ts";

const DIR = join(DATA_DIR, "tmp", "import");
export const IMPORT_TTL_MS = 30 * 60_000;
// 확정하지 않은 파일이 쌓이지 않게 한다. 넘치면 가장 오래된 것부터 지운다.
const MAX_PENDING = 8;
const EXPIRED = "올려 둔 파일을 찾을 수 없습니다. 이미 넣었거나 보관 시간이 지났어요. 파일을 다시 골라 주세요.";

const pending = new Map<string, { name: string; at: number }>();
const filePath = (id: string) => join(DIR, id);

mkdirSync(DIR, { recursive: true, mode: 0o700 });
// 지난 실행에서 남은 파일은 이름을 모르므로 쓸 수 없다. 시작할 때 모두 지운다.
for (const leftover of readdirSync(DIR)) rmSync(join(DIR, leftover), { force: true });

export function dropImport(id: string) {
  if (!pending.delete(id)) return;
  rmSync(filePath(id), { force: true });
}

/** 보관 시간이 지난 파일을 지운다. */
export function pruneImports(at = Date.now()) {
  for (const [id, item] of pending) if (at - item.at >= IMPORT_TTL_MS) dropImport(id);
}

/** 올린 파일을 잠깐 보관하고 번호를 돌려준다. */
export function stashImport(name: string, data: Buffer, at = Date.now()): string {
  pruneImports(at);
  while (pending.size >= MAX_PENDING) dropImport(pending.keys().next().value!);
  const id = newId("imp");
  writeFileSync(filePath(id), data, { mode: 0o600 });
  pending.set(id, { name: name.replace(/[\\/\u0000-\u001f]/g, "").trim().slice(0, 80) || "파일", at });
  return id;
}

/** 보관해 둔 파일을 읽는다. 없거나 시간이 지났으면 다시 올리라고 알려 준다. */
export function readImport(id: unknown, at = Date.now()): { name: string; data: Buffer } {
  pruneImports(at);
  const item = typeof id === "string" ? pending.get(id) : undefined;
  if (!item) throw new Error(EXPIRED);
  try {
    return { name: item.name, data: readFileSync(filePath(id as string)) };
  } catch {
    dropImport(id as string);
    throw new Error(EXPIRED);
  }
}
