import { h3RecommendedRuleIds } from "../../../src/rule-packs/h3/presets.js";
import { mcpRecommendedRuleIds } from "../../../src/rule-packs/mcp/presets.js";
import { vueuseRecommendedRuleIds } from "../../../src/rule-packs/nuxt/rules/vueuse-presets.js";
import { piniaRecommendedRuleIds } from "../../../src/rule-packs/pinia/presets.js";
import { getStrictOnlyRuleIds } from "./strict-only.js";
import { escapeMarkdownText, trimCode, yamlString } from "./text.js";
import { ruleUsefulLinks } from "./useful-links.js";
import type { DiagnosticDocument, RuleDocument, RuleExample, RuleUsefulLink } from "./types.js";

const noCommentsSetup =
  'This opt-in rule is in no preset, `strict` included. Turn it on with `"rules": { "typescript/strict/no-comments": "warn" }` in `doctor.config.json`. See the [TypeScript guide](/typescript#delete-comments-no-tool-reads) for what it keeps, its options, how to adopt it with `--since`, and how `--unsafe-fix` deletes comments once you have classified them.';

const optInSetup: Record<string, string> = {
  "typescript/evidence/no-chained-type-assertions":
    'This opt-in rule is in no preset, `strict` included. Before running the command, enable it by adding `"typescript/evidence/no-chained-type-assertions": "warn"` to `rules` in `doctor.config.json`. The `--rules` flag filters enabled rules; it does not enable them. See the [TypeScript guide](/typescript#opt-in-to-checking-chained-type-assertions) for setup details.',
  "typescript/strict/no-comments": noCommentsSetup,
  "typescript/strict/max-lines":
    'This opt-in rule is in no preset, `strict` included. Turn it on with `"rules": { "typescript/strict/max-lines": ["warn", { "maxLines": 1000 }] }` in `doctor.config.json`. The `--rules` flag narrows the run; it does not enable the rule. See the [TypeScript guide](/typescript#cap-file-length) for adopting it with a baseline.',
  "typescript/strict/no-cloned-functions":
    'This opt-in rule is in no preset, `strict` included. Turn it on with `"rules": { "typescript/strict/no-cloned-functions": "warn" }` in `doctor.config.json`. See the [TypeScript guide](/typescript#keep-one-copy-of-a-function) for how Doctor compares functions and what its options do.',
  "typescript/strict/no-divergent-guards":
    'This opt-in rule is in no preset, `strict` included. Turn it on with `"rules": { "typescript/strict/no-divergent-guards": "warn" }` in `doctor.config.json`. See the [TypeScript guide](/typescript#same-name-guards-that-accept-different-inputs) for which guards Doctor reads and how it picks the one to match.',
  "typescript/strict/no-repeated-safety-reason":
    'This opt-in rule is in no preset, `strict` included. Turn it on with `"rules": { "typescript/strict/no-repeated-safety-reason": "warn" }` in `doctor.config.json`, or pass `["warn", { "max": 3 }]` to allow a reason up to three times per file. See the [TypeScript guide](/typescript#write-a-safety-reason-for-each-assertion).',
  "package/prefer-named-catalogs":
    'Enable this opt-in rule with `"rules": { "package/prefer-named-catalogs": "warn" }` in `doctor.config.json`. See the [Package guide](/package#pnpm-catalogs).',
  "package/agent-areas":
    'This opt-in rule is in no preset, `strict` included, and does nothing until you configure the area map. Turn it on with `"rules": { "package/agent-areas": ["warn", { "areas": [{ "name": "core", "paths": ["src/core/**"], "doc": "docs/core.md", "check": "test:core" }] }] }` in `doctor.config.json`. See the [Package guide](/package#agent-docs) for the fields.',
  "package/chokepoints":
    'This opt-in rule is in no preset, `strict` included, and does nothing until you declare a chokepoint. Turn it on with `"rules": { "package/chokepoints": ["error", { "chokepoints": [{ "protects": "drizzle-orm", "through": "server/utils/db.ts" }] }] }` in `doctor.config.json`. See the [Package guide](/package#chokepoints) for the fields.',
  "package/boundaries":
    'This opt-in rule is in no preset, `strict` included, and does nothing until you declare areas. Turn it on with `"rules": { "package/boundaries": ["error", { "areas": { "domain": "src/domain/**", "ui": "src/ui/**" }, "allow": { "ui": ["domain"] } }] }` in `doctor.config.json`. See the [Package guide](/package#boundaries) for the fields.',
};

