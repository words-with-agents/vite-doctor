import { createMcpWorkspaceRule, toolLabel, type McpToolDefinition } from "./shared.js";

const NOT_OBJECT = new Set(["array", "primitive"]);

function listConsequence(tool: McpToolDefinition): string {
  return tool.library === "h3-mcp" || tool.library === "nitro-mcp-toolkit"
    ? "h3-mcp lists the schema as written, and MCP SDK clients reject the whole `tools/list`."
    : "The MCP SDK drops the schema from `tools/list` and then fails every call, because the result can't match an object schema it never registered.";
}

export const objectOutputSchema = createMcpWorkspaceRule({
  meta: {
    id: "mcp/tools/object-output-schema",
    title: "Describe MCP tool output as an object",
    description:
      "Report MCP tools whose `outputSchema` is an array or primitive schema, or that return an array or primitive as `structuredContent`. Servers that speak only the 2026-07-28 revision are skipped.",
    why: "MCP 2025-11-25 requires `outputSchema` to have `type: \"object\"` and `structuredContent` to be a JSON object. MCP SDK clients validate `tools/list` and reject the whole list when one tool's `outputSchema` isn't an object, and the SDK server ignores such a schema and fails every call of the tool.",
    recommendedReplacement:
      "Wrap the value in an object, such as `{ items: [...] }`, and describe that object in `outputSchema`.",
    examples: [
      {
        title: "Wrap a list in an object",
        language: "ts",
        filename: "server/mcp/tools/list_orders.ts",
        invalid:
          "import { defineTool } from 'h3-mcp'\nimport { z } from 'zod'\n\ndefineTool({\n  name: 'list_orders',\n  outputSchema: z.array(Order),\n  handler: async () => {\n    const orders = await listOrders()\n    return { content: [{ type: 'text', text: JSON.stringify(orders) }], structuredContent: orders }\n  },\n})",
        valid:
          "import { defineTool } from 'h3-mcp'\nimport { z } from 'zod'\n\ndefineTool({\n  name: 'list_orders',\n  outputSchema: z.object({ orders: z.array(Order) }),\n  handler: async () => {\n    const orders = await listOrders()\n    return { content: [{ type: 'text', text: JSON.stringify(orders) }], structuredContent: { orders } }\n  },\n})",
      },
    ],
    severity: "error",
    docsUrl: "https://modelcontextprotocol.io/specification/2025-11-25/server/tools#output-schema",
  },
  check(tools, report) {
    for (const tool of tools) {
      if (tool.modernOnly || tool.library === "@vite-hub/mcp") continue;
      const label = toolLabel(tool);
      const schema = tool.outputSchema;
      if (schema && NOT_OBJECT.has(schema.shape)) {
        const kind = schema.shape === "array" ? "an array" : "a primitive";
        report(tool, {
          why: `MCP tool ${label} declares ${kind} \`outputSchema\`${schema.definition ? `, built in ${schema.definition.displayPath}` : ""}. MCP 2025-11-25 requires an object schema. ${listConsequence(tool)}`,
          fix: "Wrap the value in an object, such as `{ items: [...] }`, describe that object in `outputSchema`, and return it as `structuredContent`.",
          range: schema.range,
          data: { option: "outputSchema", shape: schema.shape },
          brief: `outputSchema is ${kind}`,
          evidence: [
            {
              kind: "ast",
              file: schema.definition?.file ?? tool.file,
              range: schema.definition?.range ?? schema.range,
              summary: `The schema's top-level type is ${kind}.`,
            },
          ],
        });
      }
      for (const output of tool.returns) {
        if (!output.structuredContent || !NOT_OBJECT.has(output.structuredContent)) continue;
        if (tool.library === "nitro-mcp-toolkit" && !output.explicit) continue;
        const kind = output.structuredContent === "array" ? "an array" : "a primitive";
        report(tool, {
          why: `MCP tool ${label} returns ${kind} as \`structuredContent\`${output.helper ? ` from ${output.helper.displayPath}` : ""}. MCP 2025-11-25 requires \`structuredContent\` to be a JSON object, so clients that validate results reject it.`,
          fix: "Wrap the value in an object, such as `structuredContent: { items }`, and describe that object in `outputSchema`.",
          range: output.range,
          data: { option: "structuredContent", shape: output.structuredContent },
          brief: `structuredContent is ${kind}`,
          evidence: [
            {
              kind: "ast",
              file: output.helper?.file ?? tool.file,
              range: output.helper?.range ?? output.range,
              summary: `The returned \`structuredContent\` is ${kind}.`,
            },
          ],
        });
      }
    }
  },
});
