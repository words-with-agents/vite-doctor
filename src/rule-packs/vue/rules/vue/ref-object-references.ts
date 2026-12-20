import { coercedPropertyKey, scopeNode, type Node, type NodeOf } from "../../../../core/ast.js";
import { findVariable, staticName, trackCompositionCalls } from "./composition-tracking.js";
import type { IndexedScript } from "./vue-api.js";

/** The variable that a reference to a ref object was read from, and the expressions it went through. */
export interface RefReference {
  declarator: NodeOf<"VariableDeclarator"> | null;
  declaration: NodeOf<"VariableDeclaration"> | null;
  /** From the identifier's own initializer back to the call that made the ref. */
  chain: readonly Node[];
}

const REF_CREATORS = new Set([
  "ref",
  "computed",
  "toRef",
  "customRef",
  "shallowRef",
  "useTemplateRef",
  "toRefs",
]);

/**
 * The identifiers that hold a ref object: a variable set from `ref()`, `computed()` and the like,
 * `defineModel()`, or a property of `toRefs()`, followed through plain copies such as `const b = a`.
 */
export function refReferences(script: IndexedScript): Map<Node, RefReference> {
  const references = new Map<Node, RefReference>();
  const processed = new Set<Node>();
  const tracked = trackCompositionCalls(script, REF_CREATORS);
  const calls = (name: string) =>
    new Set<Node>(tracked.filter((item) => item.name === name).map((item) => item.call));
  const propertyReferences = referenceExtractor(script, calls("toRef"), calls("toRefs"));

  const processExpression = (node: Node, chain: readonly Node[]): boolean => {
    const parent = script.parent(node);
    if (parent?.type === "AssignmentExpression") {
      if (parent.operator === "=" && parent.right === node) {
        processPattern(parent.left, [node, ...chain]);
        return true;
      }
    } else if (parent?.type === "VariableDeclarator" && parent.init === node) {
      processPattern(parent.id, [node, ...chain]);
      return true;
    }
    return false;
  };

  const processPattern = (node: Node, chain: readonly Node[]) => {
    if (node.type === "Identifier") processIdentifier(node, chain);
    else if (node.type === "AssignmentPattern") processPattern(node.left, chain);
  };

  const processIdentifier = (id: NodeOf<"Identifier">, chain: readonly Node[]) => {
    if (processed.has(id)) return;
    processed.add(id);
    const variable = findVariable(script, id);
    if (!variable) return;
    const [first] = variable.defs;
    const def = variable.defs.length === 1 && first.type === "Variable" ? first : undefined;
    const declarator = def ? scopeNode(def.node) : undefined;
    const declaration = def ? scopeNode(def.parent) : undefined;
    for (const reference of variable.references) {
      const identifier = scopeNode(reference.identifier);
      if (def && scopeNode(def.name) === identifier) continue;
      if (reference.isRead() && processExpression(identifier, chain)) continue;
      references.set(identifier, {
        declarator: declarator?.type === "VariableDeclarator" ? declarator : null,
        declaration: declaration?.type === "VariableDeclaration" ? declaration : null,
        chain,
      });
    }
  };

  const processDefine = (call: NodeOf<"CallExpression">, name: string) => {
    const parent = script.parent(call);
    let pattern: Node;
    if (parent?.type === "VariableDeclarator") pattern = parent.id;
    else if (parent?.type === "AssignmentExpression" && parent.operator === "=")
      pattern = parent.left;
    else return;
    if (name === "defineModel") {
      processPattern(
        pattern.type === "ArrayPattern" && pattern.elements[0] ? pattern.elements[0] : pattern,
        [call],
      );
    } else if (name === "toRefs") {
      const properties = propertyReferences().fromPattern(pattern);
      for (const property of properties.allProperties())
        for (const nest of properties.getNestNodes(property)) {
          if (nest.type === "expression") processExpression(nest.node, [call]);
          else processPattern(nest.node, [call]);
        }
    } else {
      processPattern(pattern, [call]);
    }
  };

  for (const { call, name } of tracked) processDefine(call, name);

  const globalScope = script.scopeManager.globalScope;
  const macro = globalScope?.set.get("defineModel");
  const unresolved = [
    ...(macro && macro.defs.length === 0 ? macro.references : []),
    ...(globalScope?.through ?? []).filter(
      (reference) => reference.identifier.name === "defineModel",
    ),
  ];
  for (const reference of unresolved) {
    const identifier = scopeNode(reference.identifier);
    const call = script.parent(identifier);
    if (call?.type === "CallExpression" && call.callee === identifier)
      processDefine(call, "defineModel");
  }
  return references;
}

