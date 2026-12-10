import {
  resolvedBaselineDiagnosticMetadata,
  runtimeFrameworkDiagnosticMetadata,
  workspaceDiagnosticMetadata,
} from "../../../src/core/diagnostic-metadata.js";
import {
  diagnosticDocumentationMetadata,
  type DiagnosticDocumentationOverride,
} from "../metadata.js";
import { githubSourceUrl } from "./repo.js";
import type { DiagnosticDocument, RuleDocument, RuleFix } from "./types.js";

type CoreDiagnostic = Omit<
  DiagnosticDocument,
  "pack" | "sourceUrl" | "rulePath" | "fixable" | "examples" | "path" | "key"
> & { fixable?: RuleFix };

/** Fills what every Doctor-owned Diagnostic page shares. */
function coreDiagnostic({ fixable = "no", ...diagnostic }: CoreDiagnostic): DiagnosticDocument {
  return {
    ...diagnostic,
    title: `${diagnostic.code}: ${diagnostic.title}`,
    pack: "vite-doctor/core",
    sourceUrl: githubSourceUrl(diagnostic.source),
    rulePath: "",
    fixable,
    examples: [],
    path: `/diagnostics/${diagnostic.code}`,
    key: `diagnostics/${diagnostic.code}.md`,
  };
}

function ruleDiagnosticDocuments(rules: readonly RuleDocument[]): DiagnosticDocument[] {
  const overrides: Partial<Record<string, DiagnosticDocumentationOverride>> =
    diagnosticDocumentationMetadata;
  return rules.flatMap((rule) =>
    rule.diagnosticCodes.flatMap((code) => {
      const override = overrides[code];
      if (override?.omitPage) return [];
      const path = `/diagnostics/${code}`;
      return [
        {
          code,
          title: `${code}: ${override?.title ?? rule.title}`,
          description: override?.description ?? rule.description,
          why: override?.why ?? rule.why,
          fix: override?.fix ?? rule.recommendedReplacement,
          docsUrl: rule.docsUrl,
          ruleId: rule.id,
          pack: rule.pack,
          severity: override?.severity ?? rule.severity,
          category: rule.category,
          framework: rule.framework,
          source: rule.source,
          sourceUrl: rule.sourceUrl,
          rulePath: rule.path,
          fixable: rule.fixable,
          examples: override?.examples ?? rule.examples,
          path,
          key: `${path.slice(1)}.md`,
        },
      ];
    }),
  );
}

const workspaceDiagnosticDocuments: DiagnosticDocument[] = workspaceDiagnosticMetadata.map(
  (diagnostic) =>
    coreDiagnostic({
      ...diagnostic,
      docsUrl: "",
      source: "src/core/internal/workspace-graph.ts",
    }),
);

