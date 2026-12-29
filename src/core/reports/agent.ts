import { relative } from "pathe";
import type { Diagnostic, DoctorRunResult } from "../primitives.js";
import { REDACTED } from "../internal/evidence-sources.js";
import { SEVERITIES } from "../internal/report-order.js";
import { shellArgument } from "../internal/utils.js";
import { type BudgetGroup, type BudgetHidden, hasHidden, hiddenCounts } from "readerly";
import { agentFramework, REDACTED_NOTE, runArguments } from "./commands.js";
import {
  cliHint,
  codeIndex,
  type CountedRule,
  type DoctorReportContext,
  FULL_PLUGIN_OPTIONS,
  type GroupHint,
  isLocated,
  pluginHint,
  type ProgressiveLayout,
  type ReportGroup,
  reportStatus,
  serializeEvidence,
  serializeEvidenceItem,
} from "./shared.js";

export function agentLayout(
  result: DoctorRunResult,
  context: DoctorReportContext,
  groups: ReportGroup[],
  maxChars: number,
  counted: CountedRule[],
): ProgressiveLayout {
  const plugin = context.surface === "plugin";
  const codes = codeIndex(groups);
  for (const rule of counted) codes[rule.code] = (codes[rule.code] ?? 0) + rule.count;
  const serialize = agentSerializer(result, context, codes);
  const comparison = result.comparison;
  const summary = comparison?.rows.length
    ? {
        ...comparison,
        rows: [],
        rowsHidden: comparison.rows.length,
        more: "Repeat the run with --full or --format json.",
      }
    : comparison;
  const comparisonCost =
    JSON.stringify(comparison ?? null).length - JSON.stringify(summary ?? null).length;
  const complete: AgentFrame = { comparison, workspace: fullWorkspace(result) };
  const compact: AgentFrame = {
    comparison: comparisonCost > 0 ? summary : comparison,
    workspace: compactWorkspace(result) ?? complete.workspace,
  };
  const total = result.diagnostics.length;
  const budgetField = (hidden: BudgetHidden) => ({ maxChars, hidden });
  const parts = groups.map((group) => agentGroupPart(result, group, plugin, maxChars));
  const budgetGroups = parts.map((part) => part.budget);
  const countedItems = counted.map((rule) => ({
    code: rule.code,
    rule: rule.ruleId,
    title: rule.title,
    severity: rule.severity,
    count: rule.count,
    files: rule.files,
    more: plugin ? pluginHint(rule.hint) : cliHint(rule.hint),
    rowsHidden: rule.count,
    diagnostics: [],
  }));
  const countedRows = counted.reduce((sum, rule) => sum + rule.count, 0);
  const countedHidden = { groups: counted.length, rows: countedRows, detail: countedRows };
  const fullBudget = budgetField({
    groups: groups.length + counted.length,
    rows: total,
    detail: total,
  });
  return {
    fixed: serialize(fullBudget, [], compact).length,
    completeSize: parts.reduce(
      (sum, part) => sum + part.completeSize,
      serialize(counted.length ? budgetField(countedHidden) : undefined, [], compact).length +
        Math.max(0, parts.length - 1),
    ),
    groups: budgetGroups,
    render(shown, hints) {
      const items: object[] = parts.flatMap((part, index) => {
        const state = shown[index];
        if (!state.header) return [];
        return [
          {
            ...part.head(hints[index], part.budget.rows.length - state.rows),
            diagnostics: state.detail ? part.details : part.rows.slice(0, state.rows),
          },
        ];
      });
      const hidden = hiddenCounts(budgetGroups, shown);
      hidden.groups += counted.length;
      hidden.rows += countedRows;
      hidden.detail += countedRows;
      let budget = hasHidden(hidden) ? budgetField(hidden) : undefined;
      let report = serialize(budget, items, compact);
      if (report.length >= maxChars) return report;
      for (const item of countedItems) {
        const nextBudget = budgetField({ ...hidden, groups: hidden.groups - 1 });
        const next = serialize(nextBudget, [...items, item], compact);
        if (next.length > maxChars) continue;
        items.push(item);
        hidden.groups--;
        budget = nextBudget;
        report = next;
      }
      let frame = compact;
      for (const key of ["comparison", "workspace"] as const) {
        if (frame[key] === complete[key]) continue;
        const restored = { ...frame, [key]: complete[key] };
        const next = serialize(budget, items, restored);
        if (next.length > maxChars) continue;
        frame = restored;
        report = next;
      }
      return report;
    },
  };
}

