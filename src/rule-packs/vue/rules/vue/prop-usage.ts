import type { SFCDescriptor } from "@vue/compiler-sfc";
import type { RuleContext } from "../../../../core/index.js";
import { parentOf, scopeNode, staticString, type Node, type NodeOf } from "../../../../core/ast.js";
import { parseScriptSync } from "../../../../core/internal/script.js";
import { templateExpressionReferences } from "../../../../core/rule-authoring.js";
import {
  findVariable,
  isThis,
  macroProps,
  optionProps,
  setupMacros,
  staticName,
  vueObjects,
  type DeclaredProp,
} from "./prop-analysis.js";
import {
  createReferenceExtractor,
  mergeReferences,
  referenceName,
  referenceNameLiteral,
  referencePath,
  type PropertyReferences,
} from "./prop-references.js";
import { visitTemplateExpressions } from "./template-reads.js";
import type { IndexedScript } from "./vue-api.js";

/** A declared prop or name that nothing in the component reads. */
export interface UnusedProp {
  name: string;
  node: Node;
}

/** What one component declares and what reads it: a Vue object, or the `<script setup>` block. */
interface Container {
  properties: DeclaredProp[];
  references: PropertyReferences[];
  /** Reads of the props object as a whole, such as the `props` that `setup(props)` receives. */
  propsReferences: PropertyReferences[];
}

const container = (): Container => ({ properties: [], references: [], propsReferences: [] });

/**
 * The props, and the names `mapState()`-style helpers declare, that the component's script,
 * template and style `v-bind()` never read, as eslint-plugin-vue's `no-unused-properties` finds
 * them with only the `props` group enabled.
 */
export function findUnusedProps(ctx: RuleContext, script: IndexedScript): UnusedProp[] {
  const { setup, objects, innermost } = vueObjects(ctx, script);
  const extractor = createReferenceExtractor(script);
  const setupContainer = container();
  const byObject = new Map<Node, Container>();
  const containerOf = (node: Node) => {
    const object = innermost(node);
    return object && byObject.get(object.node);
  };
  let propsPattern: Node | undefined;

  for (const { call, outer, declarator } of setupMacros(script, setup, "defineProps")) {
    setupContainer.properties.push(...macroProps(script, call).filter((prop) => !prop.never));
    if (declarator?.init !== outer) continue;
    propsPattern = declarator.id;
    setupContainer.propsReferences.push(extractor.extractFromPattern(declarator.id));
  }
  for (const { call, declarator } of setupMacros(script, setup, "defineModel")) {
    const nameNode = call.arguments[0]?.type === "Literal" ? call.arguments[0] : undefined;
    const name = nameNode ? String(nameNode.value) : "modelValue";
    if (declarator) setupContainer.references.push(referenceName(name));
    else setupContainer.properties.push({ name, key: nameNode ?? call, never: false });
  }

  for (const { node } of objects) {
    const component = container();
    byObject.set(node, component);
    for (const property of node.properties) {
      if (property.type !== "Property") continue;
      const { value } = property;
      switch (staticName(property)) {
        case "watch":
          if (value.type === "ObjectExpression") watchReferences(value, component);
          break;
        case "expose":
          if (value.type === "ArrayExpression")
            for (const element of value.elements) {
              const name = staticString(element);
              if (name) component.references.push(referenceName(name));
            }
          break;
        case "setup":
        case "render":
          if (value.type !== "FunctionExpression" && value.type !== "ArrowFunctionExpression")
            break;
          component.propsReferences.push(extractor.extractFromFunctionParam(value, 0));
          if (staticName(property) === "render" && isFunctional(node))
            component.propsReferences.push(
              extractor.extractFromFunctionParam(value, 1).getNest("props"),
            );
          break;
      }
    }
    component.properties.push(...optionProps(node));
  }

  for (const fn of [
    ...script.nodes("FunctionExpression"),
    ...script.nodes("ArrowFunctionExpression"),
  ]) {
    const object = innermost(fn);
    if (fn.params.length === 0 || !object) continue;
    if (readsDataParam(script, fn, object.node))
      byObject.get(object.node)?.references.push(extractor.extractFromFunctionParam(fn, 0));
  }

  for (const call of script.nodes("CallExpression")) {
    const mapHelper = call.callee.type === "Identifier" && isMapHelper(call.callee.name);
    const component = containerOf(call);
    if (!mapHelper || !component || call.arguments.length === 0) continue;
    const argument = call.arguments.length === 2 ? call.arguments[1] : call.arguments[0];
    if (argument.type === "ObjectExpression") {
      for (const property of argument.properties) {
        const name = property.type === "Property" ? staticName(property) : undefined;
        if (name) component.properties.push({ name, key: property, never: false });
      }
    } else if (argument.type === "ArrayExpression") {
      for (const element of argument.elements) {
        const name =
          element?.type === "Literal" || element?.type === "TemplateLiteral"
            ? staticString(element)
            : undefined;
        if (name && element) component.properties.push({ name, key: element, never: false });
      }
    }
  }

  const thisNodes: Node[] = [...script.nodes("ThisExpression")];
  for (const declarator of script.nodes("VariableDeclarator"))
    if (declarator.init?.type === "ThisExpression" && declarator.id.type === "Identifier")
      thisNodes.push(...constThisReferences(script, declarator));
  for (const node of thisNodes)
    containerOf(node)?.references.push(extractor.extractFromExpression(node, false));

  const templateReferences = templateReferencesOf(
    ctx,
    extractor.extractFromExpression,
    propsPattern,
  );

  const unused: UnusedProp[] = [];
  for (const component of [setupContainer, ...byObject.values()]) {
    const references = mergeReferences([...component.references, ...templateReferences]);
    const propsReferences = mergeReferences(component.propsReferences);
    for (const { name, key } of component.properties)
      if (
        !propsReferences.hasProperty(name, { externalCallAsAny: true }) &&
        !references.hasProperty("$props") &&
        !references.hasProperty(name)
      )
        unused.push({ name, node: key });
  }
  return unused.sort((left, right) => left.node.start - right.node.start);
}

