import {
  CHAIN,
  coercedPropertyKey,
  scopeNode,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";
import { scriptMayName } from "../../../../core/internal/script-scope.js";
import { componentScript, type ComponentScript } from "./component-objects.js";
import { findVariable, staticName } from "./composition-tracking.js";
import { refReferences, type RefReference } from "./ref-object-references.js";
import { createRule, namePattern, report } from "./shared.js";
import { indexedScript, type IndexedScript } from "./vue-api.js";

const RULE_ID = "vue/reactivity/no-ref-as-operand";
const WHY = "Refs used as script operands must be unwrapped with .value.";
const FIX = "Use .value in script expressions.";

interface EmitContext {
  /** The identifiers that are the `emit` function. */
  emit: ReadonlySet<Node>;
  /** The identifiers that are the setup context, whose `.emit` is the emit function. */
  context: ReadonlySet<Node>;
}

export const noRefAsOperand = createRule({
  meta: {
    id: RULE_ID,
    title: "Use .value when refs are operands",
    category: "reactivity",
    severity: "error",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://vuejs.org/api/reactivity-core.html#ref",
    requires: { script: true, vue: true },
  },
  create(ctx) {
    if (
      !ctx.file.isVueSfc ||
      !scriptMayName(
        ctx,
        namePattern([
          "ref",
          "computed",
          "toRef",
          "customRef",
          "shallowRef",
          "useTemplateRef",
          "toRefs",
          "defineModel",
        ]),
      )
    )
      return;
    return {
      SFC() {
        const script = indexedScript(ctx);
        if (!script) return;
        const references = refReferences(script);
        if (!references.size) return;
        const found = [
          ...operands(script, references),
          ...emitted(script, componentScript(ctx, script), references),
        ].sort((a, b) => a.start - b.start);
        for (const id of found)
          report(ctx, undefined, RULE_ID, WHY, FIX, {
            range: ctx.range(id.start, id.end),
            fix: {
              kind: "suggestion",
              message:
                "eslint-plugin-vue can suggest a fix, but Vue Doctor does not classify it as safe.",
              edits: [{ range: { start: id.end, end: id.end }, text: ".value" }],
            },
            tags: ["eslint-plugin-vue"],
          });
      },
    };
  },
});

function isRefInit(data: RefReference | undefined): boolean {
  const init = data?.declarator?.init;
  return init ? data.chain.includes(init) : false;
}

/** Whether the value of the logical expression `node` is itself used as an operand. */
function isLogicalOperand(script: IndexedScript, node: Node): boolean {
  let target = node;
  let parent = script.parent(target);
  while (parent?.type === "LogicalExpression") {
    target = parent;
    parent = script.parent(target);
  }
  switch (parent?.type) {
    case "IfStatement":
    case "SwitchStatement":
    case "UnaryExpression":
    case "BinaryExpression":
      return true;
    case "ConditionalExpression":
      return parent.test === target;
    case "TemplateLiteral":
      return script.parent(parent)?.type !== "TaggedTemplateExpression";
    default:
      return false;
  }
}

/** The ref identifiers that sit where a value is read or written: `if (count)`, `count + 1`. */
function operands(script: IndexedScript, references: ReadonlyMap<Node, RefReference>): Node[] {
  const found: Node[] = [];
  for (const [id, data] of references) {
    if (id.type !== "Identifier" || !isRefInit(data)) continue;
    const parent = script.parent(id);
    switch (parent?.type) {
      case "IfStatement":
      case "SwitchStatement":
      case "UnaryExpression":
      case "UpdateExpression":
      case "BinaryExpression":
        found.push(id);
        break;
      case "AssignmentExpression":
        if (parent.operator !== "=" || parent.left === id) found.push(id);
        break;
      case "LogicalExpression":
        if (
          (parent.left === id || isLogicalOperand(script, parent)) &&
          data.declaration?.kind === "const"
        )
          found.push(id);
        break;
      case "ConditionalExpression":
        if (parent.test === id) found.push(id);
        break;
      case "TemplateLiteral":
        if (script.parent(parent)?.type !== "TaggedTemplateExpression") found.push(id);
        break;
      case "MemberExpression": {
        const name = staticName(parent);
        if (parent.object === id && name !== undefined && name !== "value" && name !== "effect")
          found.push(id);
        break;
      }
    }
  }
  return found;
}

function referencesOf(script: IndexedScript, id: NodeOf<"Identifier">): Set<Node> {
  const variable = findVariable(script, id);
  return new Set(variable?.references.map((reference) => scopeNode(reference.identifier)));
}

function skipDefault(node: Node | undefined): Node | undefined {
  return node?.type === "AssignmentPattern" ? skipDefault(node.left) : node;
}

/** The emit function of a `setup(props, context)` method, when its parameters name it. */
function setupEmitContext(
  script: IndexedScript,
  setup: ComponentScript["setups"][number],
): EmitContext | undefined {
  const param = skipDefault(setup.params[1]);
  if (param?.type === "ObjectPattern") {
    for (const property of param.properties) {
      if (property.type !== "Property" || staticName(property) !== "emit") continue;
      return property.value.type === "Identifier"
        ? { emit: referencesOf(script, property.value), context: new Set() }
        : undefined;
    }
    return undefined;
  }
  return param?.type === "Identifier"
    ? { emit: new Set(), context: referencesOf(script, param) }
    : undefined;
}

/** The ref identifiers passed as arguments of `emit("name", ref)`. */
function emitted(
  script: IndexedScript,
  component: ComponentScript,
  references: ReadonlyMap<Node, RefReference>,
): Node[] {
  const found: Node[] = [];
  const setupContexts = component.setups.map((setup) => ({
    setup,
    context: setupEmitContext(script, setup),
  }));
  let scriptSetup: EmitContext | undefined;

  for (const call of script.nodes("CallExpression")) {
    const inSetup =
      component.setup && component.setup[0] <= call.start && call.end <= component.setup[1];
    if (inSetup) {
      const declarator = script.parent(call);
      if (
        call.callee.type === "Identifier" &&
        call.callee.name === "defineEmits" &&
        declarator?.type === "VariableDeclarator" &&
        declarator.init === call &&
        declarator.id.type === "Identifier" &&
        script.parent(script.parent(declarator))?.type === "Program"
      )
        scriptSetup = { emit: referencesOf(script, declarator.id), context: new Set() };
    }
    if (!hasNameArgument(call)) continue;

    const object = component.objectOf(call);
    const contexts = [
      inSetup ? scriptSetup : undefined,
      ...(object
        ? [
            setupContexts
              .filter(
                (item) =>
                  item.context &&
                  component.objectOf(item.setup) === object &&
                  item.setup.start <= call.start,
              )
              .at(-1)?.context,
          ]
        : []),
    ];
    for (const context of contexts) {
      if (context && callsEmit(call, context))
        for (const argument of call.arguments)
          if (argument.type === "Identifier" && isRefInit(references.get(argument)))
            found.push(argument);
    }
  }
  return found;
}

function hasNameArgument(call: NodeOf<"CallExpression">): boolean {
  const name = call.arguments.at(0);
  return (
    (name?.type === "Literal" && typeof name.value === "string") ||
    (name?.type === "TemplateLiteral" && name.expressions.length === 0)
  );
}

function callsEmit(call: NodeOf<"CallExpression">, context: EmitContext): boolean {
  const { callee } = call;
  if (callee.type === "Identifier") return context.emit.has(callee);
  const member = unwrapExpression(callee, CHAIN);
  return (
    member.type === "MemberExpression" &&
    coercedPropertyKey(member.property, member.computed) === "emit" &&
    member.object.type === "Identifier" &&
    context.context.has(member.object)
  );
}
