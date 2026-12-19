import type { RuleContext } from "../../../../core/index.js";
import { parentOf, scopeNode, walk, type Node, type NodeOf } from "../../../../core/ast.js";
import { walkTemplateExpressions } from "../../../../core/internal/template.js";
import { TemplateNodeType, templateExpressionReferences } from "../../../../core/rule-authoring.js";
import {
  findVariable,
  isThis,
  lookupVariable,
  macroProps,
  optionProps,
  setupMacros,
  staticName,
  vueObjects,
  type VueObjectKind,
} from "./prop-analysis.js";
import { createRule, report } from "./shared.js";
import { indexedScript, type IndexedScript } from "./vue-api.js";

const RULE_ID = "vue/props/no-mutating-props";
const WHY =
  "Props belong to the parent. Vue rejects direct writes to the props proxy in development. A deep write such as `props.user.name = 'x'` or `v-model=\"props.user.name\"` mutates the object the parent passed.";
const FIX =
  "Emit an event or declare the value with `defineModel()` so the parent applies the change. For an independent local draft, copy a primitive directly. For an object or array, clone the data, including any nested values you edit. Putting the original object in a ref still shares it with the parent.";
const VALUE_WHY =
  "This prop write goes through `.value`. The parent may have shared a writable ref for the child to update. The same syntax can also write to an ordinary object property.";
const VALUE_FIX =
  "Check that the parent shares a writable ref for this update. For an ordinary prop object, emit the change or edit a local clone, including any nested values you change.";

const MUTATING_METHODS = /^(?:push|pop|shift|unshift|reverse|splice|sort|copyWithin|fill)$/u;
const GLOBALS_WHITE_LISTED = new Set([
  "Infinity",
  "undefined",
  "NaN",
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
  "decodeURI",
  "decodeURIComponent",
  "encodeURI",
  "encodeURIComponent",
  "Math",
  "Number",
  "Date",
  "Array",
  "Object",
  "Boolean",
  "String",
  "RegExp",
  "Map",
  "Set",
  "JSON",
  "Intl",
  "BigInt",
]);

export const noMutatingProps = createRule({
  meta: {
    id: RULE_ID,
    title: "Do not mutate props",
    category: "props",
    severity: "error",
    confidence: "proven",
    docsUrl: "https://vuejs.org/guide/components/props.html#one-way-data-flow",
    requires: { script: true, vue: true },
  },
  create(ctx) {
    if (!ctx.file.isVueSfc) return;
    return {
      SFC() {
        const script = indexedScript(ctx);
        if (!script) return;
        for (const { node, name, inTemplate } of findMutations(ctx, script)) {
          const throughValue = writesThroughRefValue(script, node, name, inTemplate);
          report(
            ctx,
            undefined,
            RULE_ID,
            throughValue ? VALUE_WHY : WHY,
            throughValue ? VALUE_FIX : FIX,
            {
              range: ctx.range(node.start, node.end),
              ...(throughValue && { severity: "warn", confidence: "heuristic-medium" }),
              fix: null,
              tags: ["eslint-plugin-vue"],
            },
          );
        }
      },
    };
  },
});

/** The props a component declares: `name` holds the whole props object when it is named. */
interface PropsInfo {
  name: string;
  set: Set<string>;
}

interface Mutation {
  /** The assignment, update, `delete`, or mutating call. */
  node: Node;
  name: string;
  inTemplate: boolean;
}

interface Found {
  kind: "assignment" | "update" | "call";
  node: Node;
  /** The member accesses between the props and the mutation. */
  path: NodeOf<"MemberExpression">[];
}

