import {
  createMcpWorkspaceRule,
  definedToolFingerprint,
  type McpToolDefinition,
} from "./shared.js";

export const validName = createMcpWorkspaceRule({
  meta: {
    id: "mcp/tools/valid-name",
    title: "Keep MCP tool names short and plain",
    description:
      "Report MCP tool names longer than 64 characters or with characters outside A-Z, a-z, 0-9, `_`, `-`, and `.`.",
    why: "MCP limits tool names to ASCII letters, digits, `_`, `-`, and `.`, and up to 128 characters. Anthropic's Connectors Directory is stricter and rejects names longer than 64 characters. Clients that turn tools into model function calls can't reliably use a name with spaces or other characters. h3-mcp (okmcp), and nitro-mcp-toolkit on top of it, answer the whole `tools/list` with HTTP 500 when any name breaks the MCP format, so one bad name hides every tool on the server.",
    recommendedReplacement:
      "Rename the tool to at most 64 characters, using only letters, digits, `_`, `-`, and `.`.",
    examples: [
      {
        title: "Use a plain tool name",
        language: "ts",
        filename: "server/mcp/tools/list_order_suggestions.ts",
        invalid:
          "import { defineTool } from 'h3-mcp'\n\ndefineTool({ name: 'list order suggestions', handler })",
        valid:
          "import { defineTool } from 'h3-mcp'\n\ndefineTool({ name: 'list_order_suggestions', handler })",
      },
    ],
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: false,
    docsUrl: "https://modelcontextprotocol.io/specification/2025-11-25/server/tools#tool-names",
  },
  async check(tools, report, ctx) {
    const { nameProblems } = await import("is-mcp-ok");
    for (const tool of tools) {
      const name = tool.name;
      if (!name) continue;
      const advice = nameAdvice(tool, nameProblems(name.value));
      if (!advice) continue;
      report(tool, {
        why: advice.why,
        fix: advice.fix,
        range: name.range,
        confidence: name.source === "file" ? "heuristic-medium" : "heuristic-high",
        fingerprint: definedToolFingerprint(ctx, "mcp/tools/valid-name", tool.file, name.value),
        brief: advice.brief,
        data: { tool: name.value },
        evidence: [
          {
            kind: "ast",
            file: tool.file,
            range: name.range,
            summary:
              name.source === "file"
                ? `The ${tool.library} toolkit names this tool after its file.`
                : `The tool is registered as ${JSON.stringify(name.value)}.`,
          },
        ],
      });
    }
  },
});

function nameAdvice(tool: McpToolDefinition, problems: readonly string[]) {
  const name = tool.name;
  if (!name) return undefined;
  if (!problems.length) return false;
  const problem = problems.join(" and ");
  const origin = name.source === "file" ? " It comes from the file name." : "";
  // h3-mcp checks every name against this pattern before it answers `tools/list`.
  const breaksList =
    (tool.library === "h3-mcp" || tool.library === "nitro-mcp-toolkit") &&
    !/^[\w.-]{1,128}$/.test(name.value);
  const list = breaksList
    ? ` On h3-mcp (okmcp)${tool.library === "nitro-mcp-toolkit" ? ", which nitro-mcp-toolkit serves through," : ""} an invalid name takes down the whole list: \`tools/list\` answers HTTP 500 and the client sees none of the server's tools.`
    : "";
  return {
    why: `MCP tool name ${JSON.stringify(name.value)} ${problem}.${origin}${list} Anthropic's Connectors Directory rejects names over 64 characters, and MCP allows only letters, digits, \`_\`, \`-\`, and \`.\`.`,
    fix:
      name.source === "file"
        ? tool.library === "@vite-hub/mcp"
          ? "Rename or move the tool file so its discovered name is at most 64 letters, digits, `_`, `-`, or `.`."
          : "Rename the file, or set `name` on the definition, to at most 64 letters, digits, `_`, `-`, or `.`."
        : "Rename the tool to at most 64 letters, digits, `_`, `-`, or `.`.",
    brief: `name ${problem}`,
  };
}
