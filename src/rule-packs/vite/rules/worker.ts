import { dirname, isAbsolute, relative, resolve } from "pathe";
import { createRule, type RuleContext } from "../../../core/index.js";
import { hostImportResolvers } from "../../../core/internal/host-imports.js";
import {
  analyzeScript,
  analyzeVueScriptBlocks,
  scopeDialect,
} from "../../../core/internal/script-scope.js";
import { parseSfcFile } from "../../../core/internal/sfc.js";
import { isRecord } from "../../../core/internal/utils.js";
import { VITE_CONFIG_FILES } from "../../../core/internal/vite-config-file.js";
import { owningWorkspacePackage } from "../../../core/internal/workspace-packages.js";
import { resolveConst, staticConfig } from "../../../core/internal/static-config.js";
import {
  globalReferenceStarts,
  isFixturePath,
  isIdentifierNamed,
  isServerSidePath,
  readProjectSources,
} from "./shared.js";
import { staticString, TYPE_AND_PARENS, walk, type Node, memberPath } from "../../../core/ast.js";
import { diagnostics } from "../../../diagnostics.js";
import { isNodeBuiltin } from "../../../core/internal/workspace-dependencies.js";

export const requireWorkerUrlPattern = createRule({
  meta: {
    id: "vite/worker/require-worker-url-pattern",
    title: "Use Vite's static worker URL pattern",
    category: "workers",
    severity: "warn",
    confidence: "heuristic-high",
    docsUrl: "https://vite.dev/guide/features.html#web-workers",
    requires: { script: true },
  },
  create(ctx) {
    return {
      NewExpression(node) {
        if (!isWorkerConstructor(node)) return;
        if (isFixturePath(ctx.file.relativePath)) return;
        const first = node.arguments.at(0);
        if (isStaticNewUrlWithImportMeta(first)) return;
        if (!isStaticStringOrNewUrl(first)) return;
        const path = staticString(first, TYPE_AND_PARENS);
        if (path && mayBePublicWorker(ctx, path)) return;
        ctx.report(
          diagnostics.VITE0021({
            why: "Vite bundles a worker only when its URL is new URL('<literal>', import.meta.url). This URL is resolved by the browser at runtime and the worker file is not bundled.",
            fix: "Construct workers with new Worker(new URL('./worker.ts', import.meta.url)).",
          }),
          {
            ruleId: "vite/worker/require-worker-url-pattern",
            severity: ctx.severity,
            category: "workers",
            file: ctx.file.path,
            range: ctx.range(node),
          },
        );
      },
    };
  },
});

export const noDynamicWorkerUrl = createRule({
  meta: {
    id: "vite/worker/no-dynamic-worker-url",
    title: "Keep Vite worker URLs static",
    examples: [
      {
        title: "Spell the worker path out",
        language: "ts",
        filename: "src/workers.ts",
        invalid:
          "export function startWorker(name: string) {\n  return new Worker(new URL(`./workers/${name}.ts`, import.meta.url), { type: 'module' })\n}",
        valid:
          "export function startWorker() {\n  return new Worker(new URL('./workers/search.ts', import.meta.url), { type: 'module' })\n}",
      },
    ],
    category: "workers",
    severity: "warn",
    confidence: "heuristic-high",
    docsUrl: "https://vite.dev/guide/features.html#web-workers",
    requires: { script: true },
  },
  create(ctx) {
    return {
      NewExpression(node) {
        if (!isWorkerConstructor(node)) return;
        const first = node.arguments.at(0);
        if (isFixturePath(ctx.file.relativePath)) return;
        if (first?.type !== "NewExpression" || !isIdentifierNamed(first.callee, "URL")) return;
        if (staticString(first.arguments.at(0), TYPE_AND_PARENS)) return;
        ctx.report(
          diagnostics.VITE0019({
            why: "Vite only bundles a worker when new URL() inside new Worker() has a literal path. This path is computed, so the worker file is not emitted in the build.",
            fix: "Write one new Worker(new URL('./file.ts', import.meta.url)) per worker file and select between them at runtime, or import the worker with the ?worker suffix.",
          }),
          {
            ruleId: "vite/worker/no-dynamic-worker-url",
            severity: ctx.severity,
            category: "workers",
            file: ctx.file.path,
            range: ctx.range(first),
          },
        );
      },
    };
  },
});