/** Reads in a `watch` option: each key is a property path, and a string handler names a method. */
function watchReferences(watch: NodeOf<"ObjectExpression">, component: Container) {
  for (const property of watch.properties) {
    const name = property.type === "Property" ? staticName(property) : undefined;
    if (property.type !== "Property" || !name) continue;
    component.references.push(referencePath(name));
    if (property.kind === "init")
      for (const handler of watchHandlers(property.value))
        component.references.push(referenceNameLiteral(handler));
  }
}

function* watchHandlers(value: Node): Generator<Node> {
  if (value.type === "ObjectExpression") {
    for (const property of value.properties)
      if (property.type === "Property" && staticName(property) === "handler") yield property.value;
  } else if (value.type === "ArrayExpression") {
    for (const element of value.elements)
      if (element && element.type !== "SpreadElement") yield* watchHandlers(element);
  } else yield value;
}

/** A render function of a `functional: true` component also receives the props as `context.props`. */
function isFunctional(object: NodeOf<"ObjectExpression">): boolean {
  const option = object.properties.find(
    (property) => property.type === "Property" && staticName(property) === "functional",
  );
  return (
    option?.type === "Property" &&
    !(option.value.type === "Literal" && option.value.value === false)
  );
}

/**
 * Whether `fn` is a function whose first parameter receives the component's props: `data(vm)`,
 * a computed getter, or the getter of a `{ get, set }` computed.
 */
function readsDataParam(script: IndexedScript, fn: Node, object: Node): boolean {
  const owner = (node: Node): NodeOf<"Property"> | undefined => {
    const property = script.parent(node);
    return property?.type === "Property" &&
      property.value === node &&
      script.parent(property)?.type === "ObjectExpression"
      ? property
      : undefined;
  };
  const property = owner(fn);
  if (!property) return false;
  const objectOfProperty = script.parent(property);
  if (objectOfProperty === object) return staticName(property) === "data";
  const outer = objectOfProperty && owner(objectOfProperty);
  if (!outer) return false;
  const outerObject = script.parent(outer);
  if (outerObject === object) return staticName(outer) === "computed";
  const outermost = outerObject && owner(outerObject);
  return (
    !!outermost &&
    script.parent(outermost) === object &&
    staticName(outermost) === "computed" &&
    staticName(property) === "get"
  );
}

/** `mapState`, `mapGetters` and the like, matched as eslint-plugin-vue's unanchored patterns do. */
function isMapHelper(name: string): boolean {
  return (
    /^mapMutations|mapActions$/u.test(name) || /^mapState|mapGetters|mapWritableState$/u.test(name)
  );
}

/** The references of a `const self = this` alias, which read the component as `this` does. */
function constThisReferences(
  script: IndexedScript,
  declarator: NodeOf<"VariableDeclarator">,
): Node[] {
  if (declarator.id.type !== "Identifier" || !isThis(script, declarator.id)) return [];
  return (
    findVariable(script, declarator.id)?.references.map((reference) =>
      scopeNode(reference.identifier),
    ) ?? []
  );
}

/** What the template and the style `v-bind()` calls read, one entry per expression. */
function templateReferencesOf(
  ctx: RuleContext,
  extractFromExpression: (node: Node, isWithinTemplate: boolean) => PropertyReferences,
  propsPattern: Node | undefined,
): PropertyReferences[] {
  // The Rule API leaves the descriptor `unknown`; for a Vue SFC it is the parsed SFCDescriptor.
  const descriptor = ctx.file.sfc?.descriptor as SFCDescriptor | undefined;
  const isFunctional = descriptor?.template?.attrs.functional !== undefined;
  const references: PropertyReferences[] = [];
  for (const expression of descriptor?.cssVars ?? []) {
    const statement = parseScriptSync("css-var.ts", `(${expression})`, {
      lang: "ts",
      sourceType: "module",
      preserveParens: false,
    }).program.body.at(0);
    if (statement?.type === "ExpressionStatement")
      for (const { id } of templateExpressionReferences(statement.expression))
        references.push(referenceName(id.name));
  }
  visitTemplateExpressions(ctx, (ast, locals) => {
    const reads: PropertyReferences[] = [];
    for (const { id } of templateExpressionReferences(ast)) {
      if (locals.has(id.name)) continue;
      if (isFunctional) {
        if (id.name === "props") reads.push(extractFromExpression(id, true));
        continue;
      }
      const parent = parentOf(id);
      const read =
        id.name === "$props" &&
        parent?.type === "MemberExpression" &&
        parent.property.type === "Identifier"
          ? parent.property
          : id;
      reads.push(referenceName(read.name, () => extractFromExpression(read, true)));
    }
    const merged = mergeReferences(reads);
    references.push(merged);
    if (propsPattern?.type === "Identifier" && [...merged.names()].includes(propsPattern.name))
      references.push(merged.getNest(propsPattern.name));
  });
  return references;
}
