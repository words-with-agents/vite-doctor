import { dirname, isAbsolute, join, relative, resolve } from "pathe";
import picomatch from "picomatch";
import { moduleExportName } from "../../../core/ast.js";
import {
  createRule,
  type ComponentUsageEdge,
  type Confidence,
  type ImportGraph,
  type ImportGraphEdge,
  type RuleContext,
  type SourceRange,
} from "../../../core/index.js";
import { invalidRuleOptions } from "../../../core/internal-diagnostic-handles.js";
import { loadTypeScript } from "../../../core/internal/lazy-parsers.js";
import { parseScriptResult } from "../../../core/internal/script.js";
import { parseTypeConfig, typeFiles } from "../../../core/internal/typescript-config.js";
import { isRecord } from "../../../core/internal/utils.js";
import { diagnostics } from "../diagnostics.js";

const RULE_ID = "package/chokepoints";

interface Chokepoint {
  protects: string;
  through: string;
}

interface Bypass {
  file: string;
  range?: SourceRange;
  how: string;
  confidence: Confidence;
}

function readChokepoints(options: unknown): Chokepoint[] {
  if (options === undefined) return [];
  const invalid = invalidRuleOptions(RULE_ID);
  if (!isRecord(options) || Object.keys(options).some((key) => key !== "chokepoints"))
    throw invalid("options must be an object with `chokepoints`");
  if (!Array.isArray(options.chokepoints)) throw invalid("`chokepoints` must be an array");
  return options.chokepoints.map((point: unknown, index) => {
    if (
      !isRecord(point) ||
      typeof point.protects !== "string" ||
      !point.protects ||
      typeof point.through !== "string" ||
      !point.through
    )
      throw invalid(
        `\`chokepoints[${index}]\` must have \`protects\`, a package or a project path or glob, and \`through\`, the path or glob of the modules allowed to import it`,
      );
    return { protects: point.protects, through: point.through };
  });
}

const EDGE_VERB: Record<ImportGraphEdge["kind"], string> = {
  import: "imports",
  "re-export": "re-exports",
  "dynamic-import": "lazily imports",
  "auto-import": "uses the auto-imported",
};

