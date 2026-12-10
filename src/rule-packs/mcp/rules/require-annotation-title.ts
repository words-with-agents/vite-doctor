import { createRule } from "../../../core/index.js";
import { diagnostics } from "../diagnostics.js";
import {
  annotationsEvidence,
  collectMcpTools,
  definedToolFingerprint,
  toolLabel,
  type McpToolDefinition,
} from "./shared.js";

export const requireAnnotationTitle = createRule({
  meta: {
    id: "mcp/tools/require-annotation-title",
    title: "Give every MCP tool an annotations.title",
    description: "Report MCP tools whose annotations have no human-readable title.",
    why: "MCP has carried a tool's display name in `annotations.title` since the 2025-03-26 revision; the top-level `title` arrived in 2025-06-18, so clients on the older revision never see it. Anthropic's Connectors Directory review asks every tool for a title and hint annotations. nitro-mcp-toolkit and @nuxtjs/mcp-toolkit fill the top-level `title` from the file name and pass `annotations` through as written, so a file-discovered tool ships without `annotations.title` unless you add it.",
    recommendedReplacement:
      "Set `annotations.title` to the same human-readable name as the top-level `title`.",
    examples: [
      {
        title: "Name the tool in its annotations",
        language: "ts",
        filename: "server/mcp/tools/get_kpis.ts",
        invalid:
          "import { defineMcpTool } from 'nitro-mcp-toolkit'\n\nexport default defineMcpTool({\n  name: 'get_kpis',\n  title: 'Get KPIs',\n  annotations: { readOnlyHint: true },\n  handler: () => kpis(),\n})",
        valid:
          "import { defineMcpTool } from 'nitro-mcp-toolkit'\n\nexport default defineMcpTool({\n  name: 'get_kpis',\n  title: 'Get KPIs',\n  annotations: { title: 'Get KPIs', readOnlyHint: true },\n  handler: () => kpis(),\n})",
      },
    ],
    category: "tools",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    diagnosticCodes: ["MCP0001"],
    docsUrl: "https://claude.com/docs/connectors/building/review-criteria#provide-tool-annotations",
    execution: "workspace",
    cacheScope: "none",
    requires: { crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["ast"],
    cost: "medium",
  },
  create(ctx) {
    return {
      async onWorkspaceEnd() {
        for (const tool of await collectMcpTools(ctx)) {
          const advice = titleAdvice(tool);
          if (!advice) continue;
          ctx.report(diagnostics.MCP0001({ why: advice.why, fix: advice.fix }), {
            ruleId: "mcp/tools/require-annotation-title",
            severity: ctx.severity,
            category: "tools",
            file: tool.file,
            range: annotationsRange(tool),
            confidence: "heuristic-high",
            fingerprint: tool.name
              ? definedToolFingerprint(
                  ctx,
                  "mcp/tools/require-annotation-title",
                  tool.file,
                  tool.name.value,
                )
              : undefined,
            brief: advice.brief,
            data: tool.name ? { tool: tool.name.value } : undefined,
            evidence: annotationsEvidence(tool),
          });
        }
      },
    };
  },
});

function titleAdvice(tool: McpToolDefinition) {
  const missing = missingTitle(tool);
  if (missing !== true) return missing;
  const topLevel = tool.title
    ? tool.title.source === "file"
      ? ` Its top-level title "${tool.title.value}" comes from the file name, and the toolkit doesn't copy it into the annotations.`
      : ` It has a top-level title "${tool.title.value}", which clients on the 2025-03-26 revision do not read because they only know \`annotations.title\`.`
    : " Clients that read `annotations.title` show only the bare tool name.";
  const suggested = tool.title?.value ?? "<Human-readable name>";
  return {
    why: `MCP tool ${toolLabel(tool)} has no non-empty string in \`annotations.title\`.${topLevel} Anthropic's Connectors Directory review asks every tool for a \`title\` and hint annotations.`,
    fix:
      tool.annotations.state === "absent"
        ? `Add \`annotations: { title: ${JSON.stringify(suggested)} }\`. Then set \`readOnlyHint: true\` if the tool only reads, or \`destructiveHint: true\` if it changes or deletes data (mcp/tools/require-safety-hint reports a tool with neither).`
        : `Add \`title: ${JSON.stringify(suggested)}\` to the tool's annotations.`,
    brief: `no annotations.title; add title: ${JSON.stringify(suggested)}`,
  };
}

/** Whether the definition has no `annotations.title`; `undefined` when Doctor can't resolve it. */
function missingTitle(tool: McpToolDefinition): boolean | undefined {
  const { annotations } = tool;
  if (annotations.state === "partial") return undefined;
  const title = annotations.state === "resolved" ? annotations.values.get("title") : undefined;
  if (title?.state === "unknown") return undefined;
  return !(
    title?.state === "resolved" &&
    typeof title.value === "string" &&
    title.value.trim().length > 0
  );
}

function annotationsRange(tool: McpToolDefinition) {
  return tool.annotations.state === "absent" ? tool.callee : tool.annotations.range;
}