/** The parts of the head an over-budget agent report shortens to leave room for findings. */
interface AgentFrame {
  comparison: DoctorRunResult["comparison"];
  workspace: ReturnType<typeof fullWorkspace>;
}

function fullWorkspace(result: DoctorRunResult): {
  packages: object[] | undefined;
  packagesHidden?: number;
  more?: string;
  rulePacks: object[] | undefined;
} {
  return { packages: result.workspacePackages, rulePacks: result.rulePacks };
}

/** A workspace's package list and each Rule Pack's activating roots as counts. */
function compactWorkspace(result: DoctorRunResult): AgentFrame["workspace"] | undefined {
  const packages = result.workspacePackages ?? [];
  if (packages.length <= 1) return undefined;
  return {
    packages: [],
    packagesHidden: packages.length,
    more: "Repeat the run with --full or --format json.",
    rulePacks: result.rulePacks?.map((pack) => ({
      ...pack,
      activatedBy: [],
      activatedByHidden: pack.activatedBy.length,
    })),
  };
}

function jsonItemSize(value: unknown): number {
  return JSON.stringify(value).length + 1;
}

/** The commands an agent report gives, which a plugin report leaves out. */
function agentCommands(result: DoctorRunResult, context: DoctorReportContext) {
  if (context.surface === "plugin")
    return { commandArgs: undefined, commands: undefined, placeholders: undefined };
  const commandArgs = {
    explain: [
      "vite-doctor",
      "explain",
      "<code>",
      "--framework",
      agentFramework(result, context),
      ...(context.configFile ? ["--config", context.configFile] : []),
      ...(context.runOptions?.hostExtensions ? ["--host-extensions"] : []),
      "--format",
      "agent",
    ],
    verify: runArguments(result, context, { rules: "<rule>", format: "agent" }),
    rerun: runArguments(result, context, { format: "agent" }),
    more: runArguments(result, context, { rules: null, format: "agent" }),
    full: runArguments(result, context, { full: true, format: "agent" }),
  };
  const commands = Object.fromEntries(
    Object.entries(commandArgs).map(([name, args]) => [name, args.map(shellArgument).join(" ")]),
  );
  const placeholders = commandArgs.rerun.some((arg) => arg.includes(REDACTED))
    ? { [REDACTED]: REDACTED_NOTE }
    : undefined;
  return { commandArgs, commands, placeholders };
}

/** Renders the agent report around the group items it is given, with the budget it states. */
function agentSerializer(
  result: DoctorRunResult,
  context: DoctorReportContext,
  codes: Record<string, number>,
): (
  budget: { maxChars: number; hidden: BudgetHidden } | undefined,
  items: object[],
  frame: AgentFrame,
) => string {
  const status = reportStatus(result);
  const plugin = context.surface === "plugin";
  const { commandArgs, commands, placeholders } = agentCommands(result, context);
  const recovery = plugin
    ? "Rerun the host with the group's more options or pluginOptions.full (use numeric Infinity for maxChars)."
    : "To see what the Report Budget hid, append a group's more items to commandArgs.more, or use commandArgs.full when no more items are given.";
  const live = result.diagnostics.filter((diagnostic) => diagnostic.origin?.live?.length);
  const verifyLive = live.length ? " Verify live findings against the same target." : "";
  const deployment = live.some((diagnostic) => diagnostic.origin?.code === "passes")
    ? ' When origin.code is "passes", check the deployed version and runtime configuration before editing source or redeploying.'
    : "";
  const liveGuidance = verifyLive + deployment;
  return (budget, items, { comparison, workspace }) =>
    `${JSON.stringify({
      schema: "vite-doctor.agent/v3",
      status,
      project: {
        cwd: result.root,
        framework: result.framework,
        workspacePackages: workspace.packages,
        workspacePackagesHidden: workspace.packagesHidden,
        more: workspace.more,
      },
      rulePacks: workspace.rulePacks,
      scope: result.scope,
      summary: result.summary,
      codes,
      budget,
      groups: items,
      fixes: result.fixes,
      comparison,
      evidenceGaps: result.project.evidenceGaps,
      evidenceUsed: result.project.evidenceUsed,
      commands,
      commandArgs,
      placeholders,
      pluginOptions: plugin && budget ? { full: FULL_PLUGIN_OPTIONS } : undefined,
      next:
        status === "clean"
          ? { action: "none" }
          : status === "incomplete"
            ? {
                action: "restore-evidence",
                instruction: `${
                  result.project.evidenceGaps?.map((gap) => gap.message).join(" ") ||
                  "Install project dependencies and run Doctor from the target package before relying on version-specific results."
                }${liveGuidance}`,
              }
            : {
                action: "remediate",
                instruction: `Apply the smallest remediation that resolves each owned diagnostic${plugin ? "" : ", run its focused verification"}, then rerun Doctor.${liveGuidance}${budget ? ` ${recovery}` : ""}`,
              },
    })}\n`;
}

