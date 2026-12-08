// 도구 목록을 MCP(Streamable HTTP)로 노출한다. 요청마다 서버를 새로 만드는 무상태 방식이다.
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { TOOLS, toContent, type ToolContext } from "./tools.ts";

export type McpScope = "full" | "readonly";

export function toolsFor(scope: McpScope) {
  // 읽기 전용 범위에서는 조회·시뮬레이션만 연다.
  return scope === "full" ? TOOLS : TOOLS.filter((t) => t.readOnly);
}

/** allow를 주면 그 이름의 도구만 연다. 백그라운드 작업은 일에 필요한 도구만 받는다. */
export async function handleMcp(req: IncomingMessage, res: ServerResponse, body: unknown, ctx: ToolContext, scope: McpScope, allow?: string[]) {
  if (req.method !== "POST") {
    // 무상태 서버라 서버→클라이언트 스트림(GET)과 세션 종료(DELETE)는 없다.
    res.writeHead(405, { "content-type": "application/json", allow: "POST" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }));
    return;
  }
  const server = new McpServer({ name: "open-toss", version: "0.1.0" });
  for (const t of toolsFor(scope).filter((t) => !allow || allow.includes(t.name))) {
    server.registerTool(
      t.name,
      { description: t.description, inputSchema: t.schema, annotations: { readOnlyHint: t.readOnly } },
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