export const noNodeApiInWorker = createRule({
  meta: {
    id: "vite/worker/no-node-api-in-worker",
    title: "Do not use Node APIs in browser workers",
    category: "workers",
    severity: "error",
    confidence: "heuristic-medium",
    docsUrl: "https://vite.dev/guide/features.html#web-workers",
    requires: { script: true, crossFile: true },
    cacheScope: "none",
  },
  async create(ctx) {
    if (isServerSidePath(ctx.file.relativePath)) return;
    const workerEntries = await browserWorkerEntries(ctx);
    if (!isExplicitWorkerEntry(ctx.file.relativePath) && !workerEntries.has(ctx.file.path)) return;
    let processReferences: Set<number> | null | undefined;
    return {
      ImportDeclaration(node) {
        if (node.importKind === "type") return;
        const source = node.source.value;
        if (!isNodeBuiltin(source)) return;
        ctx.report(
          diagnostics.VITE0020({
            why: `Browser worker "${ctx.file.relativePath}" imports Node module "${source}". Vite replaces Node built-ins with an empty module in browser code, so the import fails when it is used.`,
            fix: "Move Node work to server code or replace it with browser-compatible APIs.",
          }),
          {
            ruleId: "vite/worker/no-node-api-in-worker",
            severity: ctx.severity,
            category: "workers",
            file: ctx.file.path,
            range: ctx.range(node),
          },
        );
      },
      Identifier(node) {
        if (node.name !== "process") return;
        if (processReferences === undefined)
          processReferences = globalReferenceStarts(ctx, new Set(["process"]));
        if (ctx.helpers.isTypeOnlyContext(node) || processReferences?.has(node.start) === false)
          return;
        ctx.report(
          diagnostics.VITE0020({
            why: `Browser worker "${ctx.file.relativePath}" reads process, which does not exist in a Web Worker.`,
            fix: "Read build-time values from import.meta.env, and move anything else that needs process to server code.",
          }),
          {
            ruleId: "vite/worker/no-node-api-in-worker",
            severity: ctx.severity,
            category: "workers",
            file: ctx.file.path,
            range: ctx.range(node),
          },
        );
      },
    };
  },
});

type PublicWorkerLocation = { publicDir: string; base: string | undefined };

const workerUrlOrigin = "http://vite.dev";

