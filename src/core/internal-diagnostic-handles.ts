import { defineDiagnostics } from "nostics";
import type { UnknownRuleHookReason } from "./internal/rule-hooks.js";

const definitions = {
  codes: {
    DOC0012: {
      why: (params: { code: string }) => `Duplicate Doctor diagnostic code "${params.code}".`,
      fix: (params: { code: string }) =>
        `Assign a unique Diagnostic Code instead of registering "${params.code}" twice.`,
    },
    DOC0013: {
      why: (params: { ruleId: string; code?: string }) =>
        params.code
          ? `No Doctor diagnostic handle is registered for rule "${params.ruleId}" and code "${params.code}".`
          : `No Doctor diagnostic code is registered for rule "${params.ruleId}".`,
      fix: "Register a Diagnostic Code for the rule before it can report diagnostics.",
    },
    DOC0014: {
      why: (params: { ruleId: string }) =>
        `Rule "${params.ruleId}" reported a diagnostic without a nostics name/code.`,
      fix: "Report diagnostics through a registered Doctor nostics handle.",
    },
    DOC0015: {
      why: (params: { pack: string }) =>
        `Rule pack "${params.pack}" must define a recommended preset.`,
      fix: "Add `presets: { recommended: [...] }` to the rule pack. A pack whose Rules are all opt-in lists none.",
    },
    DOC0016: {
      why: (params: { entry: string; override?: boolean } & Partial<PresetSuggestion>) =>
        params.rulePack
          ? presetSuggestion(params.entry, params.rulePack, params.presets)
          : `Invalid Config Extends entry "${params.entry}". Use "pack/preset"${params.override ? "." : ', "auto", or "strict".'}`,
      fix: (params: { override?: boolean }) =>
        params.override
          ? 'Use a rule-pack-qualified preset such as "vite-doctor/vue/recommended".'
          : 'Use a rule-pack-qualified preset such as "vite-doctor/vue/recommended", or "auto" or "strict" for the activated Rule Packs.',
    },
    DOC0017: {
      why: (
        params: { entry: string; pack: string; installed?: string } & Partial<PresetSuggestion>,
      ) =>
        params.rulePack
          ? presetSuggestion(params.entry, params.rulePack, params.presets)
          : `Unknown Rule Pack "${params.pack}" in Config Extends entry "${params.entry}".${params.installed ? ` Installed Rule Packs: ${params.installed}.` : ""}`,
      fix: "Use an installed Rule Pack name or remove the Config Extends entry.",
    },
    DOC0018: {
      why: (params: { entry: string; pack: string; preset: string }) =>
        `Unknown Preset "${params.preset}" for Rule Pack "${params.pack}" in Config Extends entry "${params.entry}".`,
      fix: "Use a Preset exposed by the selected Rule Pack.",
    },
    DOC0019: {
      why: (params: { ruleId: string; severity: string }) =>
        `Invalid severity for rule "${params.ruleId}": ${params.severity}.`,
      fix: 'Use "blocker", "error", "warn", "info", or "off".',
    },
    DOC0020: {
      why: (params: { ruleId: string; reason?: string }) =>
        `Invalid config for rule "${params.ruleId}"${params.reason ? `: ${params.reason}` : "."}`,
      fix: (params: { ruleId: string; doctorRuleIds?: string; unknownRule?: boolean }) =>
        params.doctorRuleIds
          ? `Remove "${params.ruleId}" from the config. Doctor Rule IDs that config can set are ${params.doctorRuleIds}, and they take "off" or a severity string.`
          : params.unknownRule
            ? `Remove "${params.ruleId}" or register a Rule with that ID.`
            : 'Use "off", a severity string, or a [severity, options] tuple.',
    },
    DOC0021: {
      why: (params: { ruleId: string; code?: string }) =>
        params.code
          ? `Diagnostic "${params.code}" for rule "${params.ruleId}" is missing a fix.`
          : `Rule "${params.ruleId}" reported a diagnostic without a fix.`,
      fix: "Provide actionable nostics fix text for every Doctor diagnostic.",
    },
    DOC0041: {
      why: (params: { ruleId: string; code: string }) =>
        `Diagnostic "${params.code}" for rule "${params.ruleId}" repeats its why as its fix, so it names the problem without saying how to resolve it.`,
      fix: "Write the fix as the concrete change that resolves the finding, and keep the problem and its consequence in why.",
    },
    DOC0022: {
      why: (params: { details: string }) =>
        `Doctor could not resolve the governing runtime graph: ${params.details}`,
      fix: "Install project dependencies and run Doctor from the target project package. For computed Nuxt config, make future.compatibilityVersion statically provable or run pnpm nuxt doctor so the Nuxt integration can record the resolved value.",
    },
    DOC0023: {
      why: (params: { pack: string }) =>
        `Rule Pack name "${params.pack}" was registered more than once.`,
      fix: "Give each registered Rule Pack a unique full name so Config Extends resolves one preset owner.",
    },
    DOC0024: {
      why: (params: { entry: string; pack: string; matches: string }) =>
        `Config Extends entry "${params.entry}" matches multiple Rule Packs through the name "${params.pack}": ${params.matches}.`,
      fix: "Use a fully qualified Rule Pack name in Config Extends to select one preset owner. If full names collide, give each registered Rule Pack a unique name.",
    },
    DOC0025: {
      why: (params: { file: string; reason: string }) =>
        `Invalid Doctor baseline "${params.file}": ${params.reason}`,
      fix: "Check the reported reason first. For read errors, check the path and permissions. If packages select the same file, use distinct baseline paths. For outdated baselines, regenerate with a full Doctor Run: vite-doctor . --baseline <file> --update-baseline. Only if the file is damaged or in an unsupported format, fix it or delete it before regenerating. Commit the updated baseline.",
    },
    DOC0026: {
      why: (params: { kind: string; name: string }) =>
        `${params.kind} contributor "${params.name}" was registered more than once.`,
      fix: (params: { kind: string; name: string }) =>
        `Give each ${params.kind.toLowerCase()} contributor a unique name instead of registering "${params.name}" twice.`,
    },
    DOC0027: {
      why: (params: { code: string; owner: string }) =>
        `${params.owner} declares Diagnostic Code "${params.code}", which is not an uppercase prefix followed by four digits.`,
      fix: 'Use a package-owned uppercase Diagnostic Code Prefix followed by four digits, such as "ACME0001".',
    },
    DOC0028: {
      why: (params: { code: string; owner: string; prefix: string }) =>
        `${params.owner} uses Diagnostic Code "${params.code}" with the "${params.prefix}" prefix reserved for built-in Doctor Rule Packs.`,
      fix: "Pick a Diagnostic Code Prefix owned by your package, such as an uppercase abbreviation of the package name, and declare its codes with defineDoctorDiagnostics.",
    },
    DOC0030: {
      why: (params: { ruleId: string; file: string; target: string }) =>
        `File Rule "${params.ruleId}" reported a Diagnostic location in ${params.target} while analyzing ${params.file}, but it does not declare a project report scope.`,
      fix: 'Report on the file being analyzed, or declare meta.reportScope: "project" on the Rule so Doctor gives it whole-project context.',
    },
    DOC0029: {
      why: (params: { entry: string; reason: string }) =>
        `Doctor could not load the Doctor Extension entry "${params.entry}" registered by the host: ${params.reason}`,
      fix: "Make the entry module's default export a Doctor Extension, rebuild the package that registers it, and regenerate host inventory (for Nuxt, run nuxt prepare) before retrying the Doctor Run.",
    },
    DOC0035: {
      why: (params: { index?: number; reason: string; field?: "analyses" | "guards" }) =>
        `Invalid Doctor config at ${params.field ?? "overrides"}${params.index === undefined ? "" : `[${params.index}]`}: ${params.reason}`,
      fix: (params: { field?: "analyses" | "guards" }) =>
        params.field === "analyses"
          ? 'List analyses by name, such as { "analyses": ["dead-code"] }.'
          : params.field === "guards"
            ? 'Give each guard a route glob and the guard function\'s name, such as { "guards": [{ "routes": "/api/admin/**", "guard": "requireAdmin" }] }, with optional "methods" such as ["POST"].'
            : 'Give each override a non-empty `files` array of globs and optional `rules` and `extends`, such as { "files": ["playground/**"], "rules": { "vue/props/no-unused-props": "off" } }.',
    },
    DOC0042: {
      why: (params: { pack: string; key: string; keys: string }) =>
        `Rule pack "${params.pack}" sets activation.${params.key}, which Doctor does not read. Use only ${params.keys}, or set activation: false and select a Preset explicitly.`,
      fix: (params: { keys: string }) =>
        `Use only the activation keys Doctor reads: ${params.keys}. Or set activation: false and select a Preset explicitly.`,
    },
    DOC0034: {
      why: (params: UnknownRuleHook) =>
        `Rule "${params.ruleId}" returned a "${params.hook}" hook from create(), which Doctor never calls on a ${params.execution} Rule, so the Rule would report nothing.`,
      fix: (params: UnknownRuleHook) => unknownRuleHookFix(params),
    },
  },
};

