import { createAnnotationRule, toolLabel, type McpToolDefinition } from "./shared.js";

const SAFETY_BRIEF = "neither readOnlyHint nor destructiveHint is true";

/** The fix `is-mcp-ok` gives a served tool with the same hints, so Doctor and is-mcp-ok agree. */
async function hintFix(readOnlyHint: unknown, destructiveHint: unknown) {
  const { checkMcpToolList } = await import("is-mcp-ok");
  const [found] = checkMcpToolList(
    [{ name: "tool", annotations: { readOnlyHint, destructiveHint } }],
    {
      codes: ["MCP0002"],
    },
  );
  return found.fix;
}

export const requireSafetyHint = createAnnotationRule({
  meta: {
    id: "mcp/tools/require-safety-hint",
    title: "Declare whether an MCP tool reads or changes data",
    description:
      "Report MCP tools whose annotations set neither `readOnlyHint` nor `destructiveHint` to true.",
    why: "Clients decide from these hints whether a tool may run without asking. MCP's defaults are `readOnlyHint: false` and `destructiveHint: true`, so a tool that sets neither is treated as one that may destroy data and Claude asks before every call. Anthropic's Connectors Directory review asks each tool to set `readOnlyHint: true` or `destructiveHint: true`. A tool that sets both to `false` (it writes but only adds) is valid MCP and is still reported, because the directory review does not accept it; turn the rule off for that tool if you do not publish to the directory.",
    recommendedReplacement:
      "Set `readOnlyHint: true` on a tool that only reads, or `destructiveHint: true` on one that changes or deletes data.",
    examples: [
      {
        title: "Mark a read-only tool",
        language: "ts",
        filename: "server/mcp/tools/list_drops.ts",
        invalid:
          "import { defineMcpTool } from 'nitro-mcp-toolkit'\n\nexport default defineMcpTool({\n  name: 'list_drops',\n  title: 'List drops',\n  annotations: { title: 'List drops' },\n  handler: () => listDrops(),\n})",
        valid:
          "import { defineMcpTool } from 'nitro-mcp-toolkit'\n\nexport default defineMcpTool({\n  name: 'list_drops',\n  title: 'List drops',\n  annotations: { title: 'List drops', readOnlyHint: true },\n  handler: () => listDrops(),\n})",
      },
    ],
  },
  advice: safetyAdvice,
});

async function safetyAdvice(tool: McpToolDefinition) {
  const { annotations } = tool;
  if (annotations.state === "partial") return undefined;
  const hints =
    annotations.state === "resolved"
      ? [annotations.values.get("readOnlyHint"), annotations.values.get("destructiveHint")]
      : [];
  if (hints.some((hint) => hint?.state === "resolved" && hint.value === true)) return false;
  if (hints.some((hint) => hint?.state === "unknown")) return undefined;
  return {
    why: `MCP tool ${toolLabel(tool)} sets neither \`readOnlyHint\` nor \`destructiveHint\` to true. Anthropic's Connectors Directory requires \`readOnlyHint: true\` for read-only tools or \`destructiveHint: true\` for tools that modify or delete data.`,
    fix: await hintFix(
      hints[0]?.state === "resolved" ? hints[0].value : undefined,
      hints[1]?.state === "resolved" ? hints[1].value : undefined,
    ),
    brief: SAFETY_BRIEF,
  };
}