interface NestNode {
  type: "expression" | "pattern";
  node: Node;
}

/** The properties of an object that a value is read through, and where each property goes next. */
interface PropertyReferences {
  hasProperty(name: string): boolean;
  allProperties(): string[];
  getNest(name: string): PropertyReferences;
  getNestNodes(name: string): Iterable<NestNode>;
}

const ANY: PropertyReferences = {
  hasProperty: () => true,
  allProperties: () => [],
  getNest: () => ANY,
  getNestNodes: () => [],
};

const NEVER: PropertyReferences = {
  hasProperty: () => false,
  allProperties: () => [],
  getNest: () => NEVER,
  getNestNodes: () => [],
};

const UNKNOWN_CALL: PropertyReferences = { ...NEVER, getNest: () => ANY };

function merge(references: readonly PropertyReferences[]): PropertyReferences {
  if (!references.length) return NEVER;
  if (references.length === 1) return references[0];
  return {
    hasProperty: (name) => references.some((reference) => reference.hasProperty(name)),
    allProperties: () => [...new Set(references.flatMap((reference) => reference.allProperties()))],
    getNest: (name) =>
      merge(
        references
          .filter((reference) => reference.hasProperty(name))
          .map((reference) => reference.getNest(name)),
      ),
    *getNestNodes(name) {
      for (const reference of references)
        if (reference.hasProperty(name)) yield* reference.getNestNodes(name);
    },
  };
}

function named(name: string, nest: () => PropertyReferences): PropertyReferences {
  return {
    hasProperty: (other) => other === name,
    allProperties: () => [name],
    getNest: (other) => (other === name ? nest() : NEVER),
    getNestNodes: () => [],
  };
}

type FunctionWithParams = NodeOf<
  "FunctionDeclaration" | "FunctionExpression" | "ArrowFunctionExpression"
>;

/**
 * Follows where a value goes (into a member read, a destructuring, a function call) to find the
 * properties it is read through, so `toRefs()`'s result can be traced to the refs it holds.
 */