export function renderDiagnosticPage(diagnostic: DiagnosticDocument) {
  const lines = [
    "---",
    `title: ${yamlString(diagnostic.title)}`,
    `description: ${yamlString(diagnostic.description)}`,
    `code: ${yamlString(diagnostic.code)}`,
    `why: ${yamlString(diagnostic.why)}`,
    `fix: ${yamlString(diagnostic.fix)}`,
    `docsUrl: ${yamlString(diagnostic.docsUrl || "")}`,
    `ruleId: ${yamlString(diagnostic.ruleId)}`,
    `rulePath: ${yamlString(diagnostic.rulePath)}`,
    `pack: ${yamlString(diagnostic.pack)}`,
    `severity: ${yamlString(diagnostic.severity)}`,
    `category: ${yamlString(diagnostic.category)}`,
    ...(diagnostic.framework ? [`framework: ${yamlString(diagnostic.framework)}`] : []),
    `source: ${yamlString(diagnostic.source)}`,
    `sourceUrl: ${yamlString(diagnostic.sourceUrl)}`,
    "---",
    "",
    renderMdcComponent("rule-metadata", {
      pack: diagnostic.pack,
      category: diagnostic.category,
      severity: diagnostic.severity,
      fix: diagnostic.fixable,
      source: diagnostic.source,
      sourceUrl: diagnostic.sourceUrl,
      docsUrl: diagnostic.docsUrl || "",
      ruleId: diagnostic.ruleId,
      rulePath: diagnostic.rulePath,
    }),
    "",
    "## Why it happens",
    "",
    escapeMarkdownText(diagnostic.why),
    "",
    "## Fix",
    "",
    escapeMarkdownText(diagnostic.fix),
    "",
  ];

  if (diagnostic.examples.length) {
    lines.push("## Example", "", ...diagnostic.examples.flatMap(renderExample));
  }
  if (diagnostic.analysis) {
    lines.push(
      "## Verify the fix",
      "",
      "Rerun the workspace analysis after editing:",
      "",
      "```bash",
      `pnpm vite-doctor . --analyses ${diagnostic.analysis}`,
      "```",
      "",
    );
  } else if (diagnostic.rulePath && diagnostic.framework) {
    lines.push("## Verify the fix", "");
    const setup = optInSetup[diagnostic.ruleId];
    if (setup) lines.push(setup, "");
    lines.push(
      ...renderRuleInstructions(
        { id: diagnostic.ruleId, framework: diagnostic.framework },
        diagnostic.framework === "vitest" && diagnostic.ruleId.startsWith("vitest/mocks/")
          ? "After editing, rerun with the rule enabled to verify the fix:"
          : "Run only this rule after editing so the report stays focused on the diagnostic you are closing:",
      ),
    );
  }
  if (diagnostic.docsUrl) {
    lines.push("## Useful links", "", `- [Upstream docs](${diagnostic.docsUrl})`, "");
  }
  lines.push("## Related rule", "");
  lines.push(
    diagnostic.rulePath
      ? `- [\`${diagnostic.ruleId}\`](${diagnostic.rulePath})`
      : `- \`${diagnostic.ruleId}\``,
    "",
  );

  return lines.join("\n");
}

