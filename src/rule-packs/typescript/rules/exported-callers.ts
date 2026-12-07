import { setParent, walk, type Node } from "../../../core/ast.js";
import { codeForRuleId, createRule, diagnosticForCode } from "../../../core/index.js";
import { doctorInternalDiagnostics } from "../../../core/internal-diagnostic-handles.js";
import { canReportFromWorkspace } from "../../../core/internal/rule-execution.js";
import { analyzeScript, scopeDialect } from "../../../core/internal/script-scope.js";
import { closedFunctions, type CallerSetCheck } from "./caller-sets.js";
import { callerProvenGuardCheck } from "./no-caller-proven-guard.js";
import { probeOnOwnedValueCheck } from "./no-probe-on-owned-value.js";
import { realmProbeOnJsonCheck } from "./no-realm-probe-on-json.js";
import { deadParameterDefaultCheck, unpassedParameterCheck } from "./no-dead-parameter-default.js";
import { diagnosticCodesByRuleId, diagnostics } from "../diagnostics.js";

const TYPESCRIPT_FILE = /\.(?:[cm]?ts|tsx)$/;
const checks: readonly CallerSetCheck[] = [
  deadParameterDefaultCheck,
  unpassedParameterCheck,
  callerProvenGuardCheck,
  probeOnOwnedValueCheck,
  realmProbeOnJsonCheck,
];

/**
 * Runs the caller-set Rules on exported functions. A file Rule sees one file, so it leaves an
 * export open; here Doctor lists the calls in every importer, and a function whose export
 * Doctor traces to all of them gets the same findings as one nothing exports. Findings carry the
 * id of the Rule they belong to, so rule config and suppressions apply to them as usual.
 */
export const traceExportedCallers = createRule({
  meta: {
    id: "typescript/evidence/trace-exported-callers",
    title: "Follow the callers of exported functions",
    description:
      "Run the caller-proof Rules on an exported function when Doctor can list every file that imports it.",
    why: "A file Rule sees one file, so it must treat an export as callable from anywhere. Doctor lists the importers of an export from the whole run, following barrels and renames. When the file is no package entry, no importer passes the binding on as a value or spreads its arguments, and no dynamic import, test, Vue component, unresolved import, or Nuxt auto-import could add a caller, the export has the same closed caller set as a function nothing exports. Findings carry the id of the Rule they belong to (TS0025 to TS0029), and an importer's arguments are proven from that importer's own syntax, never from a declared type.",
    recommendedReplacement:
      "Act on the finding of the Rule it names. An agent should keep a function exported when a caller outside the repository could import it, even if Doctor reports none.",
    examples: [
      {
        title: "Every importer passes the memo",
        language: "ts",
        framework: "vite",
        filename: "src/lib.ts",
        files: {
          "package.json": '{"name":"app","private":true,"type":"module"}',
          "src/a.ts": "import { clone } from './lib'\nclone({}, new WeakMap())",
        },
        invalid:
          "export function clone(value: object, memo = new WeakMap()) { return memo.get(value) }",
        valid:
          "export function clone(value: object, memo: WeakMap<object, unknown>) { return memo.get(value) }",
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: false,
    execution: "workspace",
    runsWith: checks.map((check) => check.ruleId),
    requires: { script: true, crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["facts", "graph"],
    cost: "medium",
    docsUrl: "https://vite-doctor.onmax.me/typescript#remove-parameters-no-call-uses",
  },
  create(ctx) {
    return {
      async onWorkspaceEnd() {
        const paths = (await ctx.inventory.sourcePaths()).filter((path) =>
          TYPESCRIPT_FILE.test(path),
        );
        const active = new Map(
          paths.map((path) => [
            path,
            canReportFromWorkspace(ctx, path)
              ? checks.filter((check) => canReportFromWorkspace(ctx, path, check.ruleId))
              : [],
          ]),
        );
        if (![...active.values()].some((list) => list.length > 0)) return;
        const usage = await ctx.inventory.exportUsage();
        const reportFor = (
          ruleId: string,
          path: string,
          text: string,
          node: Node,
          why: string,
          fix: string,
        ) => {
          const code = codeForRuleId(diagnosticCodesByRuleId, ruleId);
          const diagnostic = code && diagnosticForCode(diagnostics, code);
          if (!diagnostic) throw doctorInternalDiagnostics.DOC0013({ ruleId });
          ctx.report(diagnostic({ why, fix }), {
            ruleId,
            file: path,
            range: ctx.helpers.rangeFromOffsets(path, text, node.start, node.end),
            category: "evidence",
          });
        };
        for (const [path, wanted] of active) {
          const text = wanted.length > 0 ? ctx.fs.readText(path) : undefined;
          if (!text?.includes("export")) continue;
          const here = wanted.filter((check) => !check.prefilter || text.includes(check.prefilter));
          if (here.length === 0) continue;
          const program = analyzeScript(text, scopeDialect(path))?.ast;
          if (!program) continue;
          walk(program, (node, parent) => {
            if (parent) setParent(node, parent);
          });
          closedFunctions(
            program,
            (fn) => here.some((check) => check.wanted(fn)),
            (fn, set, sets, evidence) => {
              if (!set.exported) return;
              for (const check of here) {
                if (!check.wanted(fn)) continue;
                check.visit(fn, set, sets, evidence, text, (node, why, fix) =>
                  reportFor(check.ruleId, path, text, node, why, fix),
                );
              }
            },
            (name) => usage.of(path, name),
          );
        }
      },
    };
  },
});