function mayBePublicWorker(ctx: RuleContext, url: string): boolean {
  if (!url.startsWith("/") || url.startsWith("//")) return false;
  if (url.split(/[?#]/, 1)[0].includes("\\")) return false;
  const location = workerPublicLocation(ctx);
  if (!location) return false;
  const { publicDir, base } = location;
  const parsed = URL.parse(url, workerUrlOrigin);
  if (!parsed || parsed.origin !== workerUrlOrigin) return false;
  const { pathname } = parsed;
  if (base !== undefined) {
    return (
      pathname.startsWith(base) &&
      hasPublicWorkerFile(ctx, publicDir, pathname.slice(base.length - 1))
    );
  }
  for (let start = 0; start !== -1; start = pathname.indexOf("/", start + 1)) {
    if (hasPublicWorkerFile(ctx, publicDir, pathname.slice(start))) return true;
  }
  return false;
}

function hasPublicWorkerFile(ctx: RuleContext, publicDir: string, pathname: string): boolean {
  const path = decodeWorkerPath(pathname);
  if (path.includes("\\") || path.endsWith("/")) return false;
  const target = resolve(publicDir, `.${path}`);
  const subpath = relative(publicDir, target);
  return (
    !!subpath &&
    subpath !== ".." &&
    !subpath.startsWith("../") &&
    !isAbsolute(subpath) &&
    ctx.fs.stat(target)?.isFile() === true
  );
}

function decodeWorkerPath(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

function workerPublicLocation(ctx: RuleContext): PublicWorkerLocation | false {
  const { root, inventory, workspacePackages } = ctx.project;
  // The inventory's Vite facts are untyped JSON; each field is checked before use.
  const vite = inventory?.vite as
    | { root?: string; publicDir?: string | false; base?: string }
    | undefined;
  if (vite?.publicDir !== undefined) {
    return vite.publicDir
      ? publicWorkerLocation(resolve(root, vite.root ?? ".", vite.publicDir), vite.base ?? "/")
      : false;
  }
  const projectRoot = resolve(
    root,
    owningWorkspacePackage(workspacePackages ?? [], ctx.file.relativePath),
  );
  const key = `vite:worker-public-location:${projectRoot}`;
  const cached = ctx.cache.get<PublicWorkerLocation | false>(key);
  if (cached !== undefined) return cached;
  const location = staticPublicWorkerLocation(ctx, projectRoot);
  ctx.cache.set(key, location);
  return location;
}

function publicWorkerLocation(
  publicDir: string,
  base: string | undefined,
): PublicWorkerLocation | false {
  if (base === undefined) return { publicDir, base };
  const pathname = base.startsWith(".") ? "/" : URL.parse(base, workerUrlOrigin)?.pathname;
  return pathname ? { publicDir, base: pathname.endsWith("/") ? pathname : `${pathname}/` } : false;
}

function staticPublicWorkerLocation(ctx: RuleContext, root: string): PublicWorkerLocation | false {
  const file = VITE_CONFIG_FILES.map((name) => resolve(root, name)).find((candidate) =>
    ctx.fs.stat(candidate)?.isFile(),
  );
  if (!file) return { publicDir: resolve(root, "public"), base: "/" };
  const scope = analyzeScript(ctx.fs.readText(file) ?? "", "ts");
  if (!scope) return false;
  const config = staticConfig(scope);
  if (!config) return false;
  const rootOption = config.has("root")
    ? staticString(resolveConst(scope, config.get("root"), true), TYPE_AND_PARENS)
    : ".";
  const publicDir = config.has("publicDir")
    ? staticString(resolveConst(scope, config.get("publicDir"), true), TYPE_AND_PARENS)
    : "public";
  const base = config.has("base")
    ? staticString(resolveConst(scope, config.get("base"), true), TYPE_AND_PARENS)
    : "/";
  return rootOption !== undefined && publicDir
    ? publicWorkerLocation(resolve(root, rootOption, publicDir), base)
    : false;
}

function isWorkerConstructor(node: Node): boolean {
  return (
    node.type === "NewExpression" &&
    (isIdentifierNamed(node.callee, "Worker") || isIdentifierNamed(node.callee, "SharedWorker"))
  );
}

function isStaticNewUrlWithImportMeta(node: Node | undefined): boolean {
  return Boolean(
    node?.type === "NewExpression" &&
    isIdentifierNamed(node.callee, "URL") &&
    staticString(node.arguments.at(0), TYPE_AND_PARENS) &&
    memberPath(node.arguments.at(1)) === "import.meta.url",
  );
}

function isStaticStringOrNewUrl(node: Node | undefined): boolean {
  return Boolean(staticString(node, TYPE_AND_PARENS) || node?.type === "NewExpression");
}

function isExplicitWorkerEntry(path: string): boolean {
  return /\.worker\.[cm]?[jt]sx?$/.test(path) || /(?:^|\/)workers?\/.+\.[cm]?[jt]sx?$/.test(path);
}

function browserWorkerEntries(ctx: RuleContext) {
  const cacheKey = "vite:browser-worker-entries";
  const cached = ctx.cache.get<Promise<Set<string>>>(cacheKey);
  if (cached) return cached;
  const entries = collectBrowserWorkerEntries(ctx);
  ctx.cache.set(cacheKey, entries);
  return entries;
}

async function collectBrowserWorkerEntries(ctx: RuleContext) {
  const vite = ctx.project.runtimeEvidence?.vite;
  const inventory = ctx.project.inventory?.vite;
  const resolveTransformedImport =
    isRecord(vite) && isRecord(inventory) && inventory.command === "build"
      ? hostImportResolvers.get(vite)
      : undefined;
  const entries = new Set<string>();
  const pending: Array<Promise<void>> = [];
  for (const { file, text } of await readProjectSources(ctx)) {
    if (isServerSidePath(file) || !/worker/i.test(text)) continue;
    const scope = file.endsWith(".vue")
      ? analyzeVueScriptBlocks((await parseSfcFile(file, text)).descriptor, text)
      : analyzeScript(text, scopeDialect(file));
    if (!scope) continue;
    walk(scope.ast, (node) => {
      if (node.type === "NewExpression" && isWorkerConstructor(node)) {
        if (scope.references.get(node.callee)?.resolved) return;
        const url = node.arguments.at(0);
        if (url?.type !== "NewExpression" || !isStaticNewUrlWithImportMeta(url)) return;
        if (scope.references.get(url.callee)?.resolved) return;
        const path = staticString(url.arguments.at(0), TYPE_AND_PARENS);
        if (path) entries.add(resolve(dirname(file), path));
      } else {
        const source = runtimeModuleSource(node);
        if (!source) return;
        const [path, query] = splitQuery(source);
        if (!workerQuery.test(query)) return;
        if (!isInlineTypeOnly(node)) {
          entries.add(resolve(dirname(file), path));
          return;
        }
        if (!resolveTransformedImport) return;
        pending.push(
          resolveTransformedImport(source, file, "worker").then((id) => {
            if (!id) return;
            const [target, query] = splitQuery(id);
            if (isAbsolute(target) && workerQuery.test(query)) entries.add(target);
          }),
        );
      }
    });
  }
  await Promise.all(pending);
  return entries;
}

function runtimeModuleSource(node: Node): string | undefined {
  switch (node.type) {
    case "ImportDeclaration":
      return node.importKind === "type" ? undefined : node.source.value;
    case "ExportNamedDeclaration":
      return node.exportKind === "type" ? undefined : node.source?.value;
    case "ExportAllDeclaration":
      return node.exportKind === "type" ? undefined : node.source.value;
  }
}

function isInlineTypeOnly(node: Node): boolean {
  if (node.type === "ImportDeclaration") {
    return (
      node.specifiers.length > 0 &&
      node.specifiers.every((item) => item.type === "ImportSpecifier" && item.importKind === "type")
    );
  }
  return (
    node.type === "ExportNamedDeclaration" &&
    node.specifiers.length > 0 &&
    node.specifiers.every((item) => item.exportKind === "type")
  );
}

const workerQuery = /(?:^|&)(?:worker|sharedworker)(?:&|$)/;

function splitQuery(source: string): [path: string, query: string] {
  const index = source.indexOf("?");
  return index === -1 ? [source, ""] : [source.slice(0, index), source.slice(index + 1)];
}