export function renderRulePage(rule: RuleDocument) {
  const title = rule.title || rule.id;
  const description = rule.description || `${rule.id} in ${rule.pack}.`;
  const lines = [
    "---",
    `title: ${yamlString(title)}`,
    `description: ${yamlString(description)}`,
    "navigation:",
    `  title: ${yamlString(rule.navigationTitle)}`,
    `why: ${yamlString(rule.why)}`,
    `recommendedReplacement: ${yamlString(rule.recommendedReplacement)}`,
    `ruleId: ${yamlString(rule.id)}`,
    `pack: ${yamlString(rule.pack)}`,
    `severity: ${yamlString(rule.severity)}`,
    `category: ${yamlString(rule.category)}`,
    `fix: ${yamlString(rule.fixable || "no")}`,
    `framework: ${yamlString(rule.framework)}`,
    `source: ${yamlString(rule.source)}`,
    `sourceUrl: ${yamlString(rule.sourceUrl)}`,
    `docsUrl: ${yamlString(rule.docsUrl || "")}`,
    `diagnosticCodes: ${JSON.stringify(rule.diagnosticCodes)}`,
    "---",
    "",
    renderBadgeRow(rule),
    "",
  ];

  if (rule.id === "nuxt/review/api-authorization-coverage")
    lines.push(
      "This opt-in rule requires a `doctor.config.ts` that registers `createNuxtAuthorizationReviewExtension`. See the [Nuxt authorization review setup](/nuxt#optional-api-authorization-review) before running it.",
      "",
    );
  const setup = optInSetup[rule.id];
  if (setup) lines.push(setup, "");
  lines.push("## Run this rule", "", ...renderRuleInstructions(rule));
  if (rule.why) lines.push("## Why it matters", "", escapeMarkdownText(rule.why), "");
  if (rule.recommendedReplacement) {
    lines.push("## Recommended fix", "", escapeMarkdownText(rule.recommendedReplacement), "");
  }
  const usefulLinks = ruleUsefulLinks(rule);
  if (usefulLinks.length)
    lines.push("## Useful links", "", ...usefulLinks.map(renderUsefulLink), "");
  if (rule.examples?.length) lines.push("## Example", "", ...rule.examples.flatMap(renderExample));

  return lines.join("\n");
}

function renderBadgeRow(rule: RuleDocument) {
  return renderMdcComponent("rule-metadata", {
    pack: rule.pack,
    category: rule.category,
    severity: rule.severity,
    fix: rule.fixable || "",
    source: rule.source,
    sourceUrl: rule.sourceUrl,
    docsUrl: rule.docsUrl || "",
    ruleId: rule.id,
    diagnosticCodes: rule.diagnosticCodes.join(","),
  });
}

function renderMdcComponent(name: string, props: Record<string, string>) {
  return [
    `::${name}`,
    "---",
    ...Object.entries(props).map(([key, value]) => `${key}: ${yamlString(value)}`),
    "---",
    "::",
  ].join("\n");
}

function renderExample(example: RuleExample, index: number) {
  const language = example.language || "ts";
  const snippet = example.filename ? `${language} [${example.filename}]` : language;
  const lines = [];
  lines.push(`### ${example.title || `Alternative ${index + 1}`}`, "");
  if (example.files?.length) {
    lines.push("Files shared by both versions:", "");
    for (const [filename, contents] of example.files) {
      const extension = filename.split("/").at(-1)?.split(".").slice(1).at(-1) ?? "text";
      lines.push(`\`\`\`${extension} [${filename}]`, trimCode(contents), "```", "");
    }
  }
  if (example.invalid) {
    lines.push("Before", "");
    lines.push(`\`\`\`${snippet}`, trimCode(example.invalid), "```", "");
  }
  if (example.valid) {
    lines.push("After", "");
    lines.push(`\`\`\`${snippet}`, trimCode(example.valid), "```", "");
  }
  return lines;
}

function renderUsefulLink(link: RuleUsefulLink) {
  return `- [${escapeMarkdownText(link.title)}](${link.url})`;
}

export const strictOnlyRulePresets: ReadonlyMap<string, string> = new Map([
  ["vite/imports/no-barrel-files", "vite/strict"],
  ["package/no-stale-agent-docs", "package/strict"],
  ["package/no-unused-catalog-entry", "package/strict"],
  ["package/no-duplicate-catalog-entry", "package/strict"],
  ["nuxt-image/prefer-nuxtimg", "nuxt-image/strict"],
  ["nuxt-image/prefer-nuxtpicture-for-formats", "nuxt-image/strict"],
]);

