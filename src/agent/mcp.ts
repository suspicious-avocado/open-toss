// 도구 목록을 MCP(Streamable HTTP)로 노출한다. 요청마다 서버를 새로 만드는 무상태 방식이다.
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { settings, webResearchEnabled } from "../server/settings.ts";
import { TOOLS, toContent, type ToolContext, type ToolDef } from "./tools.ts";

/**
 * MCP에 붙은 쪽이 누구인가.
 *  - chat: 앱 안의 채팅. 사용자가 보고 있으므로 전체 도구(질문 카드 포함)를 열고, 설정이 켜져 있으면 웹 조사 도구도 연다.
 *  - job: 사용자 없이 도는 작업. 서버가 정해 준 이름의 도구만 연다.
 *  - external: 접속 토큰으로 들어온 외부 AI. 기본은 조회·시뮬레이션만, 설정에서 열면 기록까지.
 */
export type McpAudience = { kind: "chat"; sessionId: string } | { kind: "job"; allow: string[] } | { kind: "external" };

/** 그 쪽에 보여 줄 도구. 웹 조사 도구와 질문 카드(화면이 있어야 하는 도구)는 채팅이 아니면 어떤 설정으로도 열리지 않는다. */
export function toolsForAudience(audience: McpAudience): readonly ToolDef[] {
  if (audience.kind === "chat") return webResearchEnabled() ? TOOLS : TOOLS.filter((t) => !t.web);
  const offline = TOOLS.filter((t) => !t.web && !t.interactive);
  if (audience.kind === "job") return offline.filter((t) => audience.allow.includes(t.name));
  return settings().externalMcpWrite ? offline : offline.filter((t) => t.readOnly);
}

export async function handleMcp(req: IncomingMessage, res: ServerResponse, body: unknown, ctx: ToolContext, audience: McpAudience) {
  if (req.method !== "POST") {
    // 무상태 서버라 서버→클라이언트 스트림(GET)과 세션 종료(DELETE)는 없다.
    res.writeHead(405, { "content-type": "application/json", allow: "POST" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }));
    return;
  }
  const server = new McpServer({ name: "open-toss", version: "0.1.0" });
  for (const t of toolsForAudience(audience)) {
    server.registerTool(
      t.name,
      { description: t.description, inputSchema: t.schema, annotations: { readOnlyHint: t.readOnly, openWorldHint: !!t.web } },
      async (args: unknown) => {
        try {
          return toContent(await t.handler(args ?? {}, ctx)) as never;
        } catch (e) {
          return { content: [{ type: "text", text: `오류: ${(e as Error).message}` }], isError: true } as never;
        }
      },
    );
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
