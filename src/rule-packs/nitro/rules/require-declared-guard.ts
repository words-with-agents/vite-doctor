import { join, relative, resolve } from "pathe";
import type { DeclaredGuard, RuleContext } from "../../../core/index.js";
import {
  isFunctionNode,
  memberName,
  propertyKey,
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
import {
  constInitializer,
  nitroHandlerFunction,
  nitroHandlerFunctions,
  nitroHandlerOptions,
  resolvedVariable,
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
}

/** Where a function first calls the guard, relative to its first body or storage read. */
type GuardOrder =
  | { kind: "first" }
  | { kind: "late"; guard: Node; read: Read }
  | { kind: "partial"; guard: Node; conditions: Node[][] }
  | { kind: "missing" };

interface Read {
  node: Node;
  label: string;
}

type ReadEvidence = Read | "possible";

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
              handler.middleware &&
              !handler.method &&
              (!handler.route ||
                handler.route === "/" ||
                (handler.route === "/**" && manifest?.nitroMajorVersion === 3))
                ? [{ file: handler.file, registered: true }]
                : [],
            )
          : serverDirs.flatMap((dir) => scannedMiddleware(ctx, dir, !scanUncertain));
        if (scanUncertain)
          recordGap(
            ctx,
            "Doctor cannot verify which Nitro server middleware is registered under the custom scan settings.",
            [],
          );
        const seen = new Set<string>();
        for (const route of routes) {
          const key = JSON.stringify([route.file, route.route, route.method]);
          if (seen.has(key)) continue;
          seen.add(key);
          for (const guard of declaredGuardsFor(ctx.project, route.route, route.method))
            checkRoute(ctx, route, guard, middleware);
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

function checkRoute(
  ctx: RuleContext,
  route: ServerRoute,
  guard: DeclaredGuard,
  middleware: ServerMiddleware[],
) {
  const conditionalMiddleware: string[] = [];
  for (const { file, registered } of middleware) {
    const coverage = middlewareCoverage(ctx, file, guard.guard, route.route);
    if (registered && coverage === "covers") return;
    if (coverage !== "none") conditionalMiddleware.push(file);
  }
  const text = ctx.fs.readText(route.file) ?? "";
  const scope = analyzeScript(text, scopeDialect(route.file));
  const hooks = scope ? factoryHookOrder(scope, guard.guard) : undefined;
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
      : guardOrder(functionEvidence(scope, handler, guard.guard), hooks?.read);
  if (order.kind === "first" && !hook) return;
  const at = (node: Node) => ctx.helpers.rangeFromOffsets(route.file, text, node.start, node.end);
  const metadata = {
    ruleId: RULE_ID,
    severity: ctx.severity,
    category: "security",
    file: route.file,
  };
  if (order.kind === "late" && !conditionalMiddleware.length && hook?.kind !== "partial") {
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
  if (partial || conditionalMiddleware.length) {
    const range = at(partial?.guard ?? handler);
    const where = partial
      ? `Doctor found a possible ${guard.guard}() call in the handler or its request hooks`
      : `Doctor found a possible ${guard.guard}() call in server middleware (${conditionalMiddleware.map((file) => toDisplay(ctx, file)).join(", ")})`;
    ctx.report(
      diagnostics.NITRO0039({
        why: `The project declares that ${declared} must run before the route reads the request or storage. ${where}, but cannot prove that it completes before reads on every request to ${route.route}. This is partial evidence: the guard may still run.`,
        fix: `Call \`await ${guard.guard}(event)\` unconditionally before any reads in request hooks or the handler, or in server middleware without a path condition. If the condition covers ${route.route}, keep it and suppress this Diagnostic with the reason.`,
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
            summary: `Could not establish that ${guard.guard}() completes before reads`,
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
  const hooks = factoryHookOrder(scope, guard);
  const order = hooks?.order ?? guardOrder(functionEvidence(scope, handler, guard), hooks?.read);
  if (order.kind === "first") return "covers";
  if (order.kind === "late") return "conditional";
  if (order.kind === "missing") return "none";
  return order.conditions.every((tests) => tests.some((test) => excludesRoute(test, route)))
    ? "none"
    : "conditional";
}

function functionEvidence(scope: ScriptScope, fn: FunctionNode, guard: string) {
  const parents = new Map<Node, Node>();
  const calls: Node[] = [];
  const reads: Read[] = [];
  walkOwnBody(fn, (node, parent) => {
    parents.set(node, parent);
    if (node.type !== "CallExpression") return;
    const callee = unwrapExpression(node.callee, TYPE_PARENS_CHAIN);
    if (callee.type === "Identifier" && callee.name === guard) calls.push(node);
    const label = readLabel(scope, callee);
    if (label) reads.push({ node, label });
  });
  calls.sort((first, second) => first.start - second.start);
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
  return { calls, reads, parents, statementOf, guaranteedStatement, fn };
}

/**
 * Where the function first calls the guard. A call counts as unconditional when it is a statement
 * of the function's own body and no earlier statement can return.
 */
function guardOrder(
  {
    calls,
    reads,
    parents,
    statementOf,
    guaranteedStatement,
    fn,
  }: ReturnType<typeof functionEvidence>,
  earlierRead?: ReadEvidence,
): GuardOrder {
  const unconditional = calls.find((call) => {
    const statement = guaranteedStatement(call);
    return statement && runsToCompletion(call, statement, parents, fn);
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
    if (proven) return { kind: "late", guard: unconditional, read: proven };
    if (!priorReads.length || earlierRead) return completedGuard(unconditional, earlierRead);
    return { kind: "partial", guard: unconditional, conditions: [[]] };
  }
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
  return { kind: "partial", guard: first, conditions };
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

function runsToCompletion(call: Node, statement: Node, parents: Map<Node, Node>, fn: FunctionNode) {
  if (call === fn.body) return true;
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

/** H3 awaits each onRequest callback before it runs the handler. */
function factoryHookOrder(
  scope: ScriptScope,
  guard: string,
): { order?: GuardOrder; read?: ReadEvidence } | undefined {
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
  const callbacks = value.type === "ArrayExpression" ? value.elements : [value];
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
    if (node.type === "Identifier" && node.name === guard) order = completedGuard(node, read);
    else if (fn) {
      const evidence = functionEvidence(scope, fn, guard);
      order = guardOrder(evidence, read);
      if (evidence.reads.length)
        callbackRead =
          evidence.reads.find(({ node }) => evidence.guaranteedStatement(node)) ?? "possible";
    } else {
      const label = readLabel(scope, node);
      callbackRead = label ? { node, label } : "possible";
      order = { kind: "missing" };
    }
    if (order.kind === "first") return { order };
    if (order.kind === "late") return { order: partial ?? order };
    if (order.kind === "partial") partial ??= order;
    if (!read || read === "possible") read = callbackRead ?? read;
  }
  return { order: partial, read };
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
