import { createHash } from "node:crypto";
import { isFunctionNode, patternNames, walk } from "../../../../core/ast.js";
import type { AutoImportProvider, RuleContext } from "../../../../core/index.js";
import {
  analyzeScript,
  scopeDialect,
  type ScopeDialect,
} from "../../../../core/internal/script-scope.js";
import { createVueScriptForParsing, parseSfcFile } from "../../../../core/internal/sfc.js";
import {
  templateExpressionReferences,
  walkTemplateExpressions,
} from "../../../../core/internal/template.js";
import {
  readFunctionCandidates,
  type FunctionCandidate,
} from "../../../typescript/rules/function-clones.js";
import { diagnostics } from "../../diagnostics.js";
import { classifyNuxtPath, createRule } from "./shared.js";

const ruleId = "nuxt/imports/no-restated-auto-import";

const formatPriceSource = `export const formatPrice = (cents: number, currency: string) =>
  new Intl.NumberFormat('en', { style: 'currency', currency }).format(cents / 100)`;

const exampleManifest = JSON.stringify({
  generatedAt: "2100-01-01T00:00:00.000Z",
  nuxtVersion: "4.5.1",
  vueVersion: "3.5.0",
  rootDir: "/project",
  srcDir: "app",
  appDir: "app",
  buildDir: ".nuxt",
  components: [],
  layers: [],
  aliases: {},
  routeRules: {},
  autoImportEnabled: true,
  autoImports: [],
  runtimeAutoImports: [{ name: "formatPrice", from: "~/utils/format.ts", kind: "app" }],
});