// Diagnostics Doctor reports about itself, in the order their pages are listed.
const coreDiagnosticDocuments: DiagnosticDocument[] = [
  coreDiagnostic({
    ...resolvedBaselineDiagnosticMetadata,
    docsUrl: "https://vite-doctor.onmax.me/cli",
    source: "src/core/internal/diagnostics.ts",
  }),
  coreDiagnostic({
    ...runtimeFrameworkDiagnosticMetadata,
    docsUrl: "https://vite-doctor.onmax.me/vite",
    framework: "vite",
    source: "src/core/internal/runtime-diagnostics.ts",
  }),
  coreDiagnostic({
    code: "DOC0022",
    title: "Resolve the runtime graph",
    description:
      "Doctor could not identify an exact Nuxt, Nitro, H3, or Vue runtime package that governs this project.",
    why: "Version-specific advice is safe only when Doctor can prove which runtime instance the framework owns. Doctor suppresses those diagnostics when package identity, version, or ownership is unresolved.",
    fix: "Install the project dependencies and run Doctor through the project package manager. For computed Nuxt config, make future.compatibilityVersion statically provable or run pnpm nuxt doctor so the Nuxt integration can record the resolved value.",
    docsUrl: "https://vite-doctor.onmax.me/cli",
    ruleId: "doctor/inventory/unresolved-runtime",
    severity: "warn",
    category: "inventory",
    framework: "nuxt",
    source: "src/core/internal/diagnostics.ts",
  }),
  coreDiagnostic({
    code: "DOC0031",
    title: "Remove unused config suppressions",
    description:
      "A `suppressions` entry in the Doctor config matched no Diagnostic during a full Doctor Run.",
    why: "A suppression that matches nothing hides no finding, but it still hides any future Diagnostic that matches its Rule, file, or fingerprint. Doctor reports it only for full runs of the suppressed Rule: changed-file runs, Rule selections, analyses-only runs, and disabled or inactive Rules never report this Diagnostic. Entries whose `file` Doctor did not analyze, because it is excluded or could not be parsed, are reported only when that exact path no longer exists. Entries without a `ruleId` are reported only for `auto` runs that turn no Rule off, and they never hide this Diagnostic.",
    fix: "Delete the reported entry from `suppressions` in `doctor.config.*`, `nuxt.config.ts`, or the Vite plugin options.",
    docsUrl: "https://vite-doctor.onmax.me/cli",
    ruleId: "doctor/config/unused-suppression",
    severity: "info",
    category: "config",
    source: "src/core/internal/unused-suppressions.ts",
  }),
  coreDiagnostic({
    code: "DOC0038",
    title: "Review the default doctor.config.json",
    description:
      "The project's `doctor.config.json` selects nothing beyond Doctor's defaults: it is empty, or holds only empty `rules`, `overrides`, `suppressions`, or `exclude`, or `extends: \"auto\"`.",
    why: "Doctor activates Rule Packs from the project's dependencies. It only reports this Diagnostic for automatically discovered files whose removal preserves this run's settings, and it cannot see scripts or CI jobs that pass the file with `--config`. It skips changed-file runs, Rule selections, and analyses-only runs. `include: []` and `extends: []` are not defaults: they select no files or no Rules.",
    fix: "`doctor.config.json` restates Doctor's defaults; delete it unless a script or CI job passes it with `--config`. Add a Doctor config only when it changes rules, per-path overrides, suppressions, include or exclude globs, or Config Extends presets.",
    docsUrl: "https://vite-doctor.onmax.me/cli",
    ruleId: "doctor/config/default-config-file",
    severity: "info",
    category: "config",
    source: "src/core/internal/diagnostics.ts",
  }),
  coreDiagnostic({
    code: "DOC0033",
    title: "Remove or fill the empty Vue component",
    description: "A .vue file in the project contains only whitespace.",
    why: "Vue's SFC compiler rejects a component without a <template> or <script>, so any build that imports or routes the file fails. Doctor reports the file instead of treating it as missing evidence, because there is nothing in it to analyze.",
    fix: "Delete the file if the component is no longer needed, or give it a <template> or <script> block.",
    docsUrl: "https://vuejs.org/api/sfc-spec.html",
    ruleId: "doctor/inventory/empty-sfc",
    severity: "warn",
    category: "inventory",
    framework: "vue",
    source: "src/core/internal/facts.ts",
  }),
  coreDiagnostic({
    code: "DOC0036",
    title: "Remove unused inline suppressions",
    description:
      "An inline `doctor-disable` directive names a Rule that ran on the file and reported nothing the directive covers.",
    why: "A directive that suppresses nothing still hides any future Diagnostic of that Rule on the lines it covers. Doctor reports a Rule ID only when a file Rule ran on the file in this Doctor Run. Workspace and manifest Rules do not provide per-file coverage. Changed-file runs report only directives inside the change. Diagnostics hidden by the severity threshold, a baseline, or a config suppression still count as matched. `*` directives are never reported.",
    fix: "Apply the safe fix when available, or remove the reported Rule ID by hand. When removing the last ID, keep any SAFETY note and make sure the edit does not change what other directives suppress.",
    docsUrl: "https://vite-doctor.onmax.me/cli",
    ruleId: "doctor/inline/unused-suppression",
    severity: "info",
    category: "suppression",
    source: "src/core/internal/unused-suppressions.ts",
    fixable: "safe",
  }),
  coreDiagnostic({
    code: "DOC0037",
    title: "Fix unknown Rule IDs in inline suppressions",
    description:
      "An inline `doctor-disable` directive names a Rule ID that no Rule in its Rule Pack has, or a Diagnostic Code instead of a Rule ID.",
    why: "Directives match Rule IDs only, so a removed or renamed Rule ID, or a Diagnostic Code such as `VITE0009`, suppresses nothing. Doctor reports an ID only when a loaded Rule Pack owns its namespace, so directives for Rule Packs that are not active in this Doctor Run stay unreported.",
    fix: "For a Diagnostic Code, write the Rule ID the message names if the Diagnostic should stay suppressed. Otherwise remove the ID, using the safe fix when available.",
    docsUrl: "https://vite-doctor.onmax.me/cli",
    ruleId: "doctor/inline/unknown-suppression-rule",
    severity: "info",
    category: "suppression",
    source: "src/core/internal/unused-suppressions.ts",
    fixable: "safe",
  }),
  coreDiagnostic({
    code: "DOC0045",
    title: "Give each inline suppression a reason",
    description:
      "An inline `doctor-disable` or `doctor-disable-next-line` directive has no reason after ` -- `.",
    why: "A reason tells the next reader, and the agent that fixes the code, why the Diagnostic does not apply. Doctor ignores a directive without one, so the Diagnostics it names are still reported. Text after the Rule IDs without ` -- ` is not a reason, and neither is a Rule list with spaces after its commas.",
    fix: "Write the reason after the Rule IDs, as in `doctor-disable-next-line nitro/server/no-browser-api -- runs in the page`. Separate several Rule IDs with commas and no spaces.",
    docsUrl: "https://vite-doctor.onmax.me/cli",
    ruleId: "doctor/inline/missing-suppression-reason",
    severity: "warn",
    category: "suppression",
    source: "src/core/internal/unused-suppressions.ts",
  }),
];

export function collectDiagnosticDocuments(rules: readonly RuleDocument[]): DiagnosticDocument[] {
  return [
    ...ruleDiagnosticDocuments(rules),
    ...workspaceDiagnosticDocuments,
    ...coreDiagnosticDocuments,
  ];
}
