// 사용자 설정과 접근 토큰. 데이터 폴더의 settings.json에 둔다.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { DATA_DIR } from "../core/db.ts";

export type Settings = {
  /** 다른 기기·외부 AI에서 접속할 때 쓰는 토큰. */
  token: string;
  /** 채팅에 쓸 기본 엔진. */
  engine: "claude" | "codex";
  claudeModel: string;
  codexModel: string;
  /** 외부 MCP 접속에 쓰기 도구까지 열지. 끄면 조회·시뮬레이션만 노출한다. */
  externalMcpWrite: boolean;
  /** 폰 연결을 켰는지. 켜져 있을 때만 Tailscale 주소에서도 요청을 받는다. */
  phoneAccess: boolean;
  /** 고른 엔진이 사용량 한도에 걸리면 다른 엔진으로 이어 갈지. */
  engineFailover: boolean;
  /** 수집이 끝나면 새 거래를 에이전트가 알아서 분류할지. */
  autoClassify: boolean;
};

const FILE = join(DATA_DIR, "settings.json");
const DEFAULTS: Omit<Settings, "token"> = { engine: "claude", claudeModel: "", codexModel: "", externalMcpWrite: false, phoneAccess: false, engineFailover: true, autoClassify: true };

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
  if (typeof patch.phoneAccess === "boolean") next.phoneAccess = patch.phoneAccess;
  if (typeof patch.engineFailover === "boolean") next.engineFailover = patch.engineFailover;
  if (typeof patch.autoClassify === "boolean") next.autoClassify = patch.autoClassify;
  if (patch.engine === "claude" || patch.engine === "codex") next.engine = patch.engine;
  if (typeof patch.claudeModel === "string") next.claudeModel = patch.claudeModel.trim();
  if (typeof patch.codexModel === "string") next.codexModel = patch.codexModel.trim();
  if (typeof patch.externalMcpWrite === "boolean") next.externalMcpWrite = patch.externalMcpWrite;
  cache = next;
  writeFileSync(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}
