import { isFunctionNode, walk, type Node, type NodeOf } from "../../../core/ast.js";
import type { RuleContext } from "../../../core/index.js";
import { createLocalEvidence, expression, type LocalEvidence } from "./local-evidence.js";
import type { FunctionNode } from "./shared.js";

type Call = NodeOf<"CallExpression">;
type Identifier = NodeOf<"Identifier">;
type Argument = Call["arguments"][number];

/** Why Doctor cannot list every call of a function. */
type OpenReason =
  | "exported"
  | "used-as-value"
  | "spread-call"
  | "no-reachable-call"
  | "unsupported";

/**
 * Every call a function can receive, or the reason Doctor cannot know them. A set is closed only
 * when the function is a named, never reassigned binding that no module exports, is never read
 * except as the callee of a call, has no spread call, and has a call that can run. Anything else
 * could add a caller Doctor cannot see, so the set stays open and a Rule must not conclude
 * anything from it.
 */
type CallerSet =
  | { closed: true; name: string; calls: readonly Call[] }
  | { closed: false; reason: OpenReason };

/** What Doctor can prove about a value without running the program. */
interface ValueFacts {
  notUndefined: boolean;
  notNull: boolean;
  truthy: boolean;
}

const UNKNOWN: ValueFacts = { notUndefined: false, notNull: false, truthy: false };
const DEFINED: ValueFacts = { notUndefined: true, notNull: true, truthy: false };
const TRUTHY: ValueFacts = { notUndefined: true, notNull: true, truthy: true };

export interface CallerSets {
  /** The calls of `fn`, which are the calls in this program only. */
  of(fn: FunctionNode): CallerSet;
  /** The argument `call` passes at `index`, or undefined when the call passes none there. */
  argument(call: Call, index: number): Argument | undefined;
  /** What `fn`'s parameter at `index` holds on entry from `call`: the argument, else its default. */
  valueOnEntry(fn: FunctionNode, call: Call, index: number): ValueFacts;
  /** What Doctor can prove about `value`. A binding counts only if nothing reassigns it. */
  facts(value: Node): ValueFacts;
}

/** The binding a parameter declares, or undefined for a destructuring pattern or rest element. */
export function parameterIdentifier(parameter: Node | undefined): Identifier | undefined {
  const binding = parameter?.type === "AssignmentPattern" ? parameter.left : parameter;
  return binding?.type === "Identifier" ? binding : undefined;
}

/** Whether a parameter is written `name?: T`. oxc's types leave `optional` off identifiers, but the parser sets it. */
export function isOptionalParameter(parameter: Node | undefined): boolean {
  return (
    parameter?.type === "Identifier" && (parameter as { optional?: boolean }).optional === true
  );
}