function findMutations(ctx: RuleContext, script: IndexedScript): Mutation[] {
  const option: unknown = Array.isArray(ctx.options) ? ctx.options[0] : ctx.options;
  const shallowOnly =
    typeof option === "object" &&
    option !== null &&
    "shallowOnly" in option &&
    option.shallowOnly === true;
  const { setup, objects, innermost } = vueObjects(ctx, script);
  const mutations: Mutation[] = [];
  const propsOf = new Map<Node, PropsInfo>();
  // The component the template belongs to: the last `defineProps()`, else the last object that
  // defines a component, but never an object that replaces `export default` or `<script setup>`.
  const owners: { at: number; kind: VueObjectKind | "setup"; node: Node }[] = [];
  const up = (node: Node) => script.parent(node);

  const isShallowOk = (found: Found, isRootProps: boolean) =>
    !shallowOnly ||
    (found.path.length === (isRootProps ? 1 : 0) &&
      (found.kind === "assignment" || found.kind === "update"));
  const verifyMutating = (
    parent: (node: Node) => Node | undefined,
    node: Node,
    name: string,
    isRootProps: boolean,
    inTemplate: boolean,
  ) => {
    const found = findMutating(parent, node);
    if (found && isShallowOk(found, isRootProps))
      mutations.push({ node: found.node, name, inTemplate });
  };
  const verifyVariable = (identifier: NodeOf<"Identifier">, path: string[]) => {
    const variable = findVariable(script, identifier);
    for (const reference of variable?.references ?? []) {
      if (!reference.isRead()) continue;
      const found = findMutating(up, scopeNode(reference.identifier));
      if (!found || !isShallowOk(found, path.length === 0)) continue;
      if (path.length === 0) {
        if (!found.path.length) continue;
        mutations.push({ node: found.node, name: nameText(found.path[0]), inTemplate: false });
      } else {
        if (!found.path.length && found.kind !== "call") continue;
        mutations.push({ node: found.node, name: path[0], inTemplate: false });
      }
    }
  };

  const declared = new Set<string>();
  const moduleScope = script.scopeManager.scopes.find((scope) => scope.type === "module");
  for (const scope of [script.scopeManager.globalScope, moduleScope])
    for (const variable of scope?.variables ?? [])
      if (variable.defs.length) declared.add(variable.name);

  for (const { call, declarator } of setupMacros(script, setup, "defineProps")) {
    const info: PropsInfo = {
      name: "",
      set: new Set(
        macroProps(script, call)
          .map((prop) => prop.name)
          .filter((name) => !GLOBALS_WHITE_LISTED.has(name) && !declared.has(name)),
      ),
    };
    propsOf.set(call, info);
    owners.push({ at: call.start, kind: "setup", node: call });
    if (!declarator) continue;
    for (const { identifier, path } of patternLeaves(declarator.id, [])) {
      if (path.length === 0) info.name = identifier.name;
      else info.set.add(identifier.name);
      verifyVariable(identifier, path);
    }
  }

  for (const { node, kind } of objects) {
    propsOf.set(node, { name: "", set: new Set(optionProps(node).map((prop) => prop.name)) });
    if (kind !== "instance") owners.push({ at: node.end, kind, node });
    const setupFunction = node.properties.find(
      (property) => property.type === "Property" && staticName(property) === "setup",
    );
    const value = setupFunction?.type === "Property" ? setupFunction.value : undefined;
    if (value?.type !== "FunctionExpression" && value?.type !== "ArrowFunctionExpression") continue;
    const parameter = value.params.at(0);
    if (!parameter || parameter.type === "RestElement" || parameter.type === "ArrayPattern")
      continue;
    for (const { identifier, path } of patternLeaves(parameter, []))
      verifyVariable(identifier, path);
  }

  for (const member of script.nodes("MemberExpression")) {
    const object = innermost(member);
    if (!object || !isThis(script, member.object)) continue;
    const name = staticName(member);
    if (name && propsOf.get(object.node)?.set.has(name))
      verifyMutating(up, member, name, false, false);
  }

  owners.sort((left, right) => left.at - right.at);
  let owner: (typeof owners)[number] | undefined;
  for (const candidate of owners)
    if (candidate.kind === "setup" || !owner || (owner.kind !== "export" && owner.kind !== "setup"))
      owner = candidate;
  const info = owner && propsOf.get(owner.node);
  if (info) {
    const parse = (expression: Parameters<RuleContext["helpers"]["parseTemplateExpression"]>[0]) =>
      ctx.helpers.parseTemplateExpression(expression);
    const verifyModel = (root: Node, locals: ReadonlySet<string>) => {
      const nodes = memberChain(root);
      const first = nodes[0];
      let name: string | undefined;
      if (first.type === "Identifier" && !locals.has(first.name)) {
        if (first.name === info.name) {
          if (shallowOnly && nodes.length > 2) return;
          name = (nodes[1] && nameText(nodes[1])) || first.name;
        } else {
          if (shallowOnly && nodes.length > 1) return;
          name = first.name;
          if (!info.set.has(name)) return;
        }
      } else if (first.type === "ThisExpression") {
        if (shallowOnly && nodes.length > 2) return;
        name = nodes[1] && staticName(nodes[1]);
        if (!name || !info.set.has(name)) return;
      } else return;
      mutations.push({ node: root, name, inTemplate: true });
    };
    walkTemplateExpressions(
      ctx.file.templateAst,
      (ast, locals, mode) => {
        walk(ast, (node) => {
          if (node.type !== "ThisExpression") return;
          const member = parentOf(node);
          if (member?.type !== "MemberExpression" || member.object !== node) return;
          const name = staticName(member);
          if (name && info.set.has(name)) verifyMutating(parentOf, member, name, false, true);
        });
        for (const { id } of templateExpressionReferences(ast)) {
          if (locals.has(id.name)) continue;
          const parent = parentOf(id);
          if (parent?.type === "MemberExpression" && parent.property === id) continue;
          const isRootProps = info.name === id.name;
          const name =
            (isRootProps && parent?.type === "MemberExpression" && staticName(parent)) || id.name;
          if (isRootProps || info.set.has(name))
            verifyMutating(parentOf, id, name, isRootProps, true);
        }
        if (mode === "model") verifyModel(ast, locals);
      },
      parse,
      (element, locals) => {
        for (const prop of element.props) {
          if (
            prop.type !== TemplateNodeType.DIRECTIVE ||
            prop.name !== "bind" ||
            !prop.exp ||
            !prop.modifiers.some((modifier) => modifier.content === "sync")
          )
            continue;
          const root = parse(prop.exp);
          if (root) verifyModel(root, locals);
        }
      },
    );
  }

  return mutations.sort((left, right) => left.node.start - right.node.start);
}

