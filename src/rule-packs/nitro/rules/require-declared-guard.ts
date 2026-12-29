import { dirname, join, relative, resolve } from "pathe";
import type { DeclaredGuard, RuleContext } from "../../../core/index.js";
import {
  isFunctionNode,
  memberName,
  moduleExportName,
  propertyKey,
  scopeNode,
  scopeProgram,
  unwrapExpression,
  walk,
  TYPE_PARENS_CHAIN,
  type FunctionNode,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import {
  declaredGuardsFor,
  guardCoversRoute,
  guardRoutes,
} from "../../../core/internal/declared-guards.js";
import {
  analyzeScript,
  scopeDialect,
  type ScriptScope,
} from "../../../core/internal/script-scope.js";
import { diagnostics } from "../diagnostics.js";
import {
  BODY_VALIDATORS,
  BUILTIN_CONSTRUCTORS,
  BUILTIN_FUNCTIONS,
  DB_FACTORIES,
  FETCHERS,
  FS_SOURCES,
  GLOBAL_NAMESPACES,
  HANDLER_FACTORIES,
  PURE_SOURCES,
  RUNTIME_READERS,
  RUNTIME_SOURCES,
  RUNTIME_WRITERS,
  STORAGE_FACTORIES,
} from "./handler-writes/apis.js";
import {
  constInitializer,
  nitroHandlerFunction,
  nitroHandlerFunctions,
  nitroHandlerOptions,
  resolvedVariable,
  resolvesToImport,
  walkOwnBody,
} from "./nitro-handlers.js";
import { readStaticConfigOptions } from "./nitro-static-config.js";
import { routeMethodSuffix } from "./request-helpers.js";
import {
  hasCustomScanIgnore,
  nitroFileRoutePath,
  nitroRouteFile,
  nitroScannedFile,
  nitroServerDirs,
} from "./server-layout.js";
import { createRule } from "./shared.js";

const RULE_ID = "nitro/security/require-declared-guard";
const REQUEST_URL_MODULES = new Set(["h3"]);
const SERVER_IMPORTS = new Set(["#imports"]);
const BODY_READERS = new Set([
  "readBody",
  "readValidatedBody",
  "readRawBody",
  "readFormData",
  "readMultipartFormData",
]);
const REQUEST_BODY_METHODS = new Set(["json", "text", "formData", "arrayBuffer", "blob", "bytes"]);
const DATA_FACTORIES = new Set([...STORAGE_FACTORIES, ...DB_FACTORIES, "useKV"]);
const HUB_MODULES = new Set(["hub:db", "hub:kv", "hub:blob"]);
// Framework and language functions that never call a project guard.
const FRAMEWORK_CALLS = new Set([
  ...BODY_READERS,
  ...BODY_VALIDATORS,
  ...DATA_FACTORIES,
  ...RUNTIME_READERS,
  ...RUNTIME_WRITERS,
  ...FETCHERS,
  ...BUILTIN_FUNCTIONS,
  ...HANDLER_FACTORIES,
]);
const GLOBAL_OBJECTS = new Set([
  ...GLOBAL_NAMESPACES,
  ...BUILTIN_CONSTRUCTORS,
  "Reflect",
  "Buffer",
  "process",
  "globalThis",
]);
// Config options that register handlers or middleware from a file Doctor does not follow.
const HANDLER_REGISTRATIONS = new Set([
  "handlers",
  "devHandlers",
  "serverHandlers",
  "devServerHandlers",
]);
const MIDDLEWARE_DIR = new Set(["middleware"]);
// Config that registers routes or moves the scan, so the scanned files are not every route.
const ROUTE_REGISTRATIONS = new Set([
  "handlers",
  "devHandlers",
  "routes",
  "scanDirs",
  "apiDir",
  "routesDir",
  "serverHandlers",
  "devServerHandlers",
]);

interface ServerRoute {
  file: string;
  route: string;
  method?: string;
}

interface ServerMiddleware {
  file: string;
  registered: boolean;
  /** The route the middleware is mounted on; none runs it for every request. */
  route?: string;
  method?: string;
}

/**
 * Where a function first calls the guard, relative to its first body or storage read. `helper`
 * names a project function that may call the guard where Doctor cannot see it.
 */
type GuardOrder =
  | { kind: "first" }
  | { kind: "late"; guard: Node; read: Read }
  | { kind: "partial"; guard: Node; conditions: Node[][]; helper?: string }
  | { kind: "missing" };

type Coverage = "covers" | "conditional" | "none";

interface Read {
  node: Node;
  label: string;
}

type ReadEvidence = Read | "possible";

/** Middleware coverage of every route, or per route when the guard sits behind a condition. */
type MiddlewareGuard = Coverage | ((route: string, pathsComparable: boolean) => Coverage);

/** What the routes share: each answer is worked out once and released when the Rule ends. */
interface GuardEvidence {
  autoImports: () => ReturnType<typeof autoImportedFunctions>;
  synchronous: (guard: string) => SynchronousGuard;
  middleware: (file: string, guard: string) => MiddlewareGuard;
}

export const requireDeclaredGuard = createRule({
  meta: {
    id: RULE_ID,
    title: "Run the declared guard before a route reads data",
    category: "security",
    severity: "error",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://nitro.build/docs/routing#middleware",
    examples: [
      {
        title: "Call the declared guard before reading the body",
        language: "ts",
        filename: "server/api/admin/invite.post.ts",
        files: {
          "server/utils/auth.ts":
            'import type { H3Event } from "h3";\nexport async function requireAdmin(event: H3Event) {\n  if (!event.context.user?.admin) throw createError({ statusCode: 403 });\n}\n',
        },
        config: { guards: [{ routes: "/api/admin/**", guard: "requireAdmin" }] },
        invalid:
          "export default defineEventHandler(async (event) => {\n  const body = await readBody(event);\n  await requireAdmin(event);\n  return body;\n});\n",
        valid:
          "export default defineEventHandler(async (event) => {\n  await requireAdmin(event);\n  return readBody(event);\n});\n",
      },
    ],
    execution: "workspace",
    cacheScope: "none",
    requires: { nitro: true, crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["ast"],
    cost: "small",
  },
  create(ctx) {
    return {
      onWorkspaceEnd() {
        const guards = ctx.project.guards;
        if (!guards?.length) return;
        const serverDirs = nitroServerDirs(ctx);
        const manifest = ctx.project.nuxt?.manifest;
        const registered = manifest?.isCurrent ? manifest.resolvedServerHandlers : undefined;
        const routes = registered
          ? registered.flatMap((handler) =>
              !handler.middleware && handler.route
                ? [
                    {
                      file: handler.file,
                      route: handler.route,
                      method: handler.method?.toUpperCase(),
                    },
                  ]
                : [],
            )
          : serverDirs.flatMap((dir) => scannedRoutes(ctx, dir));
        const scanUncertain = !registered && hasCustomScanIgnore(ctx);
        const middleware = registered
          ? registered.flatMap((handler) =>
              handler.middleware
                ? [
                    {
                      file: handler.file,
                      registered: true,
                      route: handler.route || undefined,
                      method: handler.method,
                    },
                  ]
                : [],
            )
          : serverDirs.flatMap((dir) => scannedMiddleware(ctx, dir, !scanUncertain));
        const unreadRegistration = registered ? undefined : configHandlerRegistration(ctx);
        const nitroMajor = registered ? manifest?.nitroMajorVersion : undefined;
        if (scanUncertain)
          recordGap(
            ctx,
            "Doctor cannot verify which Nitro server middleware is registered under the custom scan settings.",
            [],
          );
        const evidence = guardEvidence(ctx);
        const seen = new Set<string>();
        for (const route of routes) {
          const key = JSON.stringify([route.file, route.route, route.method]);
          if (seen.has(key)) continue;
          seen.add(key);
          for (const guard of declaredGuardsFor(ctx.project, route.route, route.method))
            checkRoute(ctx, route, guard, middleware, evidence, { nitroMajor, unreadRegistration });
        }
        const unmatched = guards.filter(
          (guard) => !routes.some((route) => guardCoversRoute(guard, route.route, route.method)),
        );
        if (!unmatched.length) return;
        if (!routeListComplete(ctx, serverDirs)) {
          recordGap(
            ctx,
            `Doctor cannot list every Nitro route here, so it does not report guard declarations that match no route: ${unmatched.flatMap(guardRoutes).join(", ")}.`,
            [],
          );
          return;
        }
        for (const guard of unmatched) reportUnmatched(ctx, guard);
      },
    };
  },
});

function scannedRoutes(ctx: RuleContext, serverDir: string): ServerRoute[] {
  return ["api", "routes"].flatMap((dir) =>
    (ctx.fs.readDirRecursive(join(serverDir, dir)) ?? []).flatMap((entry) => {
      const file = resolve(serverDir, dir, entry);
      const routeFile = nitroRouteFile(ctx, file);
      if (!routeFile || !ctx.fs.stat(file)?.isFile()) return [];
      const method = routeMethodSuffix(routeFile.path) ?? undefined;
      return [{ file, route: nitroFileRoutePath(ctx, routeFile), method }];
    }),
  );
}

function scannedMiddleware(
  ctx: RuleContext,
  serverDir: string,
  registered: boolean,
): ServerMiddleware[] {
  const directory = join(serverDir, "middleware");
  return (ctx.fs.readDirRecursive(directory) ?? [])
    .map((entry) => resolve(directory, entry))
    .filter((file) => nitroScannedFile(ctx, file, MIDDLEWARE_DIR) && ctx.fs.stat(file)?.isFile())
    .sort()
    .map((file) => ({ file, registered }));
}

function routeListComplete(ctx: RuleContext, serverDirs: string[]): boolean {
  if (ctx.project.framework === "nuxt") {
    const manifest = ctx.project.nuxt?.manifest;
    return Boolean(
      manifest?.isCurrent &&
      manifest.resolvedServerHandlers &&
      !manifest.nitroRegistrationResolutionIncomplete,
    );
  }
  if (!serverDirs.length || hasCustomScanIgnore(ctx)) return false;
  return !readStaticConfigOptions(ctx, "nitro").some(({ path }) =>
    ROUTE_REGISTRATIONS.has(path.at(-1) ?? ""),
  );
}

/**
 * The config option that registers handlers Doctor does not read, such as `handlers`, or
 * `config` when part of the config is unreadable.
 */
function configHandlerRegistration(ctx: RuleContext): string | undefined {
  const options = readStaticConfigOptions(ctx, ctx.project.framework === "nuxt" ? "nuxt" : "nitro");
  for (const { path, value } of options) {
    if (!path.length && value === null) return "config";
    if (HANDLER_REGISTRATIONS.has(path.at(-1) ?? "")) return path.join(".");
  }
}

function checkRoute(
  ctx: RuleContext,
  route: ServerRoute,
  guard: DeclaredGuard,
  middleware: ServerMiddleware[],
  evidence: GuardEvidence,
  registration: { nitroMajor?: number; unreadRegistration?: string },
) {
  const conditionalMiddleware: string[] = [];
  // rou3 calls method-agnostic middleware only as a fallback to a method-specific one on the
  // same pattern, so Doctor cannot tell which of them Nitro 3 dispatches.
  const methodMounts = new Set(middleware.flatMap((item) => (item.method ? [item.route] : [])));
  for (const item of middleware) {
    let mount = mountCoverage(item, route.route, registration.nitroMajor);
    if (mount === "none") continue;
    if (registration.nitroMajor !== 2 && !item.method && methodMounts.has(item.route))
      mount = "conditional";
    // h3 v1 strips a prefix mount from event.path, so path checks inside it see another path.
    const pathsComparable = !item.route || item.route === "/";
    const found = evidence.middleware(item.file, guard.guard);
    const coverage = typeof found === "string" ? found : found(route.route, pathsComparable);
    if (item.registered && mount === "covers" && coverage === "covers") return;
    if (coverage !== "none") conditionalMiddleware.push(item.file);
  }
  const text = ctx.fs.readText(route.file) ?? "";
  const scope = analyzeScript(text, scopeDialect(route.file));
  const sync = evidence.synchronous(guard.guard);
  const hooks = scope ? factoryHookOrder(scope, guard.guard, sync) : undefined;
  const hook = hooks?.order;
  if (hook?.kind === "first") return;
  const handler = scope ? nitroHandlerFunctions(scope).at(0) : undefined;
  const display = toDisplay(ctx, route.file);
  const declared = `${guard.guard}() for ${route.method ? `${route.method} ` : ""}${route.route}`;
  if (!scope || !handler) {
    recordGap(
      ctx,
      `Doctor cannot follow the default export of ${display}, so it cannot prove that ${declared} runs.`,
      [route.file],
    );
    return;
  }
  const order =
    hook?.kind === "late"
      ? hook
      : guardOrder(functionEvidence(scope, handler, guard.guard, sync), hooks?.read);
  if (order.kind === "first" && !hook) return;
  const at = (node: Node) => ctx.helpers.rangeFromOffsets(route.file, text, node.start, node.end);
  const metadata = {
    ruleId: RULE_ID,
    severity: ctx.severity,
    category: "security",
    file: route.file,
  };
  if (
    order.kind === "late" &&
    !conditionalMiddleware.length &&
    !registration.unreadRegistration &&
    hook?.kind !== "partial"
  ) {
    const range = at(order.guard);
    const readInHook = hook === order || hooks?.read === order.read;
    const reader = readInHook ? "An onRequest hook" : "This handler";
    const location = readInHook
      ? "an earlier onRequest hook"
      : "the first statement of the handler";
    ctx.report(
      diagnostics.NITRO0039({
        why: `The project declares that ${declared} must run before the route reads the request or storage. ${reader} calls ${order.read.label} first, so an unauthorized request is read before ${guard.guard}() rejects it.`,
        fix: `Move \`await ${guard.guard}(event)\` before ${order.read.label}, in ${location} or in server middleware that runs for ${route.route}.`,
      }),
      {
        ...metadata,
        range,
        confidence: "proven",
        related: [
          {
            file: route.file,
            range: at(order.read.node),
            message: `${order.read.label} runs first`,
          },
        ],
        evidence: [
          {
            kind: "ast",
            file: route.file,
            range,
            summary: `${guard.guard}() runs after ${order.read.label}`,
          },
        ],
      },
    );
    return;
  }
  const partial = hook?.kind === "partial" ? hook : order.kind === "partial" ? order : undefined;
  const unread = registration.unreadRegistration;
  if (partial || conditionalMiddleware.length || unread) {
    const range = at(partial?.guard ?? handler);
    const where = partial?.helper
      ? `${guard.guard}() may run inside ${partial.helper}, a project function that runs before the route reads, and Doctor does not follow calls into it`
      : partial
        ? `Doctor found a possible ${guard.guard}() call in the handler or its request hooks`
        : conditionalMiddleware.length
          ? `Doctor found a possible ${guard.guard}() call in server middleware (${conditionalMiddleware.map((file) => toDisplay(ctx, file)).join(", ")})`
          : `The ${unread === "config" ? "server config" : `\`${unread}\` config option`} registers server handlers Doctor does not read, so middleware there may run ${guard.guard}()`;
    const fix = partial?.helper
      ? `Call \`await ${guard.guard}(event)\` in the handler before any reads so the route shows its guard, or suppress this Diagnostic with the reason if ${partial.helper} calls it first.`
      : partial || conditionalMiddleware.length
        ? `Call \`await ${guard.guard}(event)\` unconditionally before any reads in request hooks or the handler, or in server middleware without a path condition. If the condition covers ${route.route}, keep it and suppress this Diagnostic with the reason.`
        : `Call \`await ${guard.guard}(event)\` in the handler before any reads, or suppress this Diagnostic with the reason if registered middleware runs it for ${route.route}.`;
    ctx.report(
      diagnostics.NITRO0039({
        why: `The project declares that ${declared} must run before the route reads the request or storage. ${where}, but cannot prove that it completes before reads on every request to ${route.route}. This is partial evidence: the guard may still run.`,
        fix,
      }),
      {
        ...metadata,
        range,
        confidence: "heuristic-medium",
        related: conditionalMiddleware.map((file) => ({
          file,
          message: `Possible middleware call to ${guard.guard}()`,
        })),
        evidence: [
          {
            kind: "ast",
            file: route.file,
            range,
            summary: partial?.helper
              ? `${guard.guard}() may run inside ${partial.helper}`
              : `Could not establish that ${guard.guard}() completes before reads`,
          },
        ],
      },
    );
    return;
  }
  const range = at(handler);
  ctx.report(
    diagnostics.NITRO0038({
      why: `The project declares that ${declared} must run before the route reads the request or storage. No server middleware that runs for ${route.route} calls ${guard.guard}(), and the handler calls neither ${guard.guard}() nor a project function that could call it before the route reads, so every request reaches the handler unchecked.`,
      fix: `Add \`await ${guard.guard}(event)\` as the first statement of the handler, or call it from server middleware that runs for ${route.route}. If a helper already calls it, call the guard in the handler directly so the route shows its guard.`,
    }),
    {
      ...metadata,
      range,
      confidence: "proven",
      evidence: [{ kind: "ast", file: route.file, range, summary: `No ${guard.guard}() call` }],
    },
  );
}

/**
 * Whether middleware runs for every request to `route`, for some, or for none. Nitro 2 mounts
 * middleware on a literal path prefix, Nitro 3 on a route pattern; without the version, Doctor
 * only trusts what holds for both.
 */
function mountCoverage(middleware: ServerMiddleware, route: string, nitroMajor?: number): Coverage {
  const { route: mount, method } = middleware;
  let coverage: Coverage = "covers";
  if (mount) {
    const prefix = prefixMountCoverage(route, mount);
    const pattern = patternMountCoverage(mount, route);
    if (nitroMajor === 2) coverage = prefix;
    else if (nitroMajor === 3) coverage = pattern;
    else coverage = prefix === pattern ? prefix : "conditional";
  }
  return method && coverage === "covers" ? "conditional" : coverage;
}

function prefixMountCoverage(route: string, mount: string): Coverage {
  mount = mount.replace(/\/+$/, "") || "/";
  const fixed = routePrefix(route);
  if (fixed.startsWith(mount)) return "covers";
  return fixed !== route && mount.startsWith(fixed) ? "conditional" : "none";
}

function patternMountCoverage(mount: string, route: string): Coverage {
  if (mount === route) return "covers";
  const fixed = routePrefix(route);
  const mountFixed = routePrefix(mount);
  if (mount === `${mountFixed}**` && mountFixed.endsWith("/") && fixed.startsWith(mountFixed))
    return "covers";
  return fixed.startsWith(mountFixed) || mountFixed.startsWith(fixed) ? "conditional" : "none";
}

/** The literal part of a route before its first parameter or wildcard. */
function routePrefix(route: string): string {
  return route.split(/[:*]/)[0] ?? route;
}

function guardEvidence(ctx: RuleContext): GuardEvidence {
  let imports: ReturnType<typeof autoImportedFunctions> | undefined;
  const synchronous = new Map<string, SynchronousGuard>();
  const middleware = new Map<string, MiddlewareGuard>();
  const evidence: GuardEvidence = {
    autoImports: () => (imports ??= autoImportedFunctions(ctx)),
    synchronous(guard) {
      let found = synchronous.get(guard);
      if (!found) synchronous.set(guard, (found = synchronousGuard(ctx, evidence, guard)));
      return found;
    },
    middleware(file, guard) {
      const key = JSON.stringify([file, guard]);
      let found = middleware.get(key);
      if (!found) middleware.set(key, (found = middlewareGuard(ctx, evidence, file, guard)));
      return found;
    },
  };
  return evidence;
}

/**
 * Whether the middleware runs the guard: on every request, only behind a condition that may hold
 * for the route, or not at all.
 */
function middlewareGuard(
  ctx: RuleContext,
  evidence: GuardEvidence,
  file: string,
  guard: string,
): MiddlewareGuard {
  const text = ctx.fs.readText(file) ?? "";
  const scope = analyzeScript(text, scopeDialect(file));
  const handler = scope ? nitroHandlerFunctions(scope).at(0) : undefined;
  if (!scope || !handler) return "conditional";
  const possibleHelper = () =>
    reachesGuard(ctx, evidence, file, scope, handler, guard) ? "conditional" : "none";
  if (!text.includes(guard)) return possibleHelper();
  const sync = evidence.synchronous(guard);
  const hooks = factoryHookOrder(scope, guard, sync);
  const order =
    hooks?.order ?? guardOrder(functionEvidence(scope, handler, guard, sync), hooks?.read);
  if (order.kind === "first") return "covers";
  if (order.kind === "late") return "conditional";
  if (order.kind === "missing") return possibleHelper();
  let helper: Coverage | undefined;
  return (route, pathsComparable) =>
    order.conditions.every((tests) =>
      tests.some((test) => pathsComparable && excludesRoute(scope, handler, test, route)),
    )
      ? (helper ??= possibleHelper())
      : "conditional";
}

const EXPORTED_NAME = /export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g;
const AUTO_IMPORT_OPTIONS = new Set(["modules", "imports", "scanDirs", "plugins"]);
const SOURCE_EXTENSIONS = ["", ".ts", ".mts", ".js", ".mjs", "/index.ts", "/index.js"];
type FunctionExport = { file: string; name: string };

/**
 * The file each auto-imported server function comes from: what Nitro resolved, or for a plain
 * Nitro project the exports of its `utils` folders. Undefined when Doctor cannot tell.
 */
function autoImportedFunctions(ctx: RuleContext): Map<string, FunctionExport | undefined> {
  const nitro = ctx.project.nuxt?.nitroAutoImports;
  const exported = new Map<string, FunctionExport | undefined>();
  const add = (binding: string, target: FunctionExport) => {
    exported.set(binding, exported.has(binding) ? undefined : target);
  };
  if (nitro?.authoritative && nitro.entries) {
    for (const entry of nitro.entries)
      if (!entry.type)
        add(entry.as ?? entry.name, {
          name: entry.name,
          file: resolve(ctx.project.root, entry.from),
        });
    return exported;
  }
  if (
    ctx.project.framework !== "nitro" ||
    readStaticConfigOptions(ctx, "nitro").some(({ path }) =>
      path.some((part) => AUTO_IMPORT_OPTIONS.has(part)),
    )
  )
    return exported;
  for (const dir of nitroServerDirs(ctx))
    for (const entry of ctx.fs.readDirRecursive(join(dir, "utils")) ?? []) {
      const file = resolve(dir, "utils", entry);
      for (const [, name] of ctx.fs.readText(file)?.matchAll(EXPORTED_NAME) ?? [])
        if (name) add(name, { file, name });
    }
  return exported;
}

function exportedFunction(scope: ScriptScope, name: string): FunctionNode | undefined {
  for (const statement of scopeProgram(scope).body) {
    if (statement.type === "ExportDefaultDeclaration" && name === "default")
      return localFunction(scope, statement.declaration);
    if (statement.type !== "ExportNamedDeclaration" || statement.source) continue;
    const declaration = statement.declaration;
    if (declaration?.type === "FunctionDeclaration" && declaration.id?.name === name)
      return declaration;
    if (declaration?.type === "VariableDeclaration" && declaration.kind === "const")
      for (const item of declaration.declarations)
        if (item.id.type === "Identifier" && item.id.name === name)
          return localFunction(scope, item.init);
    for (const item of statement.specifiers)
      if (moduleExportName(item.exported) === name) return localFunction(scope, item.local);
  }
}

function localFunction(scope: ScriptScope, expression: Node | null): FunctionNode | undefined {
  const node = unwrapExpression(expression, TYPE_PARENS_CHAIN);
  if (isFunctionNode(node)) return node;
  if (node?.type !== "Identifier") return undefined;
  const defs = resolvedVariable(scope, node)?.defs;
  const definition = defs?.length === 1 ? defs[0] : undefined;
  const fn =
    definition?.type === "FunctionName"
      ? scopeNode(definition.node)
      : unwrapExpression(constInitializer(scope, node), TYPE_PARENS_CHAIN);
  return isFunctionNode(fn) ? fn : undefined;
}

/** An unresolved project callee may reach the guard; only inspect functions with known bindings. */
function reachesGuard(
  ctx: RuleContext,
  evidence: GuardEvidence,
  start: string,
  initialScope: ScriptScope,
  handler: FunctionNode,
  guard: string,
): boolean {
  const scopes = new Map([[start, initialScope]]);
  const queue = [{ scope: initialScope, file: start, fn: handler, root: true }];
  const seen = new Set<FunctionNode>();
  const visitCallee = (scope: ScriptScope, file: string, callee: Node, fn?: FunctionNode) => {
    if (readLabel(scope, callee) || !projectFunction(scope, callee, fn)) return false;
    if (callee.type !== "Identifier") return true;
    const local = localFunction(scope, callee);
    if (local) {
      queue.push({ scope, file, fn: local, root: false });
      return false;
    }
    const variable = resolvedVariable(scope, callee);
    const definition = variable?.defs.length === 1 ? variable.defs[0] : undefined;
    let target: FunctionExport | undefined;
    if (!variable) target = evidence.autoImports().get(callee.name);
    else if (
      definition?.type === "ImportBinding" &&
      definition.parent.type === "ImportDeclaration"
    ) {
      const source = String(definition.parent.source.value);
      const binding = scopeNode(definition.node);
      const name =
        binding.type === "ImportSpecifier"
          ? moduleExportName(binding.imported)
          : binding.type === "ImportDefaultSpecifier"
            ? "default"
            : undefined;
      if (name && source === "#imports") target = evidence.autoImports().get(name);
      if (name && source.startsWith(".")) {
        const base = resolve(dirname(file), source);
        const path = SOURCE_EXTENSIONS.map((extension) => base + extension).find((path) =>
          ctx.fs.stat(path)?.isFile(),
        );
        if (path) target = { file: path, name };
      }
    }
    if (!target) return true;
    let importedScope = scopes.get(target.file);
    if (!importedScope) {
      const text = ctx.fs.readText(target.file);
      importedScope = (text && analyzeScript(text, scopeDialect(target.file))) || undefined;
      if (!importedScope) return true;
      scopes.set(target.file, importedScope);
    }
    const imported = exportedFunction(importedScope, target.name);
    if (!imported) return true;
    queue.push({ scope: importedScope, file: target.file, fn: imported, root: false });
    return false;
  };
  const hooks = requestHooks(initialScope);
  if (hooks?.overwritten) return true;
  for (const callback of hooks?.callbacks ?? []) {
    const node = unwrapExpression(callback, TYPE_PARENS_CHAIN);
    if (!node || isGuard(initialScope, node, guard)) continue;
    const fn = localFunction(initialScope, node);
    if (fn) queue.push({ scope: initialScope, file: start, fn, root: true });
    else if (node.type !== "Identifier" || visitCallee(initialScope, start, node)) return true;
  }
  for (let item = queue.pop(); item; item = queue.pop()) {
    const { scope, file, fn, root } = item;
    if (!root && seen.has(fn)) continue;
    if (!root) seen.add(fn);
    if (!fn.body) return true;
    const calls: Array<{ node: NodeOf<"CallExpression">; includeDirectGuard: boolean }> = [];
    for (const param of fn.params) {
      walk(param, (node) => {
        if (isFunctionNode(node)) return false;
        if (node.type === "CallExpression") calls.push({ node, includeDirectGuard: true });
      });
    }
    const collect = (node: Node) => {
      if (node.type === "CallExpression") calls.push({ node, includeDirectGuard: !root });
    };
    if (root) walkOwnBody(fn, collect);
    else walk(fn.body, collect);
    if (
      calls.some(({ node, includeDirectGuard }) => {
        const callee = unwrapExpression(node.callee, TYPE_PARENS_CHAIN);
        return isGuard(scope, callee, guard)
          ? includeDirectGuard
          : visitCallee(scope, file, callee, fn);
      })
    )
      return true;
  }
  return false;
}

/** Whether `callee` is the guard: by name, through a renamed import, or as a method of that name. */
function isGuard(scope: ScriptScope, callee: Node, guard: string): boolean {
  if (callee.type === "MemberExpression") return memberName(callee) === guard;
  if (callee.type !== "Identifier") return false;
  if (callee.name === guard) return true;
  return Boolean(
    resolvedVariable(scope, callee)?.defs.some((definition) => {
      const specifier = scopeNode(definition.node);
      return (
        definition.type === "ImportBinding" &&
        specifier.type === "ImportSpecifier" &&
        moduleExportName(specifier.imported) === guard
      );
    }),
  );
}

/** Whether a member chain such as `auth?.requireAdmin` may stop before it reaches the method. */
function optionalReceiver(node: Node): boolean {
  for (
    let item = unwrapExpression(node, TYPE_PARENS_CHAIN);
    item.type === "MemberExpression";
    item = unwrapExpression(item.object, TYPE_PARENS_CHAIN)
  )
    if (item.optional) return true;
  return false;
}

/**
 * The name of the project function `callee` calls, which may call the guard where Doctor does not
 * look. Framework, language and package functions are not project functions, nor are methods of
 * values the function itself holds.
 */
function projectFunction(scope: ScriptScope, callee: Node, fn?: FunctionNode): string | undefined {
  let root = callee;
  const path: string[] = [];
  while (root.type === "MemberExpression") {
    path.unshift(memberName(root) ?? "[]");
    root = unwrapExpression(root.object, TYPE_PARENS_CHAIN);
  }
  if (root.type !== "Identifier") return undefined;
  const name = `${[root.name, ...path].join(".")}()`;
  const definition = resolvedVariable(scope, root)?.defs[0];
  if (!definition) {
    const known = path.length ? GLOBAL_OBJECTS : FRAMEWORK_CALLS;
    return known.has(root.name) ? undefined : name;
  }
  if (definition.type === "ImportBinding" && definition.parent.type === "ImportDeclaration") {
    const source = String(definition.parent.source.value);
    if ((RUNTIME_SOURCES.test(source) || source === "#imports") && FRAMEWORK_CALLS.has(root.name))
      return undefined;
    const packageSource =
      !/^(?:[./~#]|@\/|@@\/)/.test(source) || PURE_SOURCES.test(source) || FS_SOURCES.test(source);
    return packageSource || HUB_MODULES.has(source) ? undefined : name;
  }
  if (!path.length) return name;
  const node = scopeNode(definition.name);
  const local = fn && fn.start <= node.start && node.end <= fn.end;
  return definition.type === "Parameter" || local ? undefined : name;
}

type SynchronousGuard = (scope: ScriptScope, callee: Node) => boolean;

function functionEvidence(
  scope: ScriptScope,
  fn: FunctionNode,
  guard: string,
  sync: SynchronousGuard,
) {
  const parents = new Map<Node, Node>();
  const calls: Node[] = [];
  const reads: Read[] = [];
  const helpers: Array<{ node: Node; name: string }> = [];
  walkOwnBody(fn, (node, parent) => {
    parents.set(node, parent);
    if (node.type !== "CallExpression") return;
    const callee = unwrapExpression(node.callee, TYPE_PARENS_CHAIN);
    const label = readLabel(scope, callee);
    if (label) reads.push({ node, label });
    else if (isGuard(scope, callee, guard)) calls.push(node);
    else {
      const name = projectFunction(scope, callee, fn);
      if (name) helpers.push({ node, name });
    }
  });
  calls.sort((first, second) => first.start - second.start);
  helpers.sort((first, second) => first.node.start - second.node.start);
  const statements = fn.body?.type === "BlockStatement" ? fn.body.body : fn.body ? [fn.body] : [];
  const statementOf = (node: Node) =>
    statements.find((item) => item.start <= node.start && node.end <= item.end);
  const guaranteedStatement = (node: Node) => {
    const statement = statementOf(node);
    if (
      statement &&
      node.type === "CallExpression" &&
      !node.optional &&
      runsWithStatement(node, statement, parents) &&
      !statements.some((item) => item.end <= statement.start && canReturn(item))
    )
      return statement;
  };
  return { calls, reads, helpers, parents, statementOf, guaranteedStatement, fn, scope, sync };
}

/**
 * Where the function first calls the guard. A call counts as unconditional when it is a statement
 * of the function's own body and no earlier statement can return.
 */
function guardOrder(
  {
    calls,
    reads,
    helpers,
    parents,
    statementOf,
    guaranteedStatement,
    fn,
    scope,
    sync,
  }: ReturnType<typeof functionEvidence>,
  earlierRead?: ReadEvidence,
): GuardOrder {
  // A project function that runs before the first read may already have called the guard.
  const firstRead = earlierRead ? 0 : Math.min(...reads.map(({ node }) => node.start));
  const helper = helpers.find(({ node }) => node.start < firstRead);
  const conditionsOf = (call: Node) => {
    const tests: Node[] = [];
    for (
      let node = call, parent = parents.get(node);
      parent;
      node = parent, parent = parents.get(node)
    )
      if (
        (parent.type === "IfStatement" || parent.type === "ConditionalExpression") &&
        parent.consequent === node
      )
        tests.push(parent.test);
    return tests;
  };
  const unconditional = calls.find((call) => {
    const statement = guaranteedStatement(call);
    return (
      statement &&
      call.type === "CallExpression" &&
      runsToCompletion(
        call,
        statement,
        parents,
        fn,
        sync(scope, unwrapExpression(call.callee, TYPE_PARENS_CHAIN)),
      )
    );
  });
  if (unconditional) {
    if (earlierRead && earlierRead !== "possible")
      return completedGuard(unconditional, earlierRead);
    const statement = statementOf(unconditional);
    const priorReads = reads.filter(
      ({ node }) =>
        node.end <= unconditional.start ||
        (node !== unconditional &&
          node.start >= unconditional.start &&
          node.end <= unconditional.end),
    );
    const proven = priorReads.find(({ node }) => {
      const readStatement = statementOf(node);
      return (
        (readStatement &&
          readStatement !== statement &&
          runsWithStatement(node, readStatement, parents)) ||
        runsWithStatement(node, unconditional, parents)
      );
    });
    if (proven)
      return helper
        ? {
            kind: "partial",
            guard: helper.node,
            conditions: [conditionsOf(helper.node)],
            helper: helper.name,
          }
        : { kind: "late", guard: unconditional, read: proven };
    if (!priorReads.length || earlierRead) return completedGuard(unconditional, earlierRead);
    return { kind: "partial", guard: unconditional, conditions: [[]] };
  }
  const first = calls.at(0);
  if (!first) {
    if (!helper) return { kind: "missing" };
    const possible = helpers.filter(({ node }) => node.start < firstRead);
    return {
      kind: "partial",
      guard: helper.node,
      conditions: possible.map(({ node }) => conditionsOf(node)),
      helper: helper.name,
    };
  }
  // The tests that must hold for each call to run, from the branches it sits in.
  return { kind: "partial", guard: first, conditions: calls.map(conditionsOf) };
}

function completedGuard(guard: Node, earlierRead?: ReadEvidence): GuardOrder {
  if (!earlierRead) return { kind: "first" };
  if (earlierRead === "possible") return { kind: "partial", guard, conditions: [[]] };
  return { kind: "late", guard, read: earlierRead };
}

// Only these wrappers run the call whenever their statement runs.
const STRAIGHT_LINE = new Set([
  "ExpressionStatement",
  "AwaitExpression",
  "VariableDeclaration",
  "VariableDeclarator",
  "ReturnStatement",
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
]);

function runsToCompletion(
  call: Node,
  statement: Node,
  parents: Map<Node, Node>,
  fn: FunctionNode,
  sync: boolean,
) {
  if (call === fn.body) return true;
  // A synchronous guard has finished or thrown when its call statement ends.
  if (sync && parents.get(call) === statement && statement.type === "ExpressionStatement")
    return true;
  for (let node = call; node !== statement;) {
    const parent = parents.get(node);
    if (!parent || !STRAIGHT_LINE.has(parent.type)) return false;
    if (
      parent.type === "AwaitExpression" ||
      parent.type === "ReturnStatement" ||
      parent === fn.body
    )
      return true;
    node = parent;
  }
  return false;
}

function runsWithStatement(call: Node, statement: Node, parents: Map<Node, Node>): boolean {
  for (let node = call; node !== statement;) {
    const parent = parents.get(node);
    if (!parent || !STRAIGHT_LINE.has(parent.type)) return false;
    node = parent;
  }
  return true;
}

function canReturn(statement: Node): boolean {
  let found = false;
  walk(statement, (node) => {
    if (found || isFunctionNode(node)) return false;
    if (node.type === "ReturnStatement") found = true;
  });
  return found;
}

function readLabel(scope: ScriptScope, callee: Node): string | undefined {
  if (callee.type === "Identifier") {
    if (BODY_READERS.has(callee.name) || DATA_FACTORIES.has(callee.name)) return `${callee.name}()`;
    return importedFromHub(scope, callee) ? `${callee.name}()` : undefined;
  }
  if (callee.type !== "MemberExpression") return undefined;
  const method = memberName(callee);
  const owner = unwrapExpression(callee.object, TYPE_PARENS_CHAIN);
  const ownerName = memberName(owner);
  if (
    method &&
    REQUEST_BODY_METHODS.has(method) &&
    (ownerName === "req" || ownerName === "request")
  )
    return `${ownerName}.${method}()`;
  let root: Node = owner;
  while (root.type === "MemberExpression" || root.type === "CallExpression")
    root = unwrapExpression(
      root.type === "MemberExpression" ? root.object : root.callee,
      TYPE_PARENS_CHAIN,
    );
  return root.type === "Identifier" && importedFromHub(scope, root)
    ? `${root.name}.${method}()`
    : undefined;
}

function importedFromHub(scope: ScriptScope, identifier: Node): boolean {
  return Boolean(
    resolvedVariable(scope, identifier)?.defs.some(
      (definition) =>
        definition.type === "ImportBinding" &&
        definition.parent.type === "ImportDeclaration" &&
        HUB_MODULES.has(String(definition.parent.source.value)),
    ),
  );
}

/**
 * Whether `condition` only holds when the request path starts with a prefix that `route` can never
 * have. Any test Doctor cannot read as a request path check may hold for the route.
 */
function excludesRoute(
  scope: ScriptScope,
  handler: FunctionNode,
  condition: Node,
  route: string,
): boolean {
  const test = unwrapExpression(condition, TYPE_PARENS_CHAIN);
  if (test.type === "LogicalExpression" && test.operator === "&&")
    return (
      excludesRoute(scope, handler, test.left, route) ||
      excludesRoute(scope, handler, test.right, route)
    );
  if (test.type === "LogicalExpression" && test.operator === "||")
    return (
      excludesRoute(scope, handler, test.left, route) &&
      excludesRoute(scope, handler, test.right, route)
    );
  if (test.type !== "CallExpression") return false;
  const callee = unwrapExpression(test.callee, TYPE_PARENS_CHAIN);
  const prefix = test.arguments.at(0);
  if (
    callee.type !== "MemberExpression" ||
    memberName(callee) !== "startsWith" ||
    test.arguments.length !== 1 ||
    prefix?.type !== "Literal" ||
    typeof prefix.value !== "string" ||
    !isRequestPath(scope, handler, callee.object)
  )
    return false;
  const [pathPrefix = ""] = prefix.value.split("?", 1);
  const fixed = routePrefix(route);
  return !route.startsWith(pathPrefix) && !(fixed !== route && pathPrefix.startsWith(fixed));
}

/** A request path read directly or through H3; an auto-import can select a project utility. */
function isRequestPath(scope: ScriptScope, handler: FunctionNode, value: Node): boolean {
  const node = unwrapExpression(value, TYPE_PARENS_CHAIN);
  if (node.type === "Identifier") {
    const initializer = constInitializer(scope, node);
    return Boolean(initializer && isRequestPath(scope, handler, initializer));
  }
  if (node.type !== "MemberExpression") return false;
  const isEvent = (item: Node | null | undefined) => {
    const event = unwrapExpression(item, TYPE_PARENS_CHAIN);
    return (
      event?.type === "Identifier" &&
      Boolean(
        resolvedVariable(scope, event)?.defs.some(
          (definition) =>
            definition.type === "Parameter" && scopeNode(definition.name) === handler.params[0],
        ),
      )
    );
  };
  const object = unwrapExpression(node.object, TYPE_PARENS_CHAIN);
  switch (memberName(node)) {
    case "path":
      return isEvent(object);
    case "url": {
      if (object.type !== "MemberExpression" || memberName(object) !== "req") return false;
      const owner = unwrapExpression(object.object, TYPE_PARENS_CHAIN);
      return (
        owner.type === "MemberExpression" && memberName(owner) === "node" && isEvent(owner.object)
      );
    }
    case "pathname": {
      if (object.type !== "CallExpression") return false;
      const callee = unwrapExpression(object.callee, TYPE_PARENS_CHAIN);
      return (
        !!resolvedVariable(scope, callee) &&
        resolvesToImport(scope, callee, "getRequestURL", REQUEST_URL_MODULES) &&
        isEvent(object.arguments.at(0))
      );
    }
    default:
      return false;
  }
}

function requestHooks(scope: ScriptScope) {
  const options = nitroHandlerOptions(scope);
  if (!options) return undefined;
  let hook: Node | undefined;
  let overwritten = false;
  for (const property of options.properties) {
    if (property.type !== "Property" || property.computed) overwritten = true;
    else if (propertyKey(property.key, false) === "onRequest") {
      hook = property.value;
      overwritten = false;
    }
  }
  if (!hook) return undefined;
  const value = unwrapExpression(constInitializer(scope, hook) ?? hook, TYPE_PARENS_CHAIN);
  if (
    !overwritten &&
    ((value.type === "Identifier" &&
      value.name === "undefined" &&
      !resolvedVariable(scope, value)?.defs.length) ||
      (value.type === "UnaryExpression" &&
        value.operator === "void" &&
        value.argument.type === "Literal"))
  )
    return undefined;
  return { callbacks: value.type === "ArrayExpression" ? value.elements : [value], overwritten };
}

/** H3 awaits each onRequest callback before it runs the handler. */
function factoryHookOrder(
  scope: ScriptScope,
  guard: string,
  sync: SynchronousGuard,
): { order?: GuardOrder; read?: ReadEvidence } | undefined {
  const hooks = requestHooks(scope);
  if (!hooks) return undefined;
  const { callbacks, overwritten } = hooks;
  let partial: GuardOrder | undefined;
  let read: ReadEvidence | undefined;
  for (const callback of callbacks) {
    const node = unwrapExpression(callback, TYPE_PARENS_CHAIN);
    if (!node) continue;
    if (overwritten || node.type === "SpreadElement") {
      const mentions: Node[] = [];
      walk(node, (item) => {
        if (item.type === "Identifier" && item.name === guard) mentions.push(item);
      });
      if (mentions.length) partial ??= { kind: "partial", guard: node, conditions: [[]] };
      read ??= "possible";
      continue;
    }
    const fn = nitroHandlerFunction(scope, node);
    let callbackRead: ReadEvidence | undefined;
    let order: GuardOrder;
    if (isGuard(scope, node, guard))
      order = optionalReceiver(node)
        ? { kind: "partial", guard: node, conditions: [[]] }
        : completedGuard(node, read);
    else if (fn) {
      const evidence = functionEvidence(scope, fn, guard, sync);
      order = guardOrder(evidence, read);
      if (evidence.reads.length)
        callbackRead =
          evidence.reads.find(({ node }) => evidence.guaranteedStatement(node)) ?? "possible";
    } else {
      const label = readLabel(scope, node);
      callbackRead = label ? { node, label } : "possible";
      const helper = label || read ? undefined : projectFunction(scope, node);
      order = helper
        ? { kind: "partial", guard: node, conditions: [[]], helper }
        : { kind: "missing" };
    }
    if (order.kind === "first") return { order };
    if (order.kind === "late") return { order: partial ?? order };
    if (order.kind === "partial") partial ??= order;
    if (!read || read === "possible") read = callbackRead ?? read;
  }
  return { order: partial, read };
}

/**
 * Only a callee bound to the authoritative server auto-import can use its completion evidence.
 */
function synchronousGuard(
  ctx: RuleContext,
  evidence: GuardEvidence,
  guard: string,
): SynchronousGuard {
  let sync: boolean | undefined;
  return (scope, callee) => {
    if (!resolvesToImport(scope, callee, guard, SERVER_IMPORTS)) return false;
    if (sync !== undefined) return sync;
    sync = false;
    if (!ctx.project.nuxt?.nitroAutoImports?.authoritative) return false;
    const target = evidence.autoImports().get(guard);
    if (!target) return false;
    const text = ctx.fs.readText(target.file);
    const imported = text ? analyzeScript(text, scopeDialect(target.file)) : null;
    const fn = imported && exportedFunction(imported, target.name);
    return (sync = Boolean(
      fn &&
      !fn.async &&
      !fn.generator &&
      fn.body?.type === "BlockStatement" &&
      !returnsValue(fn.body),
    ));
  };
}

function returnsValue(body: Node): boolean {
  let found = false;
  walk(body, (node) => {
    if (found || isFunctionNode(node)) return false;
    if (node.type === "ReturnStatement" && node.argument) found = true;
  });
  return found;
}

function recordGap(ctx: RuleContext, message: string, files: string[]) {
  ctx.project.evidenceGaps = [
    ...(ctx.project.evidenceGaps ?? []),
    { source: "vite-doctor/nitro-declared-guards", message, files },
  ];
}

function reportUnmatched(ctx: RuleContext, guard: DeclaredGuard) {
  const routes = guardRoutes(guard);
  const why = `The guard declaration for ${guard.guard}() lists ${routes.join(", ")}${guard.methods ? ` (${guard.methods.join(", ")})` : ""}, which matches no Nitro route in this project, so it protects nothing. A typo or a moved route leaves the routes it meant unchecked.`;
  const fix = `Fix the route glob to match the routes ${guard.guard}() protects, such as "/api/admin/**", or remove the declaration.`;
  const located = configLocation(ctx, routes[0] ?? "");
  ctx.report(diagnostics.NITRO0040({ why, fix }), {
    ruleId: RULE_ID,
    severity: ctx.severity,
    category: "security",
    confidence: "proven",
    ...(located ?? { projectLevel: true }),
  });
}

const CONFIG_FILES = [
  "doctor.config.json",
  ...["ts", "mts", "js", "mjs"].flatMap((extension) => [
    `doctor.config.${extension}`,
    `vite.config.${extension}`,
    `nuxt.config.${extension}`,
  ]),
];

function configLocation(ctx: RuleContext, glob: string) {
  for (const name of CONFIG_FILES) {
    const file = resolve(ctx.project.root, name);
    const text = ctx.fs.readText(file);
    const index = text?.search(
      new RegExp(`["'\`]${glob.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`),
    );
    if (text && index !== undefined && index >= 0)
      return {
        file,
        range: ctx.helpers.rangeFromOffsets(file, text, index, index + glob.length + 2),
      };
  }
  return undefined;
}

function toDisplay(ctx: RuleContext, file: string) {
  return relative(ctx.project.root, file);
}