/** Callers in `program`, which `evidence` was created from. */
function createCallerSets(program: NodeOf<"Program">, evidence: LocalEvidence): CallerSets {
  type Analysis = { name: string; escapes?: OpenReason; calls: Call[] };
  const analyses = new WeakMap<FunctionNode, Analysis>();
  const reachable = new Set<FunctionNode>();
  let scanned: { jsxNames: Set<string>; declaredNames: Set<string>; module: boolean } | undefined;

  function scan() {
    if (scanned) return scanned;
    const module = program.body.some(
      (statement) =>
        statement.type === "ImportDeclaration" ||
        statement.type === "ExportNamedDeclaration" ||
        statement.type === "ExportDefaultDeclaration" ||
        statement.type === "ExportAllDeclaration" ||
        statement.type === "TSExportAssignment",
    );
    const found = { jsxNames: new Set<string>(), declaredNames: new Set<string>(), module };
    walk(program, (node) => {
      if (node.type === "JSXIdentifier") found.jsxNames.add(node.name);
      else if (node.type === "TSDeclareFunction" && node.id) found.declaredNames.add(node.id.name);
    });
    return (scanned = found);
  }

  function initializerDeclarator(fn: FunctionNode): NodeOf<"VariableDeclarator"> | undefined {
    let node: Node = fn;
    let parent = evidence.parent(node);
    while (parent?.type === "ParenthesizedExpression" || parent?.type === "TSSatisfiesExpression") {
      node = parent;
      parent = evidence.parent(node);
    }
    return parent?.type === "VariableDeclarator" && parent.init === node ? parent : undefined;
  }

  function declarationId(fn: FunctionNode): Identifier | undefined {
    if (fn.type === "FunctionDeclaration") return fn.body ? (fn.id ?? undefined) : undefined;
    if (fn.id) return undefined;
    const declarator = initializerDeclarator(fn);
    const declaration = declarator && evidence.parent(declarator);
    return declaration?.type === "VariableDeclaration" &&
      declaration.kind === "const" &&
      declarator?.id.type === "Identifier"
      ? declarator.id
      : undefined;
  }

  function isExported(fn: FunctionNode): boolean {
    let declaration: Node | undefined = evidence.parent(fn);
    if (fn.type !== "FunctionDeclaration") {
      const declarator = initializerDeclarator(fn);
      declaration = declarator ? evidence.parent(declarator) : undefined;
      if (declaration?.type === "VariableDeclaration") declaration = evidence.parent(declaration);
    }
    return (
      declaration?.type === "ExportNamedDeclaration" ||
      declaration?.type === "ExportDefaultDeclaration"
    );
  }

  /** The call whose callee is `reference`, looking through parentheses and `!`. */
  function calledAs(reference: Identifier): Call | undefined {
    let node: Node = reference;
    let parent = evidence.parent(node);
    while (parent?.type === "ParenthesizedExpression" || parent?.type === "TSNonNullExpression") {
      node = parent;
      parent = evidence.parent(node);
    }
    return parent?.type === "CallExpression" && parent.callee === node ? parent : undefined;
  }

  function analyze(fn: FunctionNode): Analysis {
    const cached = analyses.get(fn);
    if (cached) return cached;
    const id = declarationId(fn);
    const analysis: Analysis = { name: id?.name ?? "", calls: [] };
    analyses.set(fn, analysis);
    const target = id && evidence.binding(id);
    // A TypeScript `this: T` parameter sits in `params` but takes no argument, so indexes shift.
    const hasThisParameter = fn.params.some((p) => p.type === "Identifier" && p.name === "this");
    if (!id || !target || target.kind === "ambiguous" || target.node !== id || hasThisParameter) {
      analysis.escapes = "unsupported";
      return analysis;
    }
    const { declaredNames, jsxNames, module } = scan();
    if (isExported(fn)) analysis.escapes = "exported";
    // A script file's top-level functions are globals other scripts can call.
    else if (!module && target.owner === program) analysis.escapes = "unsupported";
    else if (declaredNames.has(id.name) || jsxNames.has(id.name))
      analysis.escapes = "used-as-value";
    for (const reference of evidence.references(id)) {
      const parent = evidence.parent(reference);
      if (parent?.type === "TSTypeQuery") continue;
      const call = evidence.written(reference) ? undefined : calledAs(reference);
      if (!call) {
        analysis.escapes ??=
          parent?.type === "ExportSpecifier" ||
          parent?.type === "ExportDefaultDeclaration" ||
          parent?.type === "TSExportAssignment"
            ? "exported"
            : "used-as-value";
        continue;
      }
      analysis.calls.push(call);
      if (call.arguments.some((argument) => argument.type === "SpreadElement"))
        analysis.escapes ??= "spread-call";
    }
    return analysis;
  }

  function enclosingFunction(node: Node): FunctionNode | undefined {
    for (let parent = evidence.parent(node); parent; parent = evidence.parent(parent))
      if (isFunctionNode(parent)) return parent;
    return undefined;
  }

  /**
   * Whether `fn` can run: it is reachable from the module, or from a function that is. A function
   * Doctor cannot follow, such as a callback or a method, counts as reachable.
   */
  function canRun(fn: FunctionNode, visiting: Set<FunctionNode>): boolean {
    if (reachable.has(fn)) return true;
    if (visiting.has(fn)) return false;
    visiting.add(fn);
    const analysis = analyze(fn);
    const runs =
      (analysis.escapes !== undefined && analysis.escapes !== "spread-call") ||
      analysis.calls.some((call) => {
        const caller = enclosingFunction(call);
        return !caller || canRun(caller, visiting);
      });
    // Only a yes is cached: a no may only mean the search met a function it was already visiting.
    if (runs) reachable.add(fn);
    return runs;
  }

  function of(fn: FunctionNode): CallerSet {
    const analysis = analyze(fn);
    if (analysis.escapes) return { closed: false, reason: analysis.escapes };
    // Every call counts, including a recursive one or one that never runs: dropping a call could
    // hide the argument that proves the default or the option is used.
    const running = analysis.calls.some((call) => {
      const caller = enclosingFunction(call);
      return !caller || canRun(caller, new Set([fn]));
    });
    return running
      ? { closed: true, name: analysis.name, calls: analysis.calls }
      : { closed: false, reason: "no-reachable-call" };
  }

  function argument(call: Call, index: number): Argument | undefined {
    return call.arguments[index];
  }

  function valueOnEntry(fn: FunctionNode, call: Call, index: number): ValueFacts {
    const passed = argument(call, index);
    if (passed) return passed.type === "SpreadElement" ? UNKNOWN : facts(passed);
    const parameter = fn.params.at(index);
    return parameter?.type === "AssignmentPattern" ? facts(parameter.right) : UNKNOWN;
  }

  function facts(value: Node, seen = new Set<Node>()): ValueFacts {
    const node = expression(value, true);
    switch (node.type) {
      case "Literal": {
        if (node.value === null) return { ...DEFINED, notNull: false };
        return typeof node.value === "object" || node.value ? TRUTHY : DEFINED;
      }
      case "TemplateLiteral":
        return node.quasis.some((part) => part.value.cooked) ? TRUTHY : DEFINED;
      case "ArrayExpression":
      case "ObjectExpression":
      case "ArrowFunctionExpression":
      case "FunctionExpression":
      case "ClassExpression":
      case "NewExpression":
        return TRUTHY;
      case "BinaryExpression":
        return DEFINED;
      case "UnaryExpression":
        return node.operator === "void" ? UNKNOWN : DEFINED;
      case "ConditionalExpression":
        return both(facts(node.consequent, seen), facts(node.alternate, seen));
      case "LogicalExpression": {
        // `a ?? b` and `a || b` are `b` whenever `a` is nullish or falsy, and a defined value otherwise.
        if (node.operator !== "&&") return { ...facts(node.right, seen), truthy: false };
        return { ...both(facts(node.left, seen), facts(node.right, seen)), truthy: false };
      }
      case "Identifier":
        return identifierFacts(node, seen);
      default:
        return UNKNOWN;
    }
  }

  function identifierFacts(reference: Identifier, seen: Set<Node>): ValueFacts {
    const target = evidence.binding(reference);
    if (!target || target.kind === "ambiguous" || seen.has(target.node)) return UNKNOWN;
    if (evidence.references(target.node).some((use) => evidence.written(use))) return UNKNOWN;
    seen = new Set(seen).add(target.node);
    if (target.kind === "parameter") {
      return target.init
        ? { ...UNKNOWN, notUndefined: facts(target.init, seen).notUndefined }
        : UNKNOWN;
    }
    // `const` and `let` throw before their initializer runs, so a read never sees `undefined`
    // there. `var` is hoisted and does.
    if ((target.kind !== "const" && target.kind !== "let") || !target.init) return UNKNOWN;
    if (target.kind === "let" && canHaveUntrackedWrites(target.node)) return UNKNOWN;
    if (target.init.end > reference.start) return UNKNOWN;
    return { ...facts(target.init, seen), truthy: false };
  }

  function canHaveUntrackedWrites(identifier: Node): boolean {
    const declarator = evidence.parent(identifier);
    const declaration = declarator && evidence.parent(declarator);
    const container = declaration && evidence.parent(declaration);
    return (
      (container?.type === "Program" && !scan().module) ||
      (container?.type === "ExportNamedDeclaration" &&
        evidence.parent(container)?.type === "TSModuleBlock")
    );
  }

  return { of, argument, valueOnEntry, facts: (value) => facts(value) };
}

function both(left: ValueFacts, right: ValueFacts): ValueFacts {
  return {
    notUndefined: left.notUndefined && right.notUndefined,
    notNull: left.notNull && right.notNull,
    truthy: left.truthy && right.truthy,
  };
}

export type ClosedCallerSet = Extract<CallerSet, { closed: true }>;

/**
 * Calls `visit` for each function in `program` that `wanted` accepts and whose callers Doctor
 * can list. Vue SFC scripts are skipped: the template calls their bindings, out of this AST.
 */
export function eachClosedFunction(
  ctx: RuleContext,
  program: NodeOf<"Program">,
  wanted: (fn: FunctionNode) => boolean,
  visit: (fn: FunctionNode, set: ClosedCallerSet, sets: CallerSets) => void,
): void {
  if (ctx.file.isVueSfc) return;
  const candidates: FunctionNode[] = [];
  walk(program, (node) => {
    if (isFunctionNode(node) && node.body && wanted(node)) candidates.push(node);
  });
  if (candidates.length === 0) return;
  const evidence = createLocalEvidence(program);
  const sets = createCallerSets(program, evidence);
  for (const fn of candidates) {
    const set = sets.of(fn);
    if (set.closed) visit(fn, set, sets);
  }
}
