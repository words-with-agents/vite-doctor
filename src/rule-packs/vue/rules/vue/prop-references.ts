import {
  isFunctionNode,
  parentOf,
  scopeNode,
  staticString,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";
import { namedValueImport } from "../../../../core/internal/script-scope.js";
import { findVariable, staticName } from "./prop-analysis.js";
import type { IndexedScript } from "./vue-api.js";

/**
 * The properties of a value that the code reads, as eslint-plugin-vue's property reference
 * extractor follows them: through members, destructuring, calls to local functions, and
 * `toRef()`/`toRefs()`.
 */
export interface PropertyReferences {
  hasProperty(
    name: string,
    options?: { unknownCallAsAny?: boolean; externalCallAsAny?: boolean },
  ): boolean;
  names(): Iterable<string>;
  getNest(name: string): PropertyReferences;
}

const ANY: PropertyReferences = {
  hasProperty: () => true,
  names: () => [],
  getNest: () => ANY,
};
const NEVER: PropertyReferences = {
  hasProperty: () => false,
  names: () => [],
  getNest: () => NEVER,
};

export function mergeReferences(references: readonly PropertyReferences[]): PropertyReferences {
  if (references.length === 0) return NEVER;
  if (references.length === 1) return references[0];
  return {
    hasProperty: (name, options) => references.some((item) => item.hasProperty(name, options)),
    names: () => new Set(references.flatMap((item) => [...item.names()])),
    getNest: (name) =>
      mergeReferences(
        references.filter((item) => item.hasProperty(name)).map((item) => item.getNest(name)),
      ),
  };
}

/** A read of the one property `name`, with its own nested reads supplied lazily. */
export function referenceName(name: string, nest?: () => PropertyReferences): PropertyReferences {
  return {
    hasProperty: (other) => other === name,
    names: () => [name],
    getNest: (other) => (other === name ? (nest?.() ?? ANY) : NEVER),
  };
}

/** A read of a property path such as `a.b.c`, as a `watch` key spells it. */
export function referencePath(path: string): PropertyReferences {
  const [first, ...rest] = path.split(".");
  return {
    hasProperty: (name) => name === first,
    names: () => [first],
    getNest: (name) =>
      name === first && rest.length ? referencePath(rest.join(".")) : name === first ? ANY : NEVER,
  };
}

/** A read of the property a string literal names, as a `watch` handler written as a string does. */
export function referenceNameLiteral(node: Node): PropertyReferences {
  const name = staticString(node);
  return name
    ? {
        hasProperty: (other) => other === name,
        names: () => [name],
        getNest: (other) => (other === name ? ANY : NEVER),
      }
    : NEVER;
}

const TO_REF_SOURCES = new Set([
  "vue",
  "@vue/composition-api",
  "@nuxtjs/composition-api",
  "#imports",
]);

export function createReferenceExtractor(script: IndexedScript) {
  // A script node's parent is indexed; a template expression node carries its own link.
  const up = (node: Node) => script.parent(node) ?? parentOf(node);
  const expressionCache = {
    script: new Map<Node, PropertyReferences>(),
    template: new Map<Node, PropertyReferences>(),
  };
  const patternCache = new Map<Node, PropertyReferences>();
  const paramCache = new Map<Node, Map<number, PropertyReferences>>();

  function ofMember(node: Node, name: string, isWithinTemplate: boolean): PropertyReferences {
    return {
      hasProperty: (other) => other === name,
      names: () => [name],
      getNest: (other) => (other === name ? extractFromExpression(node, isWithinTemplate) : NEVER),
    };
  }

  function ofObjectPattern(pattern: NodeOf<"ObjectPattern">): PropertyReferences {
    const properties = new Map<string, Node[]>();
    for (const property of pattern.properties) {
      const name = property.type === "Property" ? staticName(property) : undefined;
      if (property.type !== "Property" || !name) return ANY;
      properties.set(name, [...(properties.get(name) ?? []), property]);
    }
    return {
      hasProperty: (name) => properties.has(name),
      names: () => properties.keys(),
      getNest: (name) =>
        mergeReferences(
          (properties.get(name) ?? []).map((property) =>
            property.type === "Property" ? nestOfPattern(property.value) : ANY,
          ),
        ),
    };
  }

  function nestOfPattern(node: Node): PropertyReferences {
    if (node.type === "ObjectPattern") return ofObjectPattern(node);
    if (node.type === "Identifier") return extractFromIdentifier(node);
    if (node.type === "AssignmentPattern") return nestOfPattern(node.left);
    return ANY;
  }

  function extractFromIdentifier(identifier: NodeOf<"Identifier">): PropertyReferences {
    const variable = findVariable(script, identifier);
    if (!variable) return NEVER;
    return mergeReferences(
      variable.references.map((reference) =>
        extractFromExpression(scopeNode(reference.identifier), false),
      ),
    );
  }

  /** The reads of the value that `node` is bound to, such as `const { a } = props`. */
  function extractFromPattern(node: Node | null | undefined): PropertyReferences {
    if (!node) return NEVER;
    const cached = patternCache.get(node);
    if (cached) return cached;
    patternCache.set(node, ANY);
    const target = node.type === "AssignmentPattern" ? node.left : node;
    const result =
      target.type === "ObjectPattern"
        ? ofObjectPattern(target)
        : target.type === "Identifier"
          ? extractFromIdentifier(target)
          : NEVER;
    patternCache.set(node, result);
    return result;
  }

  function extractFromFunctionParam(fn: Node, index: number): PropertyReferences {
    if (!isFunctionNode(fn)) return NEVER;
    const cache = paramCache.get(fn) ?? new Map<number, PropertyReferences>();
    paramCache.set(fn, cache);
    const cached = cache.get(index);
    if (cached) return cached;
    cache.set(index, NEVER);
    const result = extractFromPattern(fn.params[index]);
    cache.set(index, result);
    return result;
  }

  function findFunction(callee: NodeOf<"Identifier">): Node | undefined {
    const defs = findVariable(script, callee)?.defs;
    if (defs?.length !== 1) return undefined;
    const [def] = defs;
    const node = scopeNode(def.node);
    if (node.type === "FunctionDeclaration") return node;
    if (def.type !== "Variable" || node.type !== "VariableDeclarator") return undefined;
    const declaration = scopeNode(def.parent);
    if (declaration.type !== "VariableDeclaration" || declaration.kind !== "const")
      return undefined;
    const { init } = node;
    if (init?.type === "Identifier") return findFunction(init);
    return init && isFunctionNode(init) ? init : undefined;
  }

  function isExternalCallee(callee: Node): boolean {
    let base = callee;
    while (base.type === "MemberExpression") base = base.object;
    if (base.type !== "Identifier") return false;
    const variable = findVariable(script, base);
    return !variable || variable.defs.every((def) => def.type === "ImportBinding");
  }

  /** `toRef`/`toRefs` as an identifier imported from Vue, or the unresolved global of that name. */
  function vueHelper(callee: NodeOf<"Identifier">): "toRef" | "toRefs" | undefined {
    const variable = findVariable(script, callee);
    const names = ["toRef", "toRefs"] as const;
    if (!variable) return names.find((name) => name === callee.name);
    const imported = variable.defs.length === 1 ? namedValueImport(variable.defs[0]) : undefined;
    return imported && TO_REF_SOURCES.has(imported.source)
      ? names.find((name) => name === imported.imported)
      : undefined;
  }

  function extractFromCall(call: NodeOf<"CallExpression">, argIndex: number): PropertyReferences {
    const { callee } = call;
    const unknownCall: PropertyReferences = {
      hasProperty: (_name, options) =>
        Boolean(
          options?.unknownCallAsAny || (options?.externalCallAsAny && isExternalCallee(callee)),
        ),
      names: () => [],
      getNest: () => ANY,
    };
    if (callee.type !== "Identifier") return unknownCall;
    const fn = findFunction(callee);
    if (fn) return extractFromFunctionParam(fn, argIndex);
    if (argIndex !== 0) return unknownCall;
    switch (vueHelper(callee)) {
      case "toRef": {
        const nameNode = call.arguments[1];
        const name = staticString(nameNode);
        return name
          ? referenceName(name, () => extractFromExpression(call, false).getNest("value"))
          : ANY;
      }
      case "toRefs": {
        const base = extractFromExpression(call, false);
        return {
          hasProperty: (name, options) => base.hasProperty(name, options),
          names: () => base.names(),
          getNest: (name) => base.getNest(name).getNest("value"),
        };
      }
      default:
        return unknownCall;
    }
  }

  function isMaybeExternallyUsed(node: Node | undefined, original: Node): boolean {
    switch (node?.type) {
      case undefined:
      case "ReturnStatement":
        return true;
      case "ArrayExpression":
        return isMaybeExternallyUsed(up(node), original);
      case "Property": {
        const object = up(node);
        return isMaybeExternallyUsed(object && up(object), original);
      }
      case "ArrowFunctionExpression":
        return node.body === original;
      default:
        return false;
    }
  }

  /** The properties read from the value `node` evaluates to. */
  function extractFromExpression(node: Node, isWithinTemplate: boolean): PropertyReferences {
    const cache = isWithinTemplate ? expressionCache.template : expressionCache.script;
    const cached = cache.get(node);
    if (cached) return cached;
    cache.set(node, ANY);
    const result = referencesOf(node, isWithinTemplate);
    cache.set(node, result);
    return result;
  }

  function referencesOf(node: Node, isWithinTemplate: boolean): PropertyReferences {
    const parent = up(node);
    // A template expression's root has no parent: its value goes to the template, which may use it.
    if (!parent) return ANY;
    switch (parent.type) {
      case "AssignmentExpression":
        return !isWithinTemplate && parent.right === node && parent.operator === "="
          ? extractFromPattern(parent.left)
          : NEVER;
      case "VariableDeclarator":
        return !isWithinTemplate && parent.init === node ? extractFromPattern(parent.id) : NEVER;
      case "MemberExpression": {
        if (parent.object !== node) return NEVER;
        const name = staticName(parent);
        if (name === "$props") {
          const outer = up(parent);
          if (outer?.type === "MemberExpression") {
            const propName = staticName(outer);
            return propName ? ofMember(outer, propName, isWithinTemplate) : ANY;
          }
        }
        return name ? ofMember(parent, name, isWithinTemplate) : ANY;
      }
      case "CallExpression": {
        const argIndex = parent.arguments.indexOf(node as never);
        return isWithinTemplate || argIndex === -1 ? NEVER : extractFromCall(parent, argIndex);
      }
      case "ChainExpression":
        return extractFromExpression(parent, isWithinTemplate);
      case "ArrowFunctionExpression":
      case "Property":
      case "ArrayExpression":
      case "ReturnStatement":
        return isMaybeExternallyUsed(parent, node) ? ANY : NEVER;
      default:
        return NEVER;
    }
  }

  return { extractFromExpression, extractFromPattern, extractFromFunctionParam };
}
