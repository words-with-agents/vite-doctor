import { join, relative, resolve } from "pathe";
import type { DeclaredGuard, RuleContext } from "../../../core/index.js";
import {
  isFunctionNode,
  memberName,
  scopeProgram,
  unwrapExpression,
  walk,
  TYPE_PARENS_CHAIN,
  type FunctionNode,
  type Node,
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
import { DB_FACTORIES, STORAGE_FACTORIES } from "./handler-writes/apis.js";
import { nitroHandlerFunctions, resolvedVariable } from "./nitro-handlers.js";
import { readStaticConfigOptions } from "./nitro-static-config.js";
import { routeMethodSuffix } from "./request-helpers.js";
import {
  hasCustomScanIgnore,
  hasUnresolvedNitroConfig,
  isNitroScannedScript,
  nitroFileRoutePath,
  nitroRouteFile,
  nitroServerDirs,
} from "./server-layout.js";
import { createRule } from "./shared.js";

const RULE_ID = "nitro/security/require-declared-guard";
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

/** Where a function first calls the guard, relative to its first body or storage read. */
type GuardOrder =
  | { kind: "first" }
  | { kind: "late"; guard: Node; read: Read }
  | { kind: "conditional"; guard: Node; conditions: Node[][] }
  | { kind: "missing" };

interface Read {
  node: Node;
  label: string;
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
        const routes = serverDirs.flatMap((dir) => scannedRoutes(ctx, dir));
        const middleware = serverDirs.flatMap((dir) => scannedMiddleware(ctx, dir));
        for (const route of routes) {
          for (const guard of declaredGuardsFor(ctx.project, route.route, route.method))
            checkRoute(ctx, route, guard, middleware);
        }
        const unmatched = guards.filter(
          (guard) =>
            !routes.some((route) => guardCoversRoute(guard, route.route, route.method)) &&
            !registeredRoutes(ctx).some((route) =>
              guardCoversRoute(guard, route.route, route.method),
            ),
        );
        if (!unmatched.length) return;
        if (!routeListComplete(ctx, serverDirs)) {
          ctx.project.evidenceGaps = [
            ...(ctx.project.evidenceGaps ?? []),
            {
              source: "vite-doctor/nitro-declared-guards",
              message: `Doctor cannot list every Nitro route here, so it does not report guard declarations that match no route: ${unmatched.flatMap(guardRoutes).join(", ")}.`,
              files: [],
            },
          ];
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

function scannedMiddleware(ctx: RuleContext, serverDir: string): string[] {
  const directory = join(serverDir, "middleware");
  return (ctx.fs.readDirRecursive(directory) ?? [])
    .filter((entry) => isNitroScannedScript(ctx, `middleware/${entry}`))
    .map((entry) => resolve(directory, entry))
    .filter((file) => ctx.fs.stat(file)?.isFile())
    .sort();
}

/** Routes a current Nuxt manifest lists, such as module handlers that are not files in server/. */
function registeredRoutes(ctx: RuleContext): ServerRoute[] {
  const manifest = ctx.project.nuxt?.manifest;
  if (!manifest?.isCurrent) return [];
  return (manifest.resolvedServerHandlers ?? []).flatMap((handler) =>
    !handler.middleware && handler.route
      ? [{ file: handler.file, route: handler.route, method: handler.method?.toUpperCase() }]
      : [],
  );
}

function routeListComplete(ctx: RuleContext, serverDirs: string[]): boolean {
  if (!serverDirs.length || hasCustomScanIgnore(ctx)) return false;
  const nuxt = ctx.project.framework === "nuxt";
  const options = readStaticConfigOptions(ctx, nuxt ? "nuxt" : "nitro");
  if (
    hasUnresolvedNitroConfig(ctx, options) ||
    options.some(({ path }) => ROUTE_REGISTRATIONS.has(path.at(-1) ?? ""))
  )
    return false;
  // Nuxt modules can add server handlers that only a current manifest lists.
  return (
    !nuxt || Boolean(ctx.project.nuxt?.manifest?.isCurrent) || !ctx.project.nuxt?.modules?.length
  );
}

function checkRoute(
  ctx: RuleContext,
  route: ServerRoute,
  guard: DeclaredGuard,
  middleware: string[],
) {
  const conditionalMiddleware: string[] = [];
  for (const file of middleware) {
    const coverage = middlewareCoverage(ctx, file, guard.guard, route.route);
    if (coverage === "covers") return;
    if (coverage === "conditional") conditionalMiddleware.push(file);
  }
  const text = ctx.fs.readText(route.file) ?? "";
  const scope = analyzeScript(text, scopeDialect(route.file));
  if (scope && factoryHooksCall(scope, guard.guard)) return;
  const handler = scope ? nitroHandlerFunctions(scope).at(0) : undefined;
  const display = toDisplay(ctx, route.file);
  const declared = `${guard.guard}() for ${route.method ? `${route.method} ` : ""}${route.route}`;
  if (!scope || !handler) {
    ctx.project.evidenceGaps = [
      ...(ctx.project.evidenceGaps ?? []),
      {
        source: "vite-doctor/nitro-declared-guards",
        message: `Doctor cannot follow the default export of ${display}, so it cannot prove that ${declared} runs.`,
        files: [route.file],
      },
    ];
    return;
  }
  const order = guardOrder(scope, handler, guard.guard);
  if (order.kind === "first") return;
  const at = (node: Node) => ctx.helpers.rangeFromOffsets(route.file, text, node.start, node.end);
  const metadata = {
    ruleId: RULE_ID,
    severity: ctx.severity,
    category: "security",
    file: route.file,
  };
  if (order.kind === "late") {
    const range = at(order.guard);
    ctx.report(
      diagnostics.NITRO0039({
        why: `The project declares that ${declared} must run before the route reads the request or storage. This handler calls ${order.read.label} first, so an unauthorized request is read before ${guard.guard}() rejects it.`,
        fix: `Move \`await ${guard.guard}(event)\` to the first statement of the handler, before ${order.read.label}, or call it from server middleware that runs for ${route.route}.`,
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
  if (order.kind === "conditional" || conditionalMiddleware.length) {
    const range = order.kind === "conditional" ? at(order.guard) : at(handler);
    const where =
      order.kind === "conditional"
        ? `This handler calls ${guard.guard}() only on some paths through it`
        : `Only server middleware that checks the request path calls ${guard.guard}() (${conditionalMiddleware.map((file) => toDisplay(ctx, file)).join(", ")})`;
    ctx.report(
      diagnostics.NITRO0039({
        why: `The project declares that ${declared} must run before the route reads the request or storage. ${where}, and Doctor cannot prove that the condition holds for every request to ${route.route}. This is partial evidence: the guard may still run.`,
        fix: `Call \`await ${guard.guard}(event)\` unconditionally as the handler's first statement, or in server middleware without a path condition. If the condition covers ${route.route}, keep it and suppress this Diagnostic with the reason.`,
      }),
      {
        ...metadata,
        range,
        confidence: "heuristic-medium",
        related: conditionalMiddleware.map((file) => ({
          file,
          message: `${guard.guard}() runs behind a condition`,
        })),
        evidence: [
          {
            kind: "ast",
            file: route.file,
            range,
            summary: `${guard.guard}() runs only on some paths`,
          },
        ],
      },
    );
    return;
  }
  const range = at(handler);
  ctx.report(
    diagnostics.NITRO0038({
      why: `The project declares that ${declared} must run before the route reads the request or storage. Neither this handler nor any server middleware calls ${guard.guard}(), so every request reaches the handler unchecked.`,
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
 * Whether the middleware runs the guard for `route`: on every request, only behind a condition
 * that may hold for the route, or not at all.
 */
function middlewareCoverage(
  ctx: RuleContext,
  file: string,
  guard: string,
  route: string,
): "covers" | "conditional" | "none" {
  const text = ctx.fs.readText(file) ?? "";
  if (!text.includes(guard)) return "none";
  const scope = analyzeScript(text, scopeDialect(file));
  const handler = scope ? nitroHandlerFunctions(scope).at(0) : undefined;
  // The file names the guard in a shape Doctor cannot follow, so it may run.
  if (!scope || !handler) return "conditional";
  const order = guardOrder(scope, handler, guard);
  if (order.kind === "first" || order.kind === "late") return "covers";
  if (order.kind === "missing") return "none";
  return order.conditions.every((tests) => tests.some((test) => excludesRoute(test, route)))
    ? "none"
    : "conditional";
}

/**
 * Where `fn` first calls `guard`. A call counts as unconditional when it is a statement of the
 * function's own body and no earlier statement can return.
 */
function guardOrder(scope: ScriptScope, fn: FunctionNode, guard: string): GuardOrder {
  const parents = new Map<Node, Node>();
  const calls: Node[] = [];
  let read: Read | undefined;
  if (!fn.body) return { kind: "missing" };
  walk(fn.body, (node, parent) => {
    if (parent) parents.set(node, parent);
    if (node.type !== "CallExpression") return;
    const callee = unwrapExpression(node.callee, TYPE_PARENS_CHAIN);
    if (callee.type === "Identifier" && callee.name === guard) calls.push(node);
    const label = readLabel(scope, callee);
    if (label && (!read || node.start < read.node.start)) read = { node, label };
  });
  calls.sort((first, second) => first.start - second.start);
  const statements = fn.body.type === "BlockStatement" ? fn.body.body : [fn.body];
  const unconditional = calls.find((call) => {
    const statement = statements.find((item) => item.start <= call.start && call.end <= item.end);
    return (
      statement !== undefined &&
      runsWithStatement(call, statement, parents) &&
      !statements.some((item) => item.end <= statement.start && canReturn(item))
    );
  });
  if (unconditional)
    return read && read.node.start < unconditional.start
      ? { kind: "late", guard: unconditional, read }
      : { kind: "first" };
  const first = calls.at(0);
  if (!first) return { kind: "missing" };
  // The tests that must hold for each call to run, from the branches it sits in.
  const conditions = calls.map((call) => {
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
  });
  return { kind: "conditional", guard: first, conditions };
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

/** Whether `condition` tests a path prefix or path that `route` can never have. */
function excludesRoute(condition: Node, route: string): boolean {
  const paths: string[] = [];
  const negations: Node[] = [];
  walk(condition, (node) => {
    if (node.type === "UnaryExpression" && node.operator === "!") negations.push(node);
    if (
      node.type === "CallExpression" &&
      memberName(unwrapExpression(node.callee, TYPE_PARENS_CHAIN)) === "startsWith"
    ) {
      const prefix = node.arguments.at(0);
      if (prefix?.type === "Literal" && typeof prefix.value === "string") paths.push(prefix.value);
    }
  });
  if (!paths.length || negations.length) return false;
  const fixed = route.split(/[:*]/)[0];
  return paths.every(
    (prefix) => !route.startsWith(prefix) && !(fixed !== route && prefix.startsWith(fixed)),
  );
}

/** h3's object syntax: `defineEventHandler({ onRequest: [requireAdmin], handler })`. */
function factoryHooksCall(scope: ScriptScope, guard: string): boolean {
  let found = false;
  walk(scopeProgram(scope), (node) => {
    if (found) return false;
    if (node.type !== "Property" || node.computed) return;
    const key = node.key.type === "Identifier" ? node.key.name : undefined;
    if (key !== "onRequest") return;
    walk(node.value, (inner) => {
      if (inner.type === "Identifier" && inner.name === guard) found = true;
    });
    return false;
  });
  return found;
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
