import { resolve } from "pathe";
import { createRule } from "../../../core/index.js";
import { invalidRuleOptions } from "../../../core/internal-diagnostic-handles.js";
import { isRecord } from "../../../core/internal/utils.js";
import { repositoryScripts, runScripts } from "../agent-docs.js";
import { diagnostics } from "../diagnostics.js";

const RULE_ID = "package/agent-areas";

interface Area {
  name: string;
  paths: string[];
  doc: string;
  check: string;
}

function isStrings(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string")
  );
}

function readAreas(options: unknown): Area[] {
  if (options === undefined) return [];
  const invalid = invalidRuleOptions(RULE_ID);
  if (!isRecord(options) || Object.keys(options).some((key) => key !== "areas"))
    throw invalid("options must be an object with `areas`");
  if (!Array.isArray(options.areas)) throw invalid("`areas` must be an array");
  return options.areas.map((area: unknown, index) => {
    if (
      !isRecord(area) ||
      typeof area.name !== "string" ||
      !isStrings(area.paths) ||
      typeof area.doc !== "string" ||
      typeof area.check !== "string"
    )
      throw invalid(
        `\`areas[${index}]\` must have a \`name\`, a non-empty \`paths\` array of globs, a \`doc\` path and a \`check\` command or script name`,
      );
    return { name: area.name, paths: area.paths, doc: area.doc, check: area.check };
  });
}

/** The script a `check` names: `pnpm run test:core` and `test:core` both mean `test:core`. */
function checkScript(check: string): string | undefined {
  const [run] = runScripts(check);
  if (run) return run;
  return /^[\w:.-]+$/.test(check) ? check : undefined;
}

export const agentAreas = createRule({
  meta: {
    id: RULE_ID,
    title: "Give each project area a doc and a fast check",
    description:
      "Check a configured area map: each area's `paths` must match at least one file, its `doc` must exist, and when `check` is a script name or a `pnpm run` / `npm run` command, a package.json in the repository must define that script. Other commands are not checked. Does nothing until `areas` is configured.",
    why: "An agent that changes one area needs to know which doc describes it and which fast command checks it, without running the whole suite. A map that names a doc or script that was deleted sends the agent to a missing file, or to a check that no longer runs.",
    recommendedReplacement:
      'Configure the map with `["warn", { "areas": [{ "name": "core", "paths": ["src/core/**"], "doc": "docs/core.md", "check": "test:core" }] }]`. Fix an area whose doc or check script is gone, or delete the area.',
    examples: [
      {
        title: "Define the check script an area names",
        language: "json",
        filename: "package.json",
        files: { "docs/core.md": "# Core\n", "src/core/index.ts": "export {};\n" },
        options: {
          areas: [
            { name: "core", paths: ["src/core/**"], doc: "docs/core.md", check: "test:core" },
          ],
        },
        invalid: '{ "scripts": { "test": "vitest run" } }',
        valid: '{ "scripts": { "test": "vitest run", "test:core": "vitest run tests/core" } }',
      },
    ],
    category: "configuration",
    severity: "warn",
    confidence: "manifest-backed",
    fixable: "suggestion",
    diagnosticCodes: ["PKG0013"],
    execution: "manifest",
    cacheScope: "run",
    consumesEvidence: ["manifest"],
    docsUrl: "https://agents.md",
  },
  validateOptions: readAreas,
  create(ctx) {
    const areas = readAreas(ctx.options);
    return {
      onProjectStart() {
        if (areas.length === 0) return;
        // The map belongs to the selected package; workspace scripts are evidence only.
        const root = ctx.project.root;
        const file = resolve(root, "package.json");
        const text = ctx.fs.readText(file);
        if (text === undefined) return;
        const range = ctx.helpers.rangeFromOffsets(file, text, 0, 0);
        const scripts = repositoryScripts(ctx);
        for (const area of areas) {
          const problems: string[] = [];
          if (!ctx.fs.stat(resolve(root, area.doc))?.isFile())
            problems.push(`its doc "${area.doc}" does not exist`);
          const script = checkScript(area.check);
          if (script !== undefined && !scripts.has(script))
            problems.push(`no package.json defines its check script "${script}"`);
          if (
            !area.paths.some((pattern) =>
              ctx.fs
                .glob(pattern, { cwd: root, exclude: ["**/node_modules/**"] })
                .some((match) => ctx.fs.stat(resolve(root, match))?.isFile()),
            )
          )
            problems.push(
              `its paths ${area.paths.map((pattern) => `"${pattern}"`).join(", ")} match no file`,
            );
          if (problems.length === 0) continue;
          ctx.report(
            diagnostics.PKG0013({
              why: `Area "${area.name}": ${problems.join("; ")}.`,
              fix: `Update the "${area.name}" area in the ${RULE_ID} options, or remove it.`,
              sources: [file],
            }),
            {
              ruleId: RULE_ID,
              severity: ctx.severity,
              category: "configuration",
              file,
              range,
              confidence: "manifest-backed",
              evidence: [
                {
                  kind: "manifest",
                  file,
                  range,
                  summary: `Area "${area.name}": ${problems.join("; ")}.`,
                },
              ],
              instanceKey: area.name,
            },
          );
        }
      },
    };
  },
});
