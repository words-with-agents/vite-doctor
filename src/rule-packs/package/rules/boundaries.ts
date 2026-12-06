import { relative, resolve } from "pathe";
import picomatch from "picomatch";
import {
  createRule,
  type Confidence,
  type ImportGraphEdge,
  type RuleContext,
  type SourceRange,
} from "../../../core/index.js";
import { invalidRuleOptions } from "../../../core/internal-diagnostic-handles.js";
import { isRecord } from "../../../core/internal/utils.js";
import { diagnostics } from "../diagnostics.js";

const RULE_ID = "package/boundaries";

interface Boundaries {
  areas: Array<{ name: string; globs: string[] }>;
  allow: Map<string, Set<string>>;
}

interface Crossing {
  from: string;
  to: string;
  range?: SourceRange;
  how: string;
  confidence: Confidence;
}

function globList(value: unknown): string[] | undefined {
  if (typeof value === "string" && value) return [value];
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === "string" && item)
  )
    return value;
  return undefined;
}

function readBoundaries(options: unknown): Boundaries | undefined {
  if (options === undefined) return undefined;
  const invalid = invalidRuleOptions(RULE_ID);
  if (
    !isRecord(options) ||
    !isRecord(options.areas) ||
    Object.keys(options).some((key) => key !== "areas" && key !== "allow")
  )
    throw invalid("options must be an object with `areas` and an optional `allow`");
  const areas = Object.entries(options.areas).map(([name, value]) => {
    const globs = globList(value);
    if (!globs) throw invalid(`\`areas.${name}\` must be a glob or a non-empty array of globs`);
    return { name, globs };
  });
  const names = new Set(areas.map((area) => area.name));
  const allow = new Map<string, Set<string>>();
  if (options.allow !== undefined && !isRecord(options.allow))
    throw invalid("`allow` must map an area to the areas it may import");
  for (const [name, targets] of Object.entries(options.allow ?? {})) {
    if (!names.has(name)) throw invalid(`\`allow.${name}\` names no area in \`areas\``);
    if (!Array.isArray(targets) || targets.some((target) => !names.has(target)))
      throw invalid(`\`allow.${name}\` must be an array of area names from \`areas\``);
    allow.set(name, new Set(targets));
  }
  return { areas, allow };
}

const EDGE_VERB: Record<ImportGraphEdge["kind"], string> = {
  import: "imports",
  "re-export": "re-exports",
  "dynamic-import": "lazily imports",
  "auto-import": "uses the auto-imported",
};

