import { createRequire } from "node:module";
import { runCommand, type CommandRunner } from "../core/command.ts";

type Catalog = { defaultModel: string; models: { id: string; label: string }[] };
const empty: Catalog = { defaultModel: "", models: [] };

// 대화를 시작하지 않고 SDK와 같은 CLI에 모델 목록과 설정만 묻는다.
export async function readCodexModels(cwd: string, run: CommandRunner = runCommand): Promise<Catalog> {
  try {
    const cli = createRequire(import.meta.resolve("@openai/codex-sdk")).resolve("@openai/codex/bin/codex.js");
    const input = [
      { id: 0, method: "initialize", params: { clientInfo: { name: "open-toss", version: "1" } } },
      { method: "initialized" },
      { id: 1, method: "model/list", params: {} },
      { id: 2, method: "config/read", params: { cwd } },
    ].map((request) => JSON.stringify(request)).join("\n") + "\n";
    const catalog: Catalog = { defaultModel: "", models: [] };
    let configured: string | undefined, listed = false, checked = false;
    await run(process.execPath, [cli, "app-server"], {
      cwd, input, timeoutMs: 5000,
      complete(line) {
        let response;
        try { response = JSON.parse(line); } catch { return false; }
        if (response?.id === 1) {
          listed = true;
          const data = response.result?.data;
          if (Array.isArray(data)) for (const model of data) {
            if (model?.hidden || typeof model?.id !== "string" || !model.id) continue;
            const label = typeof model.displayName === "string" && model.displayName || model.id;
            catalog.models.push({ id: model.id, label });
            if (model.isDefault) catalog.defaultModel = model.id;
          }
        }
        if (response?.id === 2) {
          checked = true;
          const model = response.result?.config?.model;
          if (response.result?.config) configured = typeof model === "string" ? model : "";
        }
        return listed && checked;
      },
    });
    return { ...catalog, defaultModel: configured === undefined ? "" : configured || catalog.defaultModel };
  } catch {
    return empty;
  }
}

// 여러 기기에서 동시에 열어도 한 번만 조회한다.
let cached: { until: number; result: Promise<Catalog> } | undefined;
export function codexModels(cwd: string) {
  if (!cached || Date.now() >= cached.until) {
    cached = { until: Date.now() + 60_000, result: readCodexModels(cwd) };
  }
  return cached.result;
}