export const doctorInternalDiagnostics = defineDiagnostics(definitions);

/** The fix of a thrown Diagnostic Code when it is the same for every failure. */
export function internalDiagnosticFix(code: string): string | undefined {
  const codes: Readonly<Record<string, { fix: unknown } | undefined>> = definitions.codes;
  const fix = codes[code]?.fix;
  return typeof fix === "string" ? fix : undefined;
}

interface PresetSuggestion {
  entry: string;
  rulePack: string;
  presets: string;
}

function presetSuggestion(entry: string, rulePack: string, presets: string | undefined): string {
  return `Config Extends entry "${entry}" names Rule Pack "${rulePack}" without a Preset. Use "${entry}/recommended" (Presets: ${presets}).`;
}

interface UnknownRuleHook {
  ruleId: string;
  hook: string;
  execution: string;
  reason: UnknownRuleHookReason;
  suggestion?: string;
}

function unknownRuleHookFix(params: UnknownRuleHook): string {
  switch (params.reason) {
    case "lifecycle-on-file":
      return 'Lifecycle hooks run only on workspace and manifest Rules. Set meta.execution to "workspace" or "manifest", or do the work in create() and node visitors.';
    case "node-on-lifecycle":
      return 'Script, SFC and template visitors run only on file Rules. Set meta.execution to "file" (the default), or read the sources from a lifecycle hook.';
    case "unknown":
      return `${params.suggestion ? `Did you mean "${params.suggestion}"? ` : ""}Script hooks are oxc ESTree node types such as CallExpression, optionally with ":exit". Template hooks go under template and are root, element, attribute, directive, text, interpolation, or comment. Lifecycle hooks are SFC, onWorkspaceStart, onProjectStart, NuxtManifest, onProjectEnd, and onWorkspaceEnd.`;
  }
}

/** Builds the DOC0020 error a rule throws for each malformed option of `ruleId`. */
export function invalidRuleOptions(ruleId: string) {
  return (reason: string) => doctorInternalDiagnostics.DOC0020({ ruleId, reason });
}
