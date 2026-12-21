import { createMcpWorkspaceRule, toolLabel } from "./shared.js";

// A handler that destructures any of these may mean the event on purpose.
const H3_EVENT_KEYS = new Set([
  "app",
  "req",
  "res",
  "url",
  "context",
  "runtime",
  "waitUntil",
  "path",
  "method",
  "headers",
  "node",
  "web",
  "toString",
  "toJSON",
]);

export const noArgsWithoutInputSchema = createMcpWorkspaceRule({
  meta: {
    id: "mcp/tools/no-args-without-input-schema",
    title: "Declare an inputSchema for MCP tools that read arguments",
    description:
      "Reports h3-mcp and nitro-mcp-toolkit tools without an `inputSchema` whose handler destructures arguments from its first parameter. A handler that destructures h3 event properties such as `req`, `context`, or `headers`, or uses a rest element, is not reported.",
    why: "Without an `inputSchema`, h3-mcp (okmcp) and nitro-mcp-toolkit call `handler(event)`, not `handler(args, event)`. A handler written as `({ id }) =>` then reads `event.id`, which is always `undefined`, and the tool also advertises that it takes no arguments, so clients never send any.",
    recommendedReplacement:
      "Declare an `inputSchema` that describes the arguments the handler reads.",
    examples: [
      {
        title: "Declare the arguments",
        language: "ts",
        filename: "server/mcp/tools/get_order.ts",
        invalid:
          "import { defineTool } from 'h3-mcp'\n\ndefineTool({\n  name: 'get_order',\n  handler: async ({ id }) => orderResult(await findOrder(id)),\n})",
        valid:
          "import { defineTool } from 'h3-mcp'\nimport { z } from 'zod' // 4.2 or later\n\ndefineTool({\n  name: 'get_order',\n  inputSchema: z.object({ id: z.string() }),\n  handler: async ({ id }) => orderResult(await findOrder(id)),\n})",
      },
    ],
    severity: "error",
    docsUrl: "https://modelcontextprotocol.io/specification/2025-11-25/server/tools#tool",
  },
  check(tools, report) {
    for (const tool of tools) {
      if (tool.library !== "h3-mcp" && tool.library !== "nitro-mcp-toolkit") continue;
      const pattern = tool.firstParameterPattern;
      if (tool.inputSchema || tool.optionsSpread || !pattern?.keys.length) continue;
      if (pattern.keys.some((key) => key === "..." || H3_EVENT_KEYS.has(key))) continue;
      const keys = pattern.keys.map((key) => `\`${key}\``).join(", ");
      report(tool, {
        why: `MCP tool ${toolLabel(tool)} has no \`inputSchema\`, but its handler destructures ${keys} from its first parameter. Without an \`inputSchema\`, ${tool.library === "h3-mcp" ? "h3-mcp" : "nitro-mcp-toolkit"} calls \`handler(event)\`, so ${pattern.keys.length === 1 ? "it reads" : "they read"} from the h3 event and ${pattern.keys.length === 1 ? "is" : "are"} always \`undefined\`. The tool also advertises no arguments, so clients never send them.`,
        fix: `Declare an \`inputSchema\` with ${keys}.`,
        range: pattern.range,
        data: { ...(tool.name ? { tool: tool.name.value } : {}), arguments: pattern.keys },
        brief: `reads ${pattern.keys.join(", ")} without an inputSchema`,
        evidence: [
          {
            kind: "ast",
            file: tool.file,
            range: pattern.range,
            summary: `The handler destructures ${keys} from its first parameter.`,
          },
          {
            kind: "ast",
            file: tool.file,
            range: tool.callee,
            summary: "The definition sets no `inputSchema`.",
          },
        ],
      });
    }
  },
});
