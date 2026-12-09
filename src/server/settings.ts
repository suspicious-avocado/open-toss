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
  /** 채팅 에이전트가 이 컴퓨터의 Chrome으로 웹을 찾아봐도 되는지. 켜면 검색어가 검색 엔진으로 나간다. */
  webResearch: boolean;
};

const FILE = join(DATA_DIR, "settings.json");
const DEFAULTS: Omit<Settings, "token"> = { engine: "claude", claudeModel: "", codexModel: "", externalMcpWrite: false, phoneAccess: false, engineFailover: true, autoClassify: true, webResearch: true };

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
  if (typeof patch.webResearch === "boolean") next.webResearch = patch.webResearch;
  if (patch.engine === "claude" || patch.engine === "codex") next.engine = patch.engine;
  if (typeof patch.claudeModel === "string") next.claudeModel = patch.claudeModel.trim();
  if (typeof patch.codexModel === "string") next.codexModel = patch.codexModel.trim();
  if (typeof patch.externalMcpWrite === "boolean") next.externalMcpWrite = patch.externalMcpWrite;
  cache = next;
  writeFileSync(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

/** 환경 변수 OPEN_TOSS_WEB=off면 설정과 상관없이 웹 조사를 끈다. */
export const webResearchLocked = (env: Record<string, string | undefined> = process.env) => env.OPEN_TOSS_WEB === "off";
/** 지금 채팅에 웹 조사 도구를 열어도 되는지. */
export const webResearchEnabled = (env: Record<string, string | undefined> = process.env) => !webResearchLocked(env) && settings().webResearch;

/** 화면에 보여 주는 설정. 접속 토큰과 폰 연결 여부는 싣지 않는다. */
export function publicSettings(s: Settings = settings()) {
  return {
    engine: s.engine, claudeModel: s.claudeModel, codexModel: s.codexModel, externalMcpWrite: s.externalMcpWrite,
    engineFailover: s.engineFailover, autoClassify: s.autoClassify, webResearch: s.webResearch,
    /** 환경 변수로 꺼 둔 상태라 화면에서 켤 수 없다. */
    webResearchLocked: webResearchLocked(),
  };
}

/**
 * 화면에서 온 설정 변경 가운데 그 사람이 바꿔도 되는 것만 남긴다.
 * 연결된 기기(폰)는 채팅에 관한 설정(엔진·모델·전환·자동 분류·웹 조사)을 바꿀 수 있고,
 * 외부 AI에 쓰기를 여는 설정은 이 컴퓨터의 주인만 바꾼다.
 */
export function settingsPatchFor(role: "owner" | "device", body: Record<string, unknown>): Partial<Omit<Settings, "token">> {
  return {
    engine: body.engine as Settings["engine"], claudeModel: body.claudeModel as string, codexModel: body.codexModel as string,
    engineFailover: body.engineFailover as boolean, autoClassify: body.autoClassify as boolean, webResearch: body.webResearch as boolean,
    externalMcpWrite: role === "owner" ? (body.externalMcpWrite as boolean) : undefined,
  };
}