/** A group's item in each form the Report Budget can show it. */
function agentGroupPart(
  result: DoctorRunResult,
  group: ReportGroup,
  plugin: boolean,
  maxChars: number,
) {
  const count = group.diagnostics.length;
  const head = (hint: GroupHint | undefined, rowsHidden: number) => ({
    code: group.code,
    rule: group.ruleId,
    title: group.title,
    severity: group.severity,
    confidence: group.confidence,
    count,
    docs: group.docs,
    remediation: group.fix,
    evidence: group.evidence.length
      ? group.evidence.map((entry) => ({
          ...serializeEvidenceItem(result, entry.item),
          ...(entry.count < count ? { diagnostics: entry.count } : {}),
        }))
      : undefined,
    more: hint && (plugin ? pluginHint(hint) : hint === "full" ? undefined : cliHint(hint)),
    rowsHidden: rowsHidden || undefined,
  });
  const rows = itemsWithin(group.diagnostics, maxChars, (item) => agentRow(result, item));
  const details = itemsWithin(group.diagnostics, maxChars, (item) => agentDetail(result, item));
  const completeHeader = JSON.stringify({ ...head(undefined, 0), diagnostics: [] });
  const budget: BudgetGroup = {
    tier: SEVERITIES.indexOf(group.severity),
    header: jsonItemSize({
      ...head({ rules: group.ruleId, full: true }, count),
      diagnostics: [],
    }),
    rows: rows.costs,
    detail: details.size - rows.size,
  };
  return {
    head,
    rows: rows.items,
    details: details.items,
    completeSize: completeHeader.length + details.size - 1,
    budget,
  };
}

/**
 * Serializes Diagnostics until their total size passes `maxChars`. The plan stops before it reaches
 * a later one, so those only count, at an infinite cost.
 */
function itemsWithin(
  diagnostics: Diagnostic[],
  maxChars: number,
  serialize: (diagnostic: Diagnostic) => object,
) {
  const items: object[] = [];
  const costs = Array.from(diagnostics, () => Infinity);
  let size = 0;
  for (const [index, diagnostic] of diagnostics.entries()) {
    const item = serialize(diagnostic);
    items.push(item);
    costs[index] = jsonItemSize(item);
    size += costs[index];
    if (size > maxChars) break;
  }
  return { items, costs, size };
}

function agentLocation(result: DoctorRunResult, diagnostic: Diagnostic) {
  return {
    path: relative(result.root, diagnostic.file) || ".",
    line: diagnostic.range?.line,
    column: diagnostic.range?.column,
  };
}

/** A Diagnostic's row: where it is or what it is about, and the Rule's brief or its message. */
function agentRow(result: DoctorRunResult, diagnostic: Diagnostic) {
  return {
    location:
      isLocated(result.root, diagnostic) || !diagnostic.subject
        ? agentLocation(result, diagnostic)
        : undefined,
    subject: diagnostic.subject,
    origin: diagnostic.origin,
    ...(diagnostic.brief ? { brief: diagnostic.brief } : { message: diagnostic.why }),
    fixSafety: diagnostic.fix?.kind,
  };
}

function agentDetail(result: DoctorRunResult, diagnostic: Diagnostic) {
  return {
    fingerprint: diagnostic.fingerprint,
    location: agentLocation(result, diagnostic),
    subject: diagnostic.subject,
    origin: diagnostic.origin,
    brief: diagnostic.brief,
    message: diagnostic.why,
    fixSafety: diagnostic.fix?.kind,
    remediation: diagnostic.diagnostic.fix,
    evidence: serializeEvidence(result, diagnostic),
    data: diagnostic.data,
    editPlan: diagnostic.fix,
    related: diagnostic.related?.map((item) => ({
      path: relative(result.root, item.file),
      line: item.range?.line,
      column: item.range?.column,
      message: item.message,
    })),
  };
}
