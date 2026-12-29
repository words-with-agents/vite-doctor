import type { RuleContext } from "../../../../core/index.js";
import { scriptMayName } from "../../../../core/internal/script-scope.js";
import {
  CHAIN,
  isNode,
  scopeNode,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";
import {
  componentScript,
  isThis,
  type ComponentScript,
  type FunctionValue,
} from "./component-objects.js";
import { trackCompositionCalls } from "./composition-tracking.js";
import { lineColumnAt } from "../../../../core/internal/line-index.js";
import { createRule, namePattern, report } from "./shared.js";
import { findVariable, indexedScript, staticName, type IndexedScript } from "./vue-api.js";

const RULE_ID = "vue/reactivity/no-computed-side-effects";
const COMPUTED_NAMES = namePattern(["computed"]);
const WHY =
  "Computed getters are lazy and cached: Vue reruns them only when a dependency changed and the value is read, so writes, timers, or `.sort()`/`.reverse()` on a reactive array inside one run at unpredictable times, and `.sort()`/`.reverse()` reorder the source array in place. An `async` getter, or one that builds a Promise, makes the computed value a Promise instead of the data.";
const FIX =
  "Keep the getter pure and synchronous: sort a copy (`[...items.value].sort()` or `items.value.toSorted()`), move writes and timers into a `watch` or an event handler, and load async data into a ref from a watcher or composable that the computed then reads.";

interface Span {
  start: number;
  end: number;
}

const MUTATING_METHOD = /^(?:push|pop|shift|unshift|reverse|splice|sort|copyWithin|fill)$/;
const PROMISE_FUNCTIONS = new Set(["then", "catch", "finally"]);
const PROMISE_METHODS = new Set([
  "all",
  "allSettled",
  "any",
  "race",
  "reject",
  "resolve",
  "try",
  "withResolvers",
]);
const TIMED_FUNCTIONS = new Set([
  "setTimeout",
  "setInterval",
  "setImmediate",
  "requestAnimationFrame",
]);

export const noComputedSideEffects = createRule({
  meta: {
    id: RULE_ID,
    title: "Keep computed getters pure and synchronous",
    category: "reactivity",
    severity: "error",
    confidence: "heuristic-high",
    docsUrl: "https://vuejs.org/guide/essentials/computed.html#getters-should-be-side-effect-free",
    requires: { script: true, vue: true },
  },
  create(ctx) {
    if (!ctx.file.isVueSfc || !scriptMayName(ctx, COMPUTED_NAMES)) return;
    return {
      SFC() {
        const script = indexedScript(ctx);
        if (!script) return;
        const component = componentScript(ctx, script);
        const getters = computedGetters(script);
        const found = [
          ...sideEffects(script, component, getters),
          ...asyncActions(ctx, script, component, getters, ignoredObjectNames(ctx.options)),
        ].sort((a, b) => a.start - b.start);
        for (const node of found)
          report(ctx, undefined, RULE_ID, WHY, FIX, {
            range: ctx.range(node.start, node.end),
            fix: null,
            tags: ["eslint-plugin-vue"],
          });
      },
    };
  },
});

function ignoredObjectNames(options: unknown): Set<string> {
  const names =
    typeof options === "object" && options !== null && "ignoredObjectNames" in options
      ? options.ignoredObjectNames
      : undefined;
  return new Set(Array.isArray(names) ? names.filter((name) => typeof name === "string") : []);
}

/** The getter functions of the `computed()` calls imported from Vue. */
function computedGetters(script: IndexedScript): FunctionValue[] {
  const getters: FunctionValue[] = [];
  for (const { call } of trackCompositionCalls(script, new Set(["computed"]))) {
    const arg = call.arguments.at(0);
    if (arg?.type === "FunctionExpression" || arg?.type === "ArrowFunctionExpression") {
      getters.push(arg);
    } else if (arg?.type === "ObjectExpression") {
      for (const property of arg.properties) {
        if (property.type !== "Property" || staticName(property) !== "get") continue;
        const { value } = property;
        if (value.type !== "FunctionExpression" && value.type !== "ArrowFunctionExpression")
          continue;
        getters.push(value);
        break;
      }
    }
  }
  return getters;
}

function contains(outer: Span, node: Node): boolean {
  return outer.start <= node.start && node.end <= outer.end;
}

/** Writes to state from outside a getter, and `.sort()` or `.push()` on that state. */
function sideEffects(
  script: IndexedScript,
  component: ComponentScript,
  getters: readonly FunctionValue[],
): Node[] {
  const setupRanges: Span[] = component.setup
    ? [{ start: component.setup[0], end: component.setup[1] }]
    : component.setups.flatMap(({ body }) => (body ? [body] : []));
  const found: Node[] = [];
  for (const member of script.nodes("MemberExpression")) {
    const node = member.object;
    if ((node.type !== "Identifier" && node.type !== "ThisExpression") || !component.inRegion(node))
      continue;
    const owner = component.ownerOf(node);
    if (!owner?.body) continue;

    const object = component.setup ? undefined : component.objectOf(node);
    if (
      object &&
      component.getterBodies(object).some((body) => body === owner.body && contains(body, node))
    ) {
      const call = script.parent(member)?.type === "CallExpression";
      const name = member.property.type === "Identifier" ? member.property.name : undefined;
      const self = isThis(script, node);
      const invalid =
        call &&
        ((self && name === "$set") ||
          (node.type === "Identifier" && node.name === "Vue" && name === "set"))
          ? member.property
          : self
            ? findMutating(script, member)
            : undefined;
      if (invalid) found.push(invalid);
      continue;
    }

    if (node.type !== "Identifier" || !getters.some((getter) => getter === owner)) continue;
    const defs = findVariable(script, node)?.defs ?? [];
    if (defs.length !== 1) continue;
    const definition = defs[0];
    if (["ImplicitGlobalVariable", "TDZ", "ImportBinding"].includes(definition.type)) continue;
    const declared = scopeNode(definition.node);
    if (!setupRanges.some((range) => contains(range, declared)) || contains(owner, declared))
      continue;
    const invalid = findMutating(script, node);
    if (invalid) found.push(invalid);
  }
  return found;
}

/** The assignment, update, delete or mutating call that changes `start` or what it holds. */
function findMutating(script: IndexedScript, start: Node): Node | undefined {
  const path: NodeOf<"MemberExpression">[] = [];
  let node = start;
  for (let target = script.parent(node); target; target = script.parent(node)) {
    switch (target.type) {
      case "AssignmentExpression":
        return target.left === node ? target : undefined;
      case "UpdateExpression":
        return target;
      case "UnaryExpression":
        return target.operator === "delete" ? target : undefined;
      case "CallExpression": {
        const member = path.at(-1);
        if (member && target.callee === node && MUTATING_METHOD.test(staticName(member) ?? ""))
          return target;
        return isObjectAssign(target, node) ? target : undefined;
      }
      case "MemberExpression":
        if (target.object !== node) return undefined;
        path.push(target);
        node = target;
        break;
      case "ChainExpression":
        node = target;
        break;
      default:
        return undefined;
    }
  }
  return undefined;
}

function isObjectAssign(call: NodeOf<"CallExpression">, target: Node): boolean {
  const { callee } = call;
  return (
    call.arguments[0] === target &&
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.object.name === "Object" &&
    callee.property.type === "Identifier" &&
    callee.property.name === "assign"
  );
}

/** Async functions, Promises, timers and `nextTick` calls that sit directly in a getter. */
function asyncActions(
  ctx: RuleContext,
  script: IndexedScript,
  component: ComponentScript,
  getters: readonly FunctionValue[],
  ignored: ReadonlySet<string>,
): Node[] {
  const found: Node[] = [];
  const line = (offset: number) => lineColumnAt(ctx.file.text, offset).line;
  // Upstream compares line spans, not offsets, so a function whose parameters wrap onto a
  // line before its body starts is not reported as a getter.
  const verify = (node: Node, targetBody: Node | null | undefined) => {
    if (!targetBody) return;
    const object = component.setup ? undefined : component.objectOf(node);
    const bodies = [
      ...(object ? component.getterBodies(object) : []),
      ...getters.flatMap((getter) => (getter.body ? [getter.body] : [])),
    ];
    if (
      bodies.some(
        (body) =>
          targetBody === body &&
          line(node.start) >= line(body.start) &&
          line(node.end) <= line(body.end),
      )
    )
      found.push(node);
  };

  for (const node of script.nodes("FunctionExpression")) {
    if (node.async && component.inRegion(node)) verify(node, node.body);
  }
  for (const node of script.nodes("ArrowFunctionExpression")) {
    if (node.async && component.inRegion(node)) verify(node, node.body);
  }
  for (const node of script.nodes("FunctionDeclaration")) {
    if (node.async && component.inRegion(node)) verify(node, node.body);
  }
  for (const node of script.nodes("NewExpression")) {
    if (node.callee.type !== "Identifier" || node.callee.name !== "Promise") continue;
    if (component.inRegion(node)) verify(node, component.ownerOf(node)?.body);
  }
  for (const node of script.nodes("CallExpression")) {
    if (!component.inRegion(node)) continue;
    const owner = component.ownerOf(node);
    if (owner && (isPromise(node, ignored) || isTimed(node) || isNextTick(script, node)))
      verify(node, owner.body);
  }
  return found;
}

function isPromise(call: NodeOf<"CallExpression">, ignored: ReadonlySet<string>): boolean {
  const callee = unwrapExpression(call.callee, CHAIN);
  if (callee.type !== "MemberExpression") return false;
  const name = staticName(callee);
  if (!name) return false;
  const promiseMethod =
    PROMISE_FUNCTIONS.has(name) ||
    (callee.object.type === "Identifier" &&
      callee.object.name === "Promise" &&
      PROMISE_METHODS.has(name));
  if (!promiseMethod) return false;
  const root = rootObjectName(callee);
  return !root || !ignored.has(root);
}

function isTimed(call: NodeOf<"CallExpression">): boolean {
  const callee = unwrapExpression(call.callee, CHAIN);
  return (
    ((callee.type === "Identifier" && TIMED_FUNCTIONS.has(callee.name)) ||
      (callee.type === "MemberExpression" &&
        callee.object.type === "Identifier" &&
        callee.object.name === "window" &&
        TIMED_FUNCTIONS.has(staticName(callee) ?? ""))) &&
    call.arguments.length > 0
  );
}

function isNextTick(script: IndexedScript, call: NodeOf<"CallExpression">): boolean {
  const callee = unwrapExpression(call.callee, CHAIN);
  if (callee.type !== "MemberExpression") return false;
  const name = staticName(callee);
  return (
    (isThis(script, callee.object) && name === "$nextTick") ||
    (callee.object.type === "Identifier" && callee.object.name === "Vue" && name === "nextTick")
  );
}

/** What `a` is in `a.b().c.then()`, looking through wrappers such as `as` and `!`. */
function rootObjectName(member: NodeOf<"MemberExpression">): string | null {
  let current = skipWrappers(member.object);
  for (;;) {
    if (current.type === "MemberExpression") {
      current = skipWrappers(current.object);
    } else if (current.type === "CallExpression") {
      const callee = skipWrappers(current.callee);
      if (callee.type !== "MemberExpression")
        return callee.type === "Identifier" ? callee.name : null;
      current = skipWrappers(callee.object);
    } else {
      return current.type === "Identifier" ? current.name : null;
    }
  }
}

function skipWrappers(node: Node): Node {
  const inner: unknown = Reflect.get(node, "expression");
  return isNode(inner) ? skipWrappers(inner) : node;
}