export const chokepoints = createRule({
  meta: {
    id: RULE_ID,
    title: "Import a protected module only through its chokepoint",
    description:
      "Check configured chokepoints: a package or project module that only one module may import directly. Reports every import that bypasses it, and a declaration that matches nothing. Does nothing until `chokepoints` is configured.",
    why: "A project wraps a database client, an HTTP client or an SDK in one module so that every caller gets the same setup, such as tenancy filters, retries or logging. An import that skips the wrapper skips all of it, and nothing in the code says so. A declaration that names a package nobody imports or a wrapper that was moved checks nothing.",
    recommendedReplacement:
      'Configure the chokepoint with `["error", { "chokepoints": [{ "protects": "drizzle-orm", "through": "server/utils/db.ts" }] }]`. Import what the bypassing file needs from the `through` module, and add it there if it is missing.',
    examples: [
      {
        title: "Import the database client through its wrapper",
        language: "ts",
        filename: "server/api/users.get.ts",
        files: {
          "server/utils/db.ts":
            'import { drizzle } from "drizzle-orm/node-postgres";\nexport const db = drizzle(process.env.DATABASE_URL!);\n',
        },
        options: { chokepoints: [{ protects: "drizzle-orm", through: "server/utils/db.ts" }] },
        invalid: 'import { drizzle } from "drizzle-orm/node-postgres";',
        valid: 'import { db } from "../utils/db";',
      },
    ],
    category: "architecture",
    severity: "error",
    confidence: "proven",
    fixable: "suggestion",
    diagnosticCodes: ["PKG0014", "PKG0015"],
    execution: "workspace",
    requires: { crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["graph"],
    cost: "small",
  },
  validateOptions: readChokepoints,
  create(ctx) {
    const declared = readChokepoints(ctx.options);
    return {
      async onWorkspaceEnd() {
        if (declared.length === 0) return;
        const graph = await ctx.inventory.importGraph();
        const preservesInlineTypeAccess = verbatimModuleSyntax(ctx);
        for (const point of declared)
          await checkChokepoint(ctx, graph, point, preservesInlineTypeAccess);
      },
    };
  },
});

async function checkChokepoint(
  ctx: RuleContext,
  graph: ImportGraph,
  point: Chokepoint,
  preservesInlineTypeAccess: (file: string) => boolean,
) {
  const root = ctx.project.root;
  const path = (file: string) => relative(root, file);
  const isProtectedPath = picomatch(point.protects, { dot: true });
  const protectedFiles = new Set(graph.files.filter((file) => isProtectedPath(path(file))));
  // A declaration that matches a project file protects that file; otherwise it names a package.
  const reaches = (edge: ImportGraphEdge) =>
    protectedFiles.size > 0
      ? edge.to !== undefined && protectedFiles.has(edge.to)
      : edge.kind !== "auto-import" &&
        (edge.specifier === point.protects || edge.specifier.startsWith(`${point.protects}/`));
  const throughFiles = new Set(
    ctx.fs
      .glob(point.through, { cwd: root, exclude: ["**/node_modules/**"] })
      .map((match) => resolve(root, match))
      .filter((file) => ctx.fs.stat(file)?.isFile()),
  );
  const allowed = (file: string) => throughFiles.has(file) || protectedFiles.has(file);
  const reached = graph.edges.filter(
    (edge) =>
      !edge.typeOnly &&
      reaches(edge) &&
      (!edge.inlineTypeOnly || preservesInlineTypeAccess(edge.from)),
  );
  // A usage resolved by an import already has an import edge in `reached`.
  const renders: Array<ComponentUsageEdge & { target: string }> = [];
  if ([...protectedFiles].some((file) => file.endsWith(".vue"))) {
    const usage = await ctx.inventory.componentUsage();
    for (const file of protectedFiles)
      for (const caller of usage.components.get(file)?.callers ?? [])
        if (caller.resolvedBy === "nuxt-components") renders.push({ ...caller, target: file });
  }
  const problems: string[] = [];
  if (throughFiles.size === 0) problems.push(`\`through\` "${point.through}" matches no file`);
  if (!graph.restrictedSourceSelection && reached.length === 0 && renders.length === 0)
    problems.push(
      protectedFiles.size > 0
        ? `no file imports or renders the protected "${point.protects}" at runtime`
        : `"${point.protects}" matches no source file and no file imports it as a package at runtime`,
    );
  if (problems.length > 0) {
    const summary = `Chokepoint for "${point.protects}": ${problems.join("; ")}.`;
    ctx.report(
      diagnostics.PKG0015({
        why: `${summary} The declaration checks nothing until it names a module the project uses at runtime and the module that wraps it.`,
        fix: `Update the "${point.protects}" entry in the ${RULE_ID} options, or remove it.`,
      }),
      {
        projectLevel: true,
        category: "configuration",
        confidence: "proven",
        evidence: [{ kind: "graph", file: root, summary }],
        instanceKey: `${point.protects} ${point.through}`,
      },
    );
    if (throughFiles.size === 0) return;
  }

  const bypasses: Bypass[] = [];
  const leakSites = new Map<string, Set<string>>();
  for (const edge of reached) {
    if (allowed(edge.from)) continue;
    bypasses.push({
      file: edge.from,
      range: edge.range,
      how: `${EDGE_VERB[edge.kind]} '${edge.specifier}'`,
      confidence: edge.kind === "auto-import" ? "manifest-backed" : "proven",
    });
    if (!edge.inlineTypeOnly && edge.kind !== "auto-import" && edge.kind !== "dynamic-import") {
      const specifiers = leakSites.get(edge.from) ?? new Set();
      leakSites.set(edge.from, specifiers.add(edge.specifier));
    }
  }

  if (leakSites.size > 0) {
    const usage = await ctx.inventory.exportUsage();
    for (const [site, specifiers] of leakSites) {
      for (const name of reExportedNames(ctx, site, specifiers)) {
        for (const importer of usage.of(site, name).importers) {
          if (allowed(importer.file) || importer.file === site) continue;
          bypasses.push({
            file: importer.file,
            range: importer.range,
            how: `${EDGE_VERB[importer.kind]} '${name}', which ${path(site)} re-exports from '${[...specifiers].join("', '")}'`,
            confidence:
              importer.kind === "auto-import"
                ? "manifest-backed"
                : importer.kind === "dynamic-import"
                  ? "heuristic-high"
                  : "proven",
          });
        }
      }
    }
  }

  for (const { from, usage, target } of renders) {
    if (allowed(from)) continue;
    bypasses.push({
      file: from,
      range: usage.range,
      how: `renders <${usage.tag}>, which Nuxt registers from ${path(target)}`,
      confidence: "manifest-backed",
    });
  }

  const route = [...throughFiles].map(path).join(", ");
  const related = [...throughFiles].map((file) => ({
    file,
    message: `the chokepoint for "${point.protects}"`,
  }));
  for (const bypass of bypasses) {
    const summary = `${path(bypass.file)} ${bypass.how}, but the ${RULE_ID} config lets only ${route} import "${point.protects}".`;
    ctx.report(
      diagnostics.PKG0014({
        why: `${summary} Code that skips the chokepoint skips whatever it adds around "${point.protects}".`,
        fix: `Use what ${route} exports instead, and add what this file needs there if it is missing.`,
      }),
      {
        file: bypass.file,
        range: bypass.range,
        confidence: bypass.confidence,
        related,
        evidence: [{ kind: "graph", file: bypass.file, range: bypass.range, summary }],
        instanceKey: point.protects,
      },
    );
  }
}

function verbatimModuleSyntax(ctx: RuleContext): (file: string) => boolean {
  const root = ctx.project.root;
  const fs = typeFiles(ctx.fs);
  const nearest = new Map<string, string | undefined>();
  const configs = new Map<
    string,
    { files: Set<string>; verbatim: boolean; references: string[] } | undefined
  >();
  const nearestConfig = (directory: string): string | undefined => {
    if (nearest.has(directory)) return nearest.get(directory);
    const candidate = join(directory, "tsconfig.json");
    const path = ctx.fs.stat(candidate)?.isFile()
      ? candidate
      : directory === root
        ? undefined
        : nearestConfig(dirname(directory));
    nearest.set(directory, path);
    return path;
  };
  const readConfig = (path: string) => {
    if (!configs.has(path)) {
      const ts = loadTypeScript();
      const parsed = parseTypeConfig(ts, path, fs);
      configs.set(
        path,
        parsed
          ? {
              files: new Set(parsed.fileNames.map((file) => resolve(file))),
              verbatim: parsed.options.verbatimModuleSyntax === true,
              references: parsed.projectReferences?.map(ts.resolveProjectReferencePath) ?? [],
            }
          : undefined,
      );
    }
    return configs.get(path);
  };
  const forFile = (file: string, path: string, seen: Set<string>): boolean | undefined => {
    if (seen.has(path)) return undefined;
    seen.add(path);
    const config = readConfig(path);
    if (config?.files.has(file)) return config.verbatim;
    for (const reference of config?.references ?? []) {
      const verbatim = forFile(file, reference, seen);
      if (verbatim !== undefined) return verbatim;
    }
  };
  return (file) => {
    const fromRoot = relative(root, file);
    if (isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith("../")) return false;
    const path = nearestConfig(dirname(file));
    return path !== undefined && forFile(file, path, new Set()) === true;
  };
}

/** Names `file` exports that it imports or re-exports from one of `specifiers`. */
function reExportedNames(ctx: RuleContext, file: string, specifiers: ReadonlySet<string>) {
  if (file.endsWith(".vue")) return [];
  const text = ctx.fs.readText(file);
  if (!text) return [];
  const { ast } = parseScriptResult(file, text);
  const imported = new Set<string>();
  for (const node of ast?.body ?? [])
    if (
      node.type === "ImportDeclaration" &&
      node.importKind !== "type" &&
      specifiers.has(node.source.value)
    )
      for (const specifier of node.specifiers)
        if (specifier.type !== "ImportSpecifier" || specifier.importKind !== "type")
          imported.add(specifier.local.name);
  const names = new Set<string>();
  for (const node of ast?.body ?? []) {
    if (node.type === "ExportDefaultDeclaration" && node.declaration.type === "Identifier") {
      if (imported.has(node.declaration.name)) names.add("default");
      continue;
    }
    if (node.type !== "ExportNamedDeclaration" || node.exportKind === "type") continue;
    const fromProtected = node.source ? specifiers.has(node.source.value) : false;
    for (const specifier of node.specifiers)
      if (
        specifier.exportKind !== "type" &&
        (fromProtected || (!node.source && imported.has(moduleExportName(specifier.local))))
      )
        names.add(moduleExportName(specifier.exported));
  }
  return names;
}
