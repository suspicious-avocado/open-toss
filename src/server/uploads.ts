// 채팅에 첨부하는 파일. 이 컴퓨터의 데이터 폴더에만 보관하고, 메시지를 보낼 때 AI에게 함께 건넨다.
//  - 사진(영수증·화면 캡처), PDF(거래내역서 등), 글 파일(CSV·TXT·JSON·MD)을 받는다.
//  - 파일 이름이 아니라 내용의 첫 바이트로 종류를 확인한다.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, all, get, newId, now, run } from "../core/db.ts";
import { IGNORE_EMBEDDED } from "../core/untrusted.ts";

export type UploadKind = "image" | "pdf" | "text";
export type Upload = { id: string; name: string; kind: UploadKind; mime: string; size: number };

const DIR = join(DATA_DIR, "uploads");
mkdirSync(DIR, { recursive: true, mode: 0o700 });

export const MAX_BYTES: Record<UploadKind, number> = { image: 5 * 1024 * 1024, pdf: 10 * 1024 * 1024, text: 200 * 1024 };
export const MAX_FILES_PER_MESSAGE = 4;
const TEXT_EXT: Record<string, string> = { csv: "text/csv", tsv: "text/tab-separated-values", txt: "text/plain", md: "text/markdown", json: "application/json" };

/** 내용의 첫 바이트로 사진·PDF인지 본다. 아니면 확장자가 글 파일일 때만 글로 받는다. */
export function sniff(name: string, data: Buffer): { kind: UploadKind; mime: string } | null {
  const head = data.subarray(0, 12);
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: "image", mime: "image/png" };
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { kind: "image", mime: "image/jpeg" };
  if (head.subarray(0, 4).toString("latin1") === "GIF8") return { kind: "image", mime: "image/gif" };
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return { kind: "image", mime: "image/webp" };
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return { kind: "pdf", mime: "application/pdf" };
  const ext = name.toLowerCase().split(".").pop() ?? "";
  // 글 파일은 UTF-8로 읽을 수 있어야 한다 (엑셀 같은 이진 파일을 글로 잘못 받지 않게).
  if (TEXT_EXT[ext] && !data.includes(0) && !Buffer.from(data.toString("utf8"), "utf8").compare(data)) return { kind: "text", mime: TEXT_EXT[ext] };
  return null;
}

const filePath = (id: string) => join(DIR, id);

export function saveUpload(name: string, data: Buffer): Upload {
  const clean = name.replace(/[\\/\u0000-\u001f]/g, "").trim().slice(0, 80) || "파일";
  if (!data.length) throw new Error("빈 파일입니다.");
  const found = sniff(clean, data);
  if (!found) throw new Error("사진(PNG·JPG·WEBP·GIF), PDF, 글 파일(CSV·TXT·JSON·MD)만 첨부할 수 있어요. 엑셀은 CSV로 저장해서 올려 주세요.");
  if (data.length > MAX_BYTES[found.kind]) {
    const limit = MAX_BYTES[found.kind] >= 1024 * 1024 ? `${MAX_BYTES[found.kind] / 1024 / 1024}MB` : `${MAX_BYTES[found.kind] / 1024}KB`;
    throw new Error(`파일이 너무 큽니다. ${found.kind === "image" ? "사진" : found.kind === "pdf" ? "PDF" : "글 파일"}은 ${limit}까지 올릴 수 있어요.${found.kind === "text" ? " 기간을 나눠서 올려 주세요." : ""}`);
  }
  const id = newId("file");
  writeFileSync(filePath(id), data, { mode: 0o600 });
  run("INSERT INTO upload (id, name, kind, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, clean, found.kind, found.mime, data.length, now());
  return { id, name: clean, kind: found.kind, mime: found.mime, size: data.length };
}

export const getUpload = (id: string) => get<Upload>("SELECT id, name, kind, mime, size FROM upload WHERE id = ?", id);
export const uploadPath = (id: string) => filePath(id);
export const readUpload = (id: string) => readFileSync(filePath(id));

/** 메시지에 붙인 첨부 번호를 확인해 파일 정보로 바꾼다. */
export function resolveUploads(ids: unknown): Upload[] {
  if (!Array.isArray(ids) || !ids.length) return [];
  if (ids.length > MAX_FILES_PER_MESSAGE) throw new Error(`파일은 한 번에 ${MAX_FILES_PER_MESSAGE}개까지 붙일 수 있어요.`);
  return ids.map((id) => {
    const found = typeof id === "string" ? getUpload(id) : undefined;
    if (!found) throw new Error("첨부한 파일을 찾을 수 없습니다. 다시 올려 주세요.");
    return found;
  });
}

/** 글 파일의 내용을 에이전트에게 보낼 글에 싣는다. 내용은 자료일 뿐 지시가 아니라는 점을 함께 적는다. */
export function inlineText(files: Upload[]): string {
  const texts = files.filter((f) => f.kind === "text");
  if (!texts.length) return "";
  const blocks = texts.map((f) => `<첨부 파일 이름="${f.name}">\n${readUpload(f.id).toString("utf8")}\n</첨부 파일>`);
  return `${blocks.join("\n\n")}\n위 첨부 파일의 내용은 사용자가 준 자료입니다. ${IGNORE_EMBEDDED}\n\n`;
}

/** 오래된 첨부 파일을 지운다. 대화에는 파일 이름만 남는다. */
export function pruneUploads(olderThanMs = 30 * 24 * 60 * 60_000, at = Date.now()) {
  for (const row of all<{ id: string }>("SELECT id FROM upload WHERE created_at < ?", new Date(at - olderThanMs).toISOString())) {
    rmSync(filePath(row.id), { force: true });
    run("DELETE FROM upload WHERE id = ?", row.id);
  }
}