/** What a name reports as: its static spelling, or a placeholder when it is computed. */
function nameText(node: Node): string {
  return staticName(node) ?? "?unknown?";
}

/** `[base, ...members]`: `a.b.c` gives `a`, `a.b`, `a.b.c`. */
function memberChain(root: Node): Node[] {
  const chain: Node[] = [];
  let node = skipChain(root);
  while (node.type === "MemberExpression") {
    chain.unshift(node);
    node = skipChain(node.object);
  }
  return [node, ...chain];
}

function skipChain(node: Node): Node {
  return node.type === "ChainExpression" ? skipChain(node.expression) : node;
}

function* patternLeaves(
  node: Node | null,
  path: string[],
): Generator<{ identifier: NodeOf<"Identifier">; path: string[] }> {
  switch (node?.type) {
    case "Identifier":
      yield { identifier: node, path };
      break;
    case "RestElement":
      yield* patternLeaves(node.argument, path);
      break;
    case "AssignmentPattern":
      yield* patternLeaves(node.left, path);
      break;
    case "ObjectPattern":
      for (const property of node.properties)
        yield* property.type === "Property"
          ? patternLeaves(property.value, [...path, nameText(property)])
          : patternLeaves(property.argument, path);
      break;
    case "ArrayPattern":
      for (const [index, element] of node.elements.entries())
        if (element) yield* patternLeaves(element, [...path, String(index)]);
      break;
  }
}

