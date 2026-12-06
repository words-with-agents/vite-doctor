import { relative } from "pathe";
import { createRule } from "../../../core/index.js";
import { agentDocs, docReferences, missingPaths, repositoryScripts } from "../agent-docs.js";
import { diagnostics } from "../diagnostics.js";
import { packageWorkspace } from "../manifests.js";

const RULE_ID = "package/no-stale-agent-docs";

export const noStaleAgentDocs = createRule({
  meta: {
    id: RULE_ID,
    title: "Keep agent docs pointing at files and scripts that exist",
    description:
      "Find backticked or linked paths and `pnpm run` or `npm run` scripts in AGENTS.md and CLAUDE.md that no longer exist in the repository.",
    why: "An agent reads AGENTS.md as ground truth and opens the files it names and runs the commands it lists. A path that was renamed or deleted sends it to a file that is not there, and a script that was removed fails the command it was told to run before every pull request. Each stale reference costs a failed read or command, and lowers the trust in the rest of the file.",
    recommendedReplacement:
      "Update the reference to the file or script that replaced it, or delete the line. Doctor skips URLs, globs, placeholders such as `<name>`, aliases such as `~/` and `#imports`, ignored paths, and directories a build or install creates, so a reference it reports is one it could check.",
    examples: [
      {
        title: "Point at the file that exists",
        language: "md",
        filename: "AGENTS.md",
        files: { "docs/adr/cli.md": "# CLI\n" },
        invalid: "Read `docs/architecture.md` before changing the CLI.",
        valid: "Read `docs/adr/cli.md` before changing the CLI.",
      },
    ],
    category: "configuration",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    diagnosticCodes: ["PKG0012"],
    execution: "manifest",
    cacheScope: "run",
    consumesEvidence: ["manifest"],
    docsUrl: "https://agents.md",
  },
  create(ctx) {
    return {
      onProjectStart() {
        const { root } = packageWorkspace(ctx);
        let scripts: Set<string> | undefined;
        for (const doc of agentDocs(ctx)) {
          const references = docReferences(doc.text);
          const stale = [
            ...missingPaths(ctx, doc, references),
            ...references.filter((reference) => {
              if (reference.kind !== "script") return false;
              scripts ??= repositoryScripts(ctx);
              return !scripts.has(reference.target);
            }),
          ];
          const reported = new Set<string>();
          for (const reference of stale.sort((a, b) => a.start - b.start)) {
            const key = `${reference.kind}:${reference.target}`;
            if (reported.has(key)) continue;
            reported.add(key);
            const range = ctx.helpers.rangeFromOffsets(
              doc.file,
              doc.text,
              reference.start,
              reference.end,
            );
            const name = relative(root, doc.file);
            const subject =
              reference.kind === "path"
                ? `"${reference.written}" does not exist in the repository`
                : `no package.json defines the script "${reference.target}"`;
            ctx.report(
              diagnostics.PKG0012({
                why: `${name} says \`${reference.written}\`, but ${subject}. An agent that follows it reads a missing file or runs a failing command.`,
                fix:
                  reference.kind === "path"
                    ? `Change the reference to the path that replaced "${reference.target}", or delete the line.`
                    : `Change the command to a script that exists, or delete the line.`,
                sources: [`${doc.file}:${range.line}:${range.column}`],
              }),
              {
                ruleId: RULE_ID,
                severity: ctx.severity,
                category: "configuration",
                file: doc.file,
                range,
                confidence: "heuristic-high",
                evidence: [
                  {
                    kind: "manifest",
                    file: doc.file,
                    range,
                    summary:
                      reference.kind === "path"
                        ? `The doc names ${reference.target}, whose first directory exists but which does not.`
                        : `No package.json in the repository defines the script ${reference.target}.`,
                  },
                ],
              },
            );
          }
        }
      },
    };
  },
});
