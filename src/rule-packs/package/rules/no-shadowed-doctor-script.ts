import { satisfies } from "semver";
import { createRule } from "../../../core/index.js";
import { isRecord } from "../../../core/internal/utils.js";
import { diagnostics } from "../diagnostics.js";
import {
  declaredPackageManager,
  inRunScope,
  manifestPropertyRange,
  packageWorkspace,
} from "../manifests.js";

const RULE_ID = "package/no-shadowed-doctor-script";

export const noShadowedDoctorScript = createRule({
  meta: {
    id: RULE_ID,
    title: "Name the Doctor script so pnpm and npm do not shadow it",
    description:
      'Find a package.json script named "doctor" in a project that uses pnpm or npm, whose built-in `doctor` command runs instead of the script when it is called without `run`.',
    why: "npm and versions of pnpm with a built-in `doctor` command run the installation check instead of the script when called without `run`. An agent or a developer who types the short form, or reads it in a document, gets an unrelated installation report and no diagnosis of the code.",
    recommendedReplacement:
      'Rename the script, for example to "check:doctor" or "vite-doctor", and update the documents and CI that call it. Calling it as `pnpm run doctor` also works but leaves the short form that misfires.',
    examples: [
      {
        title: "Give the script a name no package manager owns",
        language: "json",
        filename: "package.json",
        files: { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" },
        invalid: '{ "scripts": { "doctor": "vite-doctor ." } }',
        valid: '{ "scripts": { "check:doctor": "vite-doctor ." } }',
      },
    ],
    category: "configuration",
    severity: "warn",
    confidence: "manifest-backed",
    fixable: "suggestion",
    diagnosticCodes: ["PKG0010"],
    execution: "manifest",
    cacheScope: "run",
    consumesEvidence: ["manifest"],
    docsUrl: "https://docs.npmjs.com/cli/commands/npm-doctor",
  },
  create(ctx) {
    return {
      onProjectStart() {
        const workspace = packageWorkspace(ctx);
        for (const item of workspace.packages) {
          const scripts = item.manifest.scripts;
          if (!inRunScope(item) || !isRecord(scripts) || typeof scripts.doctor !== "string")
            continue;
          const script = scripts.doctor;
          const manager = declaredPackageManager(ctx, item);
          if (manager?.name !== "pnpm" && manager?.name !== "npm") continue;
          if (
            manager.name === "pnpm" &&
            manager.version !== undefined &&
            !satisfies(manager.version, ">=7.14.0 <11.0.0-0 || >=11.14.0")
          )
            continue;
          const range =
            manifestPropertyRange(ctx, item.file, item.text, ["scripts", "doctor"]) ??
            ctx.helpers.rangeFromOffsets(item.file, item.text, 0, 0);
          const unknownPnpmVersion = manager.name === "pnpm" && manager.version === undefined;
          const why = unknownPnpmVersion
            ? `scripts.doctor is "${script}". On pnpm 7.14 to 10 and 11.14 or later, \`pnpm doctor\` runs pnpm's built-in installation check, not this script. Doctor found pnpm from ${manager.source}, which does not record the version, so check \`pnpm --version\`.`
            : `scripts.doctor is "${script}", but \`${manager.name} doctor\` runs ${manager.name}'s built-in installation check, not this script. Only \`${manager.name} run doctor\` reaches it. The project uses ${manager.name} (${manager.source}).`;
          ctx.report(
            diagnostics.PKG0010({
              why,
              fix: `Rename the script, for example to "check:doctor", and update the documents and CI that call \`${manager.name} doctor\`.`,
              sources: [`${item.file}:${range.line}:${range.column}`],
            }),
            {
              ruleId: RULE_ID,
              severity: ctx.severity,
              category: "configuration",
              file: item.file,
              range,
              confidence: unknownPnpmVersion ? "heuristic-medium" : "manifest-backed",
              evidence: [
                {
                  kind: "manifest",
                  file: item.file,
                  range,
                  summary: `scripts.doctor exists and the project uses ${manager.name} (${manager.source}).`,
                },
              ],
            },
          );
        }
      },
    };
  },
});