function renderRuleInstructions(rule: Pick<RuleDocument, "id" | "framework">, intro?: string) {
  if (rule.id === "vite/build/no-node-builtin-in-client-chunk") {
    return [
      "Enable the [Vite Doctor plugin](/vite) and rerun your Vite 8+ client build (`vite build`). This rule needs Build Evidence from the plugin; the standalone CLI cannot verify it.",
      "",
      'For watch builds, enable `build.sourcemap` (for example, `"hidden"`) so the rule can trace the rendered code.',
      "",
    ];
  }
  const lines: string[] = [];
  if (isOptInVitestRule(rule)) {
    lines.push(
      `This opt-in rule is in no preset, \`strict\` included. Enable it in \`doctor.config.json\` by adding \`"${rule.id}": "warn"\` to \`rules\`. The \`--rules\` flag narrows the run; it does not enable the rule. See the [Vitest guide](/vitest) for setup details.`,
      "",
    );
  }
  return [...lines, ...(intro ? [intro, ""] : []), "```bash", renderRuleCommand(rule), "```", ""];
}

function isOptInVitestRule(rule: Pick<RuleDocument, "id" | "framework">) {
  return rule.framework === "vitest" && rule.id.startsWith("vitest/mocks/");
}

function renderRuleCommand(rule: Pick<RuleDocument, "id" | "framework">) {
  const strictPreset = strictOnlyRulePresets.get(rule.id);
  if (strictPreset) return `pnpm vite-doctor . --extends auto,${strictPreset} --rules ${rule.id}`;
  if (rule.id === "nuxt/review/api-authorization-coverage")
    return `pnpm vite-doctor . --framework nuxt --config doctor.config.ts --rules ${rule.id}`;
  if (rule.framework === "package")
    return `pnpm vite-doctor . --extends package/recommended --rules ${rule.id}`;
  if (rule.framework === "design-system")
    return `pnpm vite-doctor . --extends design-system/strict --rules ${rule.id}`;
  if (rule.framework === "h3")
    return h3RecommendedRuleIds.includes(rule.id)
      ? `pnpm vite-doctor . --rules ${rule.id}`
      : `pnpm vite-doctor . --extends auto,h3/strict --rules ${rule.id}`;
  if (rule.framework === "mcp")
    return mcpRecommendedRuleIds.includes(rule.id)
      ? `pnpm vite-doctor . --rules ${rule.id}`
      : `pnpm vite-doctor . --extends auto,mcp/strict --rules ${rule.id}`;
  if (rule.framework === "vitest")
    return isOptInVitestRule(rule)
      ? `pnpm vite-doctor . --rules ${rule.id}`
      : `pnpm vite-doctor . --extends auto,vitest/strict --rules ${rule.id}`;
  if (rule.framework === "pinia")
    return piniaRecommendedRuleIds.includes(rule.id)
      ? `pnpm vite-doctor . --rules ${rule.id}`
      : `pnpm vite-doctor . --extends auto,pinia/strict --rules ${rule.id}`;
  if (rule.id.startsWith("vueuse/"))
    return vueuseRecommendedRuleIds.includes(rule.id)
      ? `pnpm nuxt doctor --rules ${rule.id}`
      : `pnpm nuxt doctor --extends auto,vueuse/strict --rules ${rule.id}`;
  const strict = getStrictOnlyRuleIds().has(rule.id)
    ? ` --extends auto,${rule.framework}/strict`
    : "";
  if (rule.framework === "nuxt") return `pnpm nuxt doctor${strict} --rules ${rule.id}`;
  if (rule.framework === "typescript") return `pnpm vite-doctor .${strict} --rules ${rule.id}`;
  return `pnpm vite-doctor . --framework ${rule.framework}${strict} --rules ${rule.id}`;
}
