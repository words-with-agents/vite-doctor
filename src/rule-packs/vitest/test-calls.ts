import {
  TYPE_PARENS_CHAIN,
  literalValueOf,
  memberName,
  propertyKey,
  scopeNode,
  unwrapExpression,
  walk,
  type FunctionNode,
  type Node,
  type NodeOf,
} from "../../core/ast.js";
import type { RuleContext } from "../../core/index.js";
import {
  fileScriptScope,
  perFile,
  scriptMayName,
  type ScriptScope,
} from "../../core/internal/script-scope.js";
import { namePattern } from "../../core/rule-authoring.js";
import { binding, resolveFunction, vitestApi } from "./bindings.js";

interface TestCase {
  call: NodeOf<"CallExpression">;
  fn: FunctionNode;
  disabled: boolean;
}

const MODIFIERS = new Set(["concurrent", "sequential", "only", "skip", "todo", "fails"]);
const FACTORIES = new Set(["each", "for", "skipIf", "runIf"]);

// A registration imports its API, or starts from a global that is called, chained or type-wrapped.
// The lookbehinds keep `...it()` and drop `pattern.test()`. A chained name that has an escape passes.
const TEST_REGISTRATION = new RegExp(
  [
    namePattern(["vitest", "vite-plus/test"]).source,
    `(?<![\\w$]|(?<!\\.\\.)\\.)(?:${namePattern(["it", "test"]).source})\\s*(?:[(\\[<\`!?)/]|\\.\\s*(?:/|\\w*\\\\|${[...MODIFIERS, ...FACTORIES].join("|")})|(?:as|satisfies)\\b)`,
  ].join("|"),
);

/** False only when the script text proves that `testAnalysis` finds no test. */
export function mayRegisterTests(ctx: RuleContext): boolean {
  return scriptMayName(ctx, TEST_REGISTRATION);
}

export function testAnalysis(ctx: RuleContext) {
  return perFile(ctx, "vitest-test-analysis", () => {
    const scope = fileScriptScope(ctx);
    if (!scope) return;
    const cases: TestCase[] = [];
    const suites = new Map<FunctionNode, { callback: Node | undefined; calls: Node[] }>();
    const parents = new Map<Node, Node>();
    const contexts = new Set<Node>();
    walk(scope.ast, (node, parent) => {
      if (parent) parents.set(node, parent);
      if (node.type !== "CallExpression" || node.arguments.length < 2) return;
      const registration = testRegistration(scope, node.callee);
      if (!registration || node.arguments.some((arg) => arg.type === "SpreadElement")) return;
      const [, second, third] = node.arguments;
      const secondFn = resolveFunction(scope, second);
      const fn = secondFn ?? resolveFunction(scope, third);
      if (!fn) return;
      const disabled = registration.disabled || disabledOptions(secondFn ? third : second);
      if (registration.suite) {
        const callback = unwrapExpression(secondFn ? second : third, TYPE_PARENS_CHAIN);
        let suite = suites.get(fn);
        if (!suite) {
          suite = { callback, calls: [] };
          suites.set(fn, suite);
        }
        if (!disabled) suite.calls.push(node);
        return;
      }
      const { contextIndex } = registration;
      const param = contextIndex === undefined ? undefined : fn.params[contextIndex];
      if (param) contexts.add(param.type === "AssignmentPattern" ? param.left : param);
      cases.push({ call: node, fn, disabled });
    });
    // A named callback can also register tests directly, outside its describe calls.
    for (const { callback, calls } of suites.values()) {
      if (callback?.type !== "Identifier") continue;
      for (const reference of binding(scope, callback)?.references ?? []) {
        const id = scopeNode(reference.identifier);
        let parent = parents.get(id);
        while (parent && unwrapExpression(parent, TYPE_PARENS_CHAIN) === id)
          parent = parents.get(parent);
        if (
          parent?.type === "CallExpression" &&
          unwrapExpression(parent.callee, TYPE_PARENS_CHAIN) === id
        )
          calls.push(parent);
      }
    }
    return { scope, cases, suites, parents, contexts };
  });
}

function testRegistration(scope: ScriptScope, callee: Node) {
  let current = unwrapExpression(callee, TYPE_PARENS_CHAIN);
  let contextIndex: number | undefined = 0;
  let disabled = false;
  let conditional = false;
  for (;;) {
    const api = vitestApi(scope, current);
    const suite = api === "describe" || api === "suite";
    if (suite || api === "test" || api === "it") return { contextIndex, disabled, suite };
    if (current.type === "MemberExpression") {
      const modifier = memberName(current);
      if (!modifier || !MODIFIERS.has(modifier)) return;
      disabled ||= modifier === "skip" || modifier === "todo" || modifier === "fails";
      current = unwrapExpression(current.object, TYPE_PARENS_CHAIN);
      continue;
    }
    if (current.type !== "CallExpression" && current.type !== "TaggedTemplateExpression") return;
    const factory = unwrapExpression(
      current.type === "CallExpression" ? current.callee : current.tag,
      TYPE_PARENS_CHAIN,
    );
    if (factory.type !== "MemberExpression") return;
    const modifier = memberName(factory);
    if (!modifier || !FACTORIES.has(modifier)) return;
    if (modifier === "each") contextIndex = undefined;
    else if (modifier === "for") contextIndex = 1;
    else {
      if (current.type !== "CallExpression") return;
      const condition = literalValueOf(unwrapExpression(current.arguments[0], TYPE_PARENS_CHAIN));
      if (!conditional && typeof condition === "boolean")
        disabled ||= modifier === "skipIf" ? condition : !condition;
      conditional = true;
    }
    current = unwrapExpression(factory.object, TYPE_PARENS_CHAIN);
  }
}

function disabledOptions(expression: Node | undefined): boolean {
  const options = unwrapExpression(expression, TYPE_PARENS_CHAIN);
  if (options?.type !== "ObjectExpression") return false;
  const seen = new Set<string>();
  for (const property of [...options.properties].reverse()) {
    if (property.type === "SpreadElement") break;
    const name = propertyKey(property.key, property.computed);
    if (!name && property.computed) break;
    if ((name !== "skip" && name !== "todo" && name !== "fails") || seen.has(name)) continue;
    if (literalValueOf(unwrapExpression(property.value, TYPE_PARENS_CHAIN)) === true) return true;
    seen.add(name);
  }
  return false;
}