/** Follows `props` outward through member accesses to the write or mutating call it ends in. */
function findMutating(parent: (node: Node) => Node | undefined, props: Node): Found | undefined {
  const path: NodeOf<"MemberExpression">[] = [];
  let node = props;
  for (let target = parent(node); target; node = target, target = parent(target)) {
    switch (target.type) {
      case "AssignmentExpression":
        return target.left === node ? { kind: "assignment", node: target, path } : undefined;
      case "UpdateExpression":
        return { kind: "update", node: target, path };
      case "UnaryExpression":
        return target.operator === "delete" ? { kind: "update", node: target, path } : undefined;
      case "CallExpression": {
        const member = path.at(-1);
        if (member && target.callee === node && MUTATING_METHODS.test(staticName(member) ?? "")) {
          path.pop();
          return { kind: "call", node: target, path };
        }
        return isObjectAssign(target, node) ? { kind: "call", node: target, path } : undefined;
      }
      case "MemberExpression":
        if (target.object !== node) return undefined;
        path.push(target);
        break;
      case "ChainExpression":
        break;
      default:
        return undefined;
    }
  }
  return undefined;
}

function isObjectAssign(call: NodeOf<"CallExpression">, argument: Node): boolean {
  const { callee } = call;
  return (
    call.arguments.length > 0 &&
    call.arguments[0] === argument &&
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.object.name === "Object" &&
    callee.property.type === "Identifier" &&
    callee.property.name === "assign"
  );
}

/**
 * Whether the write goes through a `.value`, which a child may legitimately do to a ref the
 * parent passed as a prop. Only a prop named `value`, or a `value` that is not the props' own
 * property, counts as ordinary object access.
 */
function writesThroughRefValue(
  script: IndexedScript,
  mutation: Node,
  name: string,
  inTemplate: boolean,
): boolean {
  for (
    let node = unwrap(mutationTarget(mutation));
    node?.type === "MemberExpression";
    node = unwrap(node.object)
  ) {
    if (staticMemberName(node) !== "value") continue;
    const object = unwrap(node.object);
    if (object.type === "MemberExpression" || name !== "value" || isPropValueBinding(object))
      return true;
  }
  return false;

  function isPropValueBinding(object: Node): boolean {
    if (object.type !== "Identifier") return false;
    const variable = inTemplate
      ? lookupVariable(
          script.scopeManager.scopes.find((scope) => scope.type === "module") ?? null,
          object.name,
        )
      : findVariable(script, object);
    if (!variable) return inTemplate && object.name === "value";
    const binding = variable.defs.at(0)?.name;
    let parent = binding && script.parent(scopeNode(binding));
    if (parent?.type === "AssignmentPattern") parent = script.parent(parent);
    return parent?.type === "Property" || parent?.type === "ArrayPattern";
  }
}

/** The expression a mutation writes through: an assignment's left side, a call's receiver. */
function mutationTarget(mutation: Node): Node | undefined {
  switch (mutation.type) {
    case "AssignmentExpression":
      return mutation.left;
    case "UpdateExpression":
    case "UnaryExpression":
      return mutation.argument;
    case "CallExpression": {
      const { callee } = mutation;
      if (callee.type !== "MemberExpression") return undefined;
      const { object, property } = callee;
      const isObjectAssign =
        object.type === "Identifier" &&
        object.name === "Object" &&
        (property.type === "Identifier" || property.type === "PrivateIdentifier") &&
        property.name === "assign";
      return isObjectAssign ? mutation.arguments.at(0) : object;
    }
    default:
      return mutation;
  }
}

// Kept apart from core `memberName`: it also names a private field (`a.#value`).
function staticMemberName(node: NodeOf<"MemberExpression">): string | undefined {
  const key = node.property;
  if (!node.computed)
    return key.type === "Identifier" || key.type === "PrivateIdentifier" ? key.name : undefined;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  if (key.type === "TemplateLiteral" && key.expressions.length === 0)
    return key.quasis.at(0)?.value.cooked ?? undefined;
}

// Not core `unwrapExpression`: no `satisfies` or `<T>x` wrapper is crossed, as in the ESLint rule.
function unwrap<T extends Node | undefined>(node: T): Node | T {
  let current: Node | T = node;
  while (
    current?.type === "ChainExpression" ||
    current?.type === "TSAsExpression" ||
    current?.type === "TSNonNullExpression"
  )
    current = current.expression;
  return current;
}
