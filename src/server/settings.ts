// 사용자 설정과 접근 토큰. 데이터 폴더의 settings.json에 둔다.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { DATA_DIR } from "../core/db.ts";

export type Settings = {
  /** 폰 밖(다른 기기·외부 AI)에서 접속할 때 쓰는 토큰. */
  token: string;
  /** 채팅에 쓸 기본 엔진. */
  engine: "claude" | "codex";
  claudeModel: string;
  codexModel: string;
  /** 화면 구조를 못 읽는 화면(스크린샷 인식)에서 승인 없이 탭하는 것을 허용할지. */
  allowBlindTaps: boolean;
  /** 외부 MCP 접속에 쓰기·폰 조작 도구까지 열지. 끄면 조회·시뮬레이션만 노출한다. */
  externalMcpWrite: boolean;
};

const FILE = join(DATA_DIR, "settings.json");
const DEFAULTS: Omit<Settings, "token"> = { engine: "claude", claudeModel: "", codexModel: "", allowBlindTaps: false, externalMcpWrite: false };

let cache: Settings | null = null;

export function settings(): Settings {
  if (!cache) {
    const saved = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as Partial<Settings>) : {};
    cache = { ...DEFAULTS, ...saved, token: saved.token ?? randomBytes(24).toString("base64url") };
    if (!saved.token) writeFileSync(FILE, JSON.stringify(cache, null, 2), { mode: 0o600 });
  }
  return cache;
}

export function updateSettings(patch: Partial<Omit<Settings, "token">>): Settings {
  const next = { ...settings() };
  if (patch.engine === "claude" || patch.engine === "codex") next.engine = patch.engine;
  if (typeof patch.claudeModel === "string") next.claudeModel = patch.claudeModel.trim();
  if (typeof patch.codexModel === "string") next.codexModel = patch.codexModel.trim();
  if (typeof patch.allowBlindTaps === "boolean") next.allowBlindTaps = patch.allowBlindTaps;
  if (typeof patch.externalMcpWrite === "boolean") next.externalMcpWrite = patch.externalMcpWrite;
  cache = next;
  writeFileSync(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}