export const noRestatedAutoImport = createRule({
  meta: {
    id: ruleId,
    title: "Call the auto-imported function instead of keeping a copy",
    description:
      "Report a local function whose normalized body equals a project function that Nuxt already auto-imports into the same file's runtime.",
    why: "Nuxt auto-imports the exports of composables/, utils/, shared/utils/, server/utils/ and layers, so a local function with the same body does the job of a function that is already in scope. The copy shadows or duplicates the auto-import, and it keeps the old behavior when someone fixes the shared one. Doctor reads the generated auto-import list, compares the normalized body, parameter types and the bindings the body reads, and only matches inside one runtime: a server/utils function is never reported against an app file.",
    recommendedReplacement:
      "Delete the local function and call the auto-imported one. When other files import the copy, update their imports to use the original export.",
    examples: [
      {
        title: "Call the auto-imported function",
        language: "ts",
        filename: "app/utils/label.ts",
        files: {
          ".nuxt/doctor.manifest.json": exampleManifest,
          "app/utils/format.ts": formatPriceSource,
        },
        invalid: `const money = (cents: number, currency: string) =>
  new Intl.NumberFormat('en', { style: 'currency', currency }).format(cents / 100)

export const label = (cents: number) => money(cents, 'EUR')`,
        valid: `export const label = (cents: number) => formatPrice(cents, 'EUR')`,
      },
    ],
    category: "imports",
    severity: "warn",
    confidence: "manifest-backed",
    fixable: false,
    execution: "workspace",
    cacheScope: "none",
    docsUrl: "https://nuxt.com/docs/4.x/guide/concepts/auto-imports",
    requires: { nuxt: true, script: true, crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["ast", "manifest"],
    cost: "large",
  },
  create(ctx) {
    return {
      async onWorkspaceEnd() {
        const providers = await ctx.inventory.autoImportProviders();
        if (!providers.length) return;
        const graph = await ctx.inventory.importGraph();
        const root = ctx.project.root;
        const readCandidates = async (file: string, includeAnonymousDefaults = false) => {
          const text = ctx.fs.readText(file);
          if (text === undefined) return [];
          return readFunctionCandidates(
            file,
            root,
            text,
            graph.importsOf(file),
            await vueScript(file, text),
            includeAnonymousDefaults,
          );
        };

        const owners = new Map<string, Array<{ owner: FunctionCandidate } & AutoImportProvider>>();
        const providerFiles = new Set(providers.map(({ file }) => file));
        for (const file of providerFiles) {
          const candidates = await readCandidates(file, true);
          for (const provider of providers) {
            if (provider.file !== file) continue;
            const owner = candidates.find((candidate) =>
              candidate.exportNames.includes(provider.sourceName),
            );
            if (!owner) continue;
            owners.set(owner.digest, [...(owners.get(owner.digest) ?? []), { ...provider, owner }]);
          }
        }
        if (!owners.size) return;

        const providedBy = new Set(
          providers.map(({ file, sourceName }) => `${file}\0${sourceName}`),
        );
        for (const file of await ctx.inventory.sourcePaths()) {
          const candidates = await readCandidates(file);
          for (const copy of candidates) {
            const match = (owners.get(copy.digest) ?? []).find(
              ({ bundle, file: ownerFile, consumers }) =>
                ownerFile !== file && consumers.has(file) && runtimeOf(ctx, file) === bundle,
            );
            if (!match) continue;
            if (copy.exportNames.some((name) => providedBy.has(`${file}\0${name}`))) continue;
            if (await blocksAutoImport(copy, match.name)) continue;
            report(ctx, copy, match);
          }
        }
      },
    };
  },
});

async function vueScript(file: string, text: string) {
  if (!file.endsWith(".vue")) return;
  const sfc = await parseSfcFile(file, text);
  const script = createVueScriptForParsing(sfc.descriptor, text);
  const dialect: ScopeDialect = script.lang.endsWith("x") ? "tsx" : "ts";
  return { text: script.text, dialect, sfc };
}

/** Shared files get both registries; Doctor stays silent there because it cannot tell which one the copy reads. */
function runtimeOf(ctx: RuleContext, file: string): "nuxt" | "nitro" | undefined {
  const kind = classifyNuxtPath(ctx, file);
  if (kind === "runtime-app") return "nuxt";
  if (kind === "server-runtime") return "nitro";
}

/**
 * Any other binding of the auto-imported name in the file hides it at some call site of the copy,
 * so the copy cannot be replaced by a call to it.
 */
async function blocksAutoImport(copy: FunctionCandidate, name: string): Promise<boolean> {
  const script = await vueScript(copy.file, copy.text);
  const scope = script
    ? analyzeScript(script.text, script.dialect)
    : analyzeScript(copy.text, scopeDialect(copy.file, true));
  if (
    !scope ||
    scope.scopeManager.scopes.some((item) =>
      item.set
        .get(name)
        ?.defs.some(
          (def) =>
            def.type === "ImportBinding" ||
            item.type !== "module" ||
            def.name.range[0] !== copy.nameStart,
        ),
    )
  )
    return true;

  if (!script || copy.name === name) return false;
  const { template } = script.sfc.descriptor;
  if (!template) return false;
  const ast = script.sfc.getTemplateAst();
  if (!ast || template.src || script.sfc.errors.length) return true;
  let blocked = false;
  walkTemplateExpressions(ast, (expression, locals) => {
    if (blocked || locals.has(copy.name)) return;
    if (!templateExpressionReferences(expression).some(({ id }) => id.name === copy.name)) return;
    if (locals.has(name)) blocked = true;
    walk(expression, (node) => {
      if (blocked) return false;
      const bindings = isFunctionNode(node)
        ? [...node.params, ...(node.type !== "ArrowFunctionExpression" ? [node.id] : [])]
        : node.type === "VariableDeclarator"
          ? [node.id]
          : node.type === "CatchClause"
            ? [node.param]
            : node.type === "ClassDeclaration" || node.type === "ClassExpression"
              ? [node.id]
              : [];
      if (bindings.some((binding) => patternNames(binding).includes(name))) blocked = true;
    });
  });
  return blocked;
}

function report(
  ctx: RuleContext,
  copy: FunctionCandidate,
  match: { owner: FunctionCandidate } & AutoImportProvider,
): void {
  const { owner } = match;
  const location = (candidate: FunctionCandidate) =>
    ctx.helpers.rangeFromOffsets(
      candidate.file,
      candidate.text,
      candidate.nameStart,
      candidate.nameEnd,
    );
  const ownerRange = location(owner);
  const keep = { file: owner.relativePath, name: match.name };
  const renamed =
    copy.name === match.name
      ? ""
      : ` and call \`${match.name}\` where this file calls \`${copy.name}\``;
  const importers = copy.exportNames.length
    ? ` In files that import this copy, import \`${match.sourceName}\` from ${keep.file} instead, keeping the existing local name.`
    : "";
  ctx.report(
    diagnostics.NUXT0114({
      why: `\`${copy.name}\` restates \`${match.name}\`, which Nuxt already auto-imports from ${keep.file}:${ownerRange.line} into this file: the bodies, parameter types and return types are equal, and every name they use outside the function resolves to the same binding. The copy keeps the old behavior when the shared one is fixed.`,
      fix: `Delete \`${copy.name}\` from ${copy.relativePath}${renamed}.${importers}`,
    }),
    {
      file: copy.file,
      range: location(copy),
      confidence: "manifest-backed",
      fingerprint: createHash("sha256")
        .update(`${ruleId}\0${copy.relativePath}\0${copy.digest}\0${copy.name}`)
        .digest("hex"),
      related: [{ file: owner.file, range: ownerRange, message: `Keep \`${match.name}\`` }],
      data: {
        keep: { ...keep, bundle: match.bundle },
        delete: { file: copy.relativePath, name: copy.name },
      },
      evidence: [
        {
          kind: "manifest",
          summary: `Nuxt's ${match.bundle === "nuxt" ? "app" : "Nitro"} auto-import list provides \`${match.name}\` from ${keep.file}.`,
        },
        {
          kind: "ast",
          file: copy.file,
          range: location(copy),
          summary: `${copy.tokens} tokens, equal to ${owner.name} after renaming its own locals and name.`,
        },
      ],
    },
  );
}