export const boundaries = createRule({
  meta: {
    id: RULE_ID,
    title: "Import across declared areas only in allowed directions",
    description:
      "Check configured boundaries: named areas of the project and which areas each may import. Reports every import from one area into another that `allow` does not list, and an area that matches no file. Does nothing until `areas` is configured.",
    why: "A project splits its code into areas, such as domain logic that must not know about the UI, so that each can change or be tested alone. One import in the wrong direction couples them for good, and every later change has to respect it. A boundary that names a moved directory checks nothing.",
    recommendedReplacement:
      'Configure the areas with `["error", { "areas": { "domain": "src/domain/**", "ui": "src/ui/**" }, "allow": { "ui": ["domain"] } }]`. Move the code the importing area needs into an area it may import, or pass it in from an area allowed to import both.',
    examples: [
      {
        title: "Keep domain code independent of the UI",
        language: "ts",
        filename: "src/domain/cart.ts",
        files: {
          "src/ui/format.ts":
            'export const formatPrice = (cents: number) => (cents / 100).toFixed(2) + " EUR";\n',
        },
        options: {
          areas: { domain: "src/domain/**", ui: "src/ui/**" },
          allow: { ui: ["domain"] },
        },
        invalid:
          'import { formatPrice } from "../ui/format";\nexport const label = (cents: number) => formatPrice(cents);',
        valid: "export const total = (cents: number[]) => cents.reduce((sum, c) => sum + c, 0);",
      },
    ],
    category: "architecture",
    severity: "error",
    confidence: "proven",
    fixable: "suggestion",
    diagnosticCodes: ["PKG0016", "PKG0017"],
    execution: "workspace",
    requires: { crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["graph"],
    cost: "small",
  },
  validateOptions: readBoundaries,
  create(ctx) {
    const declared = readBoundaries(ctx.options);
    return {
      async onWorkspaceEnd() {
        if (declared && declared.areas.length > 0) await checkBoundaries(ctx, declared);
      },
    };
  },
});

async function checkBoundaries(ctx: RuleContext, { areas, allow }: Boundaries) {
  const root = ctx.project.root;
  const path = (file: string) => relative(root, file);
  const matchers = areas.map(({ name, globs }) => ({
    name,
    matches: picomatch(globs, { dot: true }),
  }));
  const areaCache = new Map<string, string | undefined>();
  // A file in more than one area belongs to the first one declared.
  const areaOf = (file: string) => {
    if (!areaCache.has(file))
      areaCache.set(file, matchers.find(({ matches }) => matches(path(file)))?.name);
    return areaCache.get(file);
  };

  for (const { name, globs } of areas) {
    const matched = globs.some((pattern) =>
      ctx.fs
        .glob(pattern, { cwd: root, exclude: ["**/node_modules/**"] })
        .some((match) => ctx.fs.stat(resolve(root, match))?.isFile()),
    );
    if (matched) continue;
    const summary = `Area "${name}" (${globs.map((glob) => `"${glob}"`).join(", ")}) matches no file.`;
    ctx.report(
      diagnostics.PKG0017({
        why: `${summary} The ${RULE_ID} config checks nothing for an area without files.`,
        fix: `Update the globs of "${name}" in the ${RULE_ID} options, or remove the area and its \`allow\` entries.`,
      }),
      {
        projectLevel: true,
        category: "configuration",
        confidence: "proven",
        evidence: [{ kind: "graph", file: root, summary }],
        instanceKey: name,
      },
    );
  }

  const crossings: Crossing[] = [];
  const graph = await ctx.inventory.importGraph();
  for (const edge of graph.edges) {
    if (!edge.to) continue;
    crossings.push({
      from: edge.from,
      to: edge.to,
      range: edge.range,
      how: `${EDGE_VERB[edge.kind]}${edge.typeOnly ? " only types of" : ""} '${edge.specifier}'`,
      confidence: edge.kind === "auto-import" ? "manifest-backed" : "proven",
    });
  }
  // A template usage resolved by an import already has its import edge in the graph.
  if (graph.files.some((file) => file.endsWith(".vue"))) {
    const usage = await ctx.inventory.componentUsage();
    for (const component of usage.components.values())
      for (const render of component.renders)
        if (render.target && render.resolvedBy === "nuxt-components")
          crossings.push({
            from: render.from,
            to: render.target,
            range: render.usage.range,
            how: `renders the Nuxt component <${render.usage.tag}>`,
            confidence: "manifest-backed",
          });
  }

  for (const crossing of crossings) {
    const from = areaOf(crossing.from);
    const to = areaOf(crossing.to);
    if (!from || !to || from === to || allow.get(from)?.has(to)) continue;
    const allowed = [...(allow.get(from) ?? [])];
    const summary = `${path(crossing.from)} in area "${from}" ${crossing.how} from ${path(crossing.to)} in area "${to}", and the ${RULE_ID} config does not allow "${from}" to import "${to}".`;
    ctx.report(
      diagnostics.PKG0016({
        why: `${summary} ${allowed.length > 0 ? `"${from}" may import only ${allowed.map((name) => `"${name}"`).join(", ")}.` : `"${from}" may import no other area.`}`,
        fix: `Move what ${path(crossing.from)} needs into an area "${from}" may import, or pass it in from code allowed to import both. If the direction is intended, add "${to}" to \`allow.${from}\`.`,
      }),
      {
        file: crossing.from,
        range: crossing.range,
        confidence: crossing.confidence,
        related: [{ file: crossing.to, message: `in area "${to}"` }],
        evidence: [{ kind: "graph", file: crossing.from, range: crossing.range, summary }],
        instanceKey: `${from}>${to}`,
      },
    );
  }
}