function referenceExtractor(
  script: IndexedScript,
  toRefCalls: ReadonlySet<Node>,
  toRefsCalls: ReadonlySet<Node>,
) {
  return () => {
    const expressions = new Map<Node, PropertyReferences>();
    const patterns = new Map<Node, PropertyReferences>();
    const params = new Map<Node, Map<number, PropertyReferences>>();

    const fromMember = (member: NodeOf<"MemberExpression">, name: string): PropertyReferences => ({
      hasProperty: (other) => other === name,
      allProperties: () => [name],
      getNest: (other) => (other === name ? fromExpression(member) : NEVER),
      *getNestNodes(other) {
        if (other === name) yield { type: "expression", node: member };
      },
    });

    const isExternallyUsed = (target: Node | undefined, original: Node): boolean => {
      switch (target?.type) {
        case "ReturnStatement":
          return true;
        case "ArrayExpression":
          return isExternallyUsed(script.parent(target), original);
        case "Property":
          return isExternallyUsed(script.parent(script.parent(target)), original);
        case "ArrowFunctionExpression":
          return target.body === original;
        default:
          return false;
      }
    };

    const fromExpression = (node: Node): PropertyReferences => {
      const cached = expressions.get(node);
      if (cached) return cached;
      expressions.set(node, ANY);
      const result = expressionReferences(node);
      expressions.set(node, result);
      return result;
    };

    const expressionReferences = (node: Node): PropertyReferences => {
      const parent = script.parent(node);
      switch (parent?.type) {
        case "AssignmentExpression":
          return parent.right === node && parent.operator === "="
            ? fromPattern(parent.left)
            : NEVER;
        case "VariableDeclarator":
          return parent.init === node ? fromPattern(parent.id) : NEVER;
        case "MemberExpression": {
          if (parent.object !== node) return NEVER;
          const name = staticName(parent);
          const outer = script.parent(parent);
          if (name === "$props" && outer?.type === "MemberExpression") {
            const property = staticName(outer);
            return property ? fromMember(outer, property) : ANY;
          }
          return name ? fromMember(parent, name) : ANY;
        }
        case "CallExpression": {
          const index = parent.arguments.findIndex((argument) => argument === node);
          return index === -1 ? NEVER : fromCall(parent, index);
        }
        case "ChainExpression":
          return fromExpression(parent);
        case "ArrowFunctionExpression":
        case "Property":
        case "ArrayExpression":
        case "ReturnStatement":
          return isExternallyUsed(parent, node) ? ANY : NEVER;
        default:
          return NEVER;
      }
    };

    const fromPattern = (node: Node): PropertyReferences => {
      const cached = patterns.get(node);
      if (cached) return cached;
      patterns.set(node, ANY);
      let target = node;
      while (target.type === "AssignmentPattern") target = target.left;
      let result = NEVER;
      if (target.type === "ObjectPattern") result = fromObjectPattern(target);
      else if (target.type === "Identifier") result = fromIdentifier(target);
      patterns.set(node, result);
      return result;
    };

    const nestOf = (pattern: Node): PropertyReferences => {
      switch (pattern.type) {
        case "ObjectPattern":
          return fromObjectPattern(pattern);
        case "Identifier":
          return fromIdentifier(pattern);
        case "AssignmentPattern":
          return nestOf(pattern.left);
        default:
          return ANY;
      }
    };

    const fromObjectPattern = (pattern: NodeOf<"ObjectPattern">): PropertyReferences => {
      const properties = new Map<string, NodeOf<"Property">[]>();
      for (const property of pattern.properties) {
        const name = property.type === "Property" ? staticName(property) : undefined;
        if (property.type !== "Property" || !name) return ANY;
        properties.set(name, [...(properties.get(name) ?? []), property]);
      }
      return {
        hasProperty: (name) => properties.has(name),
        allProperties: () => [...properties.keys()],
        getNest: (name) =>
          merge((properties.get(name) ?? []).map((property) => nestOf(property.value))),
        *getNestNodes(name) {
          const values: Node[] = (properties.get(name) ?? []).map((property) => property.value);
          for (let value = values.shift(); value; value = values.shift()) {
            if (value.type === "AssignmentPattern") values.unshift(value.left);
            else if (
              value.type === "Identifier" ||
              value.type === "MemberExpression" ||
              value.type === "ObjectPattern" ||
              value.type === "ArrayPattern"
            )
              yield { type: "pattern", node: value };
          }
        },
      };
    };

    const fromIdentifier = (id: NodeOf<"Identifier">): PropertyReferences => {
      const variable = findVariable(script, id);
      if (!variable) return NEVER;
      return merge(
        variable.references.map((reference) => fromExpression(scopeNode(reference.identifier))),
      );
    };

    const findFunction = (id: NodeOf<"Identifier">): FunctionWithParams | undefined => {
      const defs = findVariable(script, id)?.defs ?? [];
      if (defs.length !== 1) return undefined;
      const def = defs[0];
      const node = scopeNode(def.node);
      if (node.type === "FunctionDeclaration") return node;
      if (def.type !== "Variable" || node.type !== "VariableDeclarator" || !node.init)
        return undefined;
      const declaration = scopeNode(def.parent);
      if (declaration.type !== "VariableDeclaration" || declaration.kind !== "const")
        return undefined;
      const { init } = node;
      if (init.type === "FunctionExpression" || init.type === "ArrowFunctionExpression")
        return init;
      return init.type === "Identifier" ? findFunction(init) : undefined;
    };

    const fromParam = (fn: FunctionWithParams, index: number): PropertyReferences => {
      let cached = params.get(fn);
      if (!cached) params.set(fn, (cached = new Map()));
      const known = cached.get(index);
      if (known) return known;
      cached.set(index, NEVER);
      const param = fn.params.at(index);
      if (!param) return NEVER;
      const result = fromPattern(param);
      cached.set(index, result);
      return result;
    };

    const fromCall = (call: NodeOf<"CallExpression">, index: number): PropertyReferences => {
      if (call.callee.type !== "Identifier") return UNKNOWN_CALL;
      const fn = findFunction(call.callee);
      if (fn) return fromParam(fn, index);
      if (index !== 0) return UNKNOWN_CALL;
      if (toRefCalls.has(call)) return fromToRef(call);
      if (toRefsCalls.has(call)) return fromToRefs(call);
      return UNKNOWN_CALL;
    };

    const fromToRef = (call: NodeOf<"CallExpression">): PropertyReferences => {
      const nameNode = call.arguments.at(1);
      const name =
        nameNode?.type === "Literal" || nameNode?.type === "TemplateLiteral"
          ? coercedPropertyKey(nameNode, true)
          : undefined;
      return name ? named(name, () => fromExpression(call).getNest("value")) : ANY;
    };

    const fromToRefs = (call: NodeOf<"CallExpression">): PropertyReferences => {
      const base = fromExpression(call);
      return {
        hasProperty: (name) => base.hasProperty(name),
        allProperties: () => base.allProperties(),
        getNest: (name) => base.getNest(name).getNest("value"),
        getNestNodes: (name) => base.getNest(name).getNestNodes("value"),
      };
    };

    return { fromPattern };
  };
}
