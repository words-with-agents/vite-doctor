import {
  isFunctionNode,
  memberName,
  propertyName,
  walk,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import type { ExportUsage, RuleContext } from "../../../core/index.js";
import {
  bindingWritten,
  createLocalEvidence,
  expression,
  type Binding,
  type LocalEvidence,
} from "./local-evidence.js";
import type { FunctionNode } from "./shared.js";

type Call = NodeOf<"CallExpression">;
type Identifier = NodeOf<"Identifier">;

/** Why Doctor cannot list every call of a function. */
type OpenReason =
  | "exported"
  | "used-as-value"
  | "spread-call"
  | "no-reachable-call"
  | "unsupported";

/**
 * Every call a function can receive, or the reason Doctor cannot know them. A set is closed only
 * when the function is a named, never reassigned binding that is not exported, or whose export
 * Doctor traced to every importer, is never read except as the callee of a call, has no spread
 * call, and has a call that can run. Anything else could add a caller Doctor cannot see, so the
 * set stays open and a Rule must not conclude anything from it.
 */
type CallerSet =
  | { closed: true; name: string; calls: readonly Call[]; exported: boolean }
  | { closed: false; reason: OpenReason };

/**
 * What Doctor can prove about a value from syntax. `owned` is a project-constructed object.
 * `inlineOrigin` describes only the argument expression itself, not a binding or its initializer.
 */
interface ValueFacts {
  notUndefined: boolean;
  notNull: boolean;
  truthy: boolean;
  owned: boolean;
  inlineOrigin?: "literal" | "decoded";
}

const UNKNOWN: ValueFacts = { notUndefined: false, notNull: false, truthy: false, owned: false };
const DEFINED: ValueFacts = { ...UNKNOWN, notUndefined: true, notNull: true };
const TRUTHY: ValueFacts = { ...DEFINED, truthy: true };
const OWNED: ValueFacts = { ...TRUTHY, owned: true };

/** The uses of the export `name` of the file the callers are listed for. */
type ExportedUsage = (name: string) => ExportUsage;

export interface CallerSets {
  /** The calls of `fn`: those in this program, and for an export, those of the files importing it. */
  of(fn: FunctionNode): CallerSet;
  /**
   * What the argument `call` passes at `index` holds, from the syntax of the file that makes the
   * call, or undefined when the call passes none there.
   */
  passed(call: Call, index: number): ValueFacts | undefined;
  /** What `fn`'s parameter at `index` holds on entry from `call`: the argument, else its default. */
  valueOnEntry(fn: FunctionNode, call: Call, index: number): ValueFacts;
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

/** Callers in `program`, which `evidence` was created from, and in the importers of its exports. */
function createCallerSets(
  program: NodeOf<"Program">,
  evidence: LocalEvidence,
  usageOf?: ExportedUsage,
): CallerSets {
  type Analysis = { name: string; escapes?: OpenReason; calls: Call[]; exported: boolean };
  const analyses = new WeakMap<FunctionNode, Analysis>();
  const reachable = new Set<FunctionNode>();
  const localFacts = createFacts(evidence, () => scan().module);
  const foreignFacts = new WeakMap<Call, (value: Node) => ValueFacts>();
  const importerFacts = new Map<NodeOf<"Program">, (value: Node) => ValueFacts>();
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

  /** The name `fn`'s own declaration exports, `default` for the default export. */
  function declaredExport(fn: FunctionNode, id: Identifier): string | undefined {
    let declaration: Node | undefined = evidence.parent(fn);
    if (fn.type !== "FunctionDeclaration") {
      const declarator = initializerDeclarator(fn);
      declaration = declarator ? evidence.parent(declarator) : undefined;
      if (declaration?.type === "VariableDeclaration") declaration = evidence.parent(declaration);
    }
    if (declaration?.type === "ExportDefaultDeclaration") return "default";
    return declaration?.type === "ExportNamedDeclaration" ? id.name : undefined;
  }

  /**
   * The name a reference that is no call exports, or null when it exports under a name Doctor
   * cannot follow, or undefined when the reference does not export.
   */
  function exportedAs(reference: Identifier): string | null | undefined {
    const parent = evidence.parent(reference);
    if (parent?.type === "ExportSpecifier" && parent.local === reference) {
      const { exported } = parent;
      return exported.type === "Identifier" ? exported.name : String(exported.value);
    }
    if (parent?.type === "ExportDefaultDeclaration") return "default";
    return parent?.type === "TSExportAssignment" ? null : undefined;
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
    const analysis: Analysis = { name: id?.name ?? "", calls: [], exported: false };
    analyses.set(fn, analysis);
    const target = id && evidence.binding(id);
    // A TypeScript `this: T` parameter sits in `params` but takes no argument, so indexes shift.
    const hasThisParameter = fn.params.some((p) => p.type === "Identifier" && p.name === "this");
    if (!id || !target || target.kind === "ambiguous" || target.node !== id || hasThisParameter) {
      analysis.escapes = "unsupported";
      return analysis;
    }
    const { declaredNames, jsxNames, module } = scan();
    const exportedNames = new Set<string>();
    let unfollowed = false;
    const own = declaredExport(fn, id);
    if (own) exportedNames.add(own);
    // A script file's top-level functions are globals other scripts can call.
    if (!module && target.owner === program) analysis.escapes = "unsupported";
    else if (declaredNames.has(id.name) || jsxNames.has(id.name))
      analysis.escapes = "used-as-value";
    for (const reference of evidence.references(id)) {
      const parent = evidence.parent(reference);
      if (parent?.type === "TSTypeQuery") continue;
      const call = evidence.written(reference) ? undefined : calledAs(reference);
      if (!call) {
        const name = evidence.written(reference) ? undefined : exportedAs(reference);
        if (name === undefined) analysis.escapes ??= "used-as-value";
        else if (name === null) unfollowed = true;
        else exportedNames.add(name);
        continue;
      }
      analysis.calls.push(call);
      if (call.arguments.some((argument) => argument.type === "SpreadElement"))
        analysis.escapes ??= "spread-call";
    }
    if (unfollowed || (exportedNames.size > 0 && !usageOf)) analysis.escapes = "exported";
    else if (usageOf && exportedNames.size > 0) {
      const calls = new Set<Call>();
      for (const name of exportedNames) {
        const usage = usageOf(name);
        if (usage.open.length > 0) analysis.escapes = "exported";
        for (const used of usage.calls) {
          calls.add(used.call);
          if (!foreignFacts.has(used.call)) foreignFacts.set(used.call, factsIn(used.program));
          if (used.call.arguments.some((argument) => argument.type === "SpreadElement"))
            analysis.escapes ??= "spread-call";
        }
      }
      analysis.exported = true;
      analysis.calls.push(...calls);
    }
    return analysis;
  }

  /** Facts from the syntax of an importer's program, which Doctor reads once per file. */
  function factsIn(importer: NodeOf<"Program">): (value: Node) => ValueFacts {
    let facts = importerFacts.get(importer);
    if (!facts) {
      facts = createFacts(
        createLocalEvidence(importer, { unwrapWriteAssertions: true }),
        () => importer.sourceType === "module",
      );
      importerFacts.set(importer, facts);
    }
    return facts;
  }

  function enclosingFunction(node: Node): FunctionNode | undefined {
    for (let parent = evidence.parent(node); parent; parent = evidence.parent(parent))
      if (isFunctionNode(parent)) return parent;
    return undefined;
  }

  /**
   * Whether `fn` can run: it is reachable from the module, or from a function that is. A function
   * Doctor cannot follow, such as a callback, a method, or a caller in another file, counts as
   * reachable.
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
      ? { closed: true, name: analysis.name, calls: analysis.calls, exported: analysis.exported }
      : { closed: false, reason: "no-reachable-call" };
  }

  function passed(call: Call, index: number): ValueFacts | undefined {
    const argument = call.arguments.at(index);
    if (!argument) return undefined;
    return argument.type === "SpreadElement"
      ? UNKNOWN
      : (foreignFacts.get(call) ?? localFacts)(argument);
  }

  function valueOnEntry(fn: FunctionNode, call: Call, index: number): ValueFacts {
    const value = passed(call, index);
    if (value) return value;
    const parameter = fn.params.at(index);
    return parameter?.type === "AssignmentPattern" ? localFacts(parameter.right) : UNKNOWN;
  }

  return { of, passed, valueOnEntry };
}

/** What Doctor can prove about a value in the program `evidence` was created from. */
function createFacts(
  evidence: LocalEvidence,
  isModule: () => boolean,
): (value: Node) => ValueFacts {
  const settled = new Map<Node, { result: ValueFacts; functions: Set<Node> }>();
  let unsettled = 0;
  /** The functions the current read uses as values. */
  let functions = new Set<Node>();

  /**
   * Reads the facts of `key` once, unless they depend on the bindings already being read. That
   * happens when the read meets one of them, or uses a function being called as a value: `f` is an
   * owned value outside a call to `f`, but unknown inside it.
   */
  function once(key: Node, seen: Set<Node>, read: () => ValueFacts): ValueFacts {
    const known = settled.get(key);
    if (known?.functions.isDisjointFrom(seen)) {
      for (const fn of known.functions) functions.add(fn);
      return known.result;
    }
    const outer = functions;
    const before = unsettled;
    functions = new Set();
    const result = read();
    if (unsettled === before) settled.set(key, { result, functions });
    for (const fn of functions) outer.add(fn);
    functions = outer;
    return result;
  }

  function alreadyReading(target: Binding, seen: Set<Node>): boolean {
    if (!seen.has(target.node)) return false;
    unsettled++;
    return true;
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
        return OWNED;
      case "CallExpression":
        return callFacts(node, seen);
      case "BinaryExpression":
        return DEFINED;
      case "UnaryExpression":
        return node.operator === "void" ? UNKNOWN : DEFINED;
      case "ConditionalExpression":
        return both(facts(node.consequent, seen), facts(node.alternate, seen));
      case "LogicalExpression": {
        const left = facts(node.left, seen);
        const right = facts(node.right, seen);
        // `a ?? b` and `a || b` are `b` whenever `a` is nullish or falsy, and `a` otherwise.
        if (node.operator !== "&&")
          return { ...right, owned: both(left, right).owned, truthy: false };
        // `a && b` is `a` itself when `a` is falsy, so only the value kinds of `b` could hold.
        return { ...both(left, right), owned: false, truthy: false };
      }
      case "Identifier":
        return identifierFacts(node, seen);
      default:
        return UNKNOWN;
    }
  }

  /** A call to a function of this file that returns an owned object on every path. */
  function callFacts(call: Call, seen: Set<Node>): ValueFacts {
    const callee = expression(call.callee, true);
    if (call.optional || call.arguments.some((argument) => argument.type === "SpreadElement"))
      return UNKNOWN;
    const target = callee.type === "Identifier" ? evidence.binding(callee) : null;
    if (!target || alreadyReading(target, seen)) return UNKNOWN;
    return once(target.node, seen, () => returnFacts(target, new Set(seen).add(target.node)));
  }

  function returnFacts(target: Binding, seen: Set<Node>): ValueFacts {
    const fn = localFunction(target);
    if (!fn || fn.async || fn.generator || !fn.body) return UNKNOWN;
    const results: Node[] = [];
    if (fn.body.type !== "BlockStatement") results.push(fn.body);
    else {
      const last = fn.body.body.at(-1);
      if (last?.type !== "ReturnStatement" && last?.type !== "ThrowStatement") return UNKNOWN;
      walk(fn.body, (node) => {
        if (node !== fn.body && isFunctionNode(node)) return false;
        if (node.type === "ReturnStatement") results.push(node.argument ?? node);
      });
    }
    const owned = results.length > 0 && results.every((node) => facts(node, seen).owned);
    return owned ? OWNED : UNKNOWN;
  }

  /** The function a never reassigned binding declares: `function f() {}` or `const f = () => {}`. */
  function localFunction(target: Binding) {
    if (target.kind === "ambiguous" || bindingWritten(evidence, target)) return undefined;
    if (target.kind === "other") {
      const declaration = evidence.parent(target.node);
      return declaration?.type === "FunctionDeclaration" && declaration.id === target.node
        ? declaration
        : undefined;
    }
    const init = target.kind === "const" ? expression(target.init, true) : undefined;
    return init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression"
      ? init
      : undefined;
  }

  function identifierFacts(reference: Identifier, seen: Set<Node>): ValueFacts {
    const target = evidence.binding(reference);
    if (!target || target.kind === "ambiguous" || alreadyReading(target, seen)) return UNKNOWN;
    if (bindingWritten(evidence, target)) return UNKNOWN;
    const { init } = target;
    if (!init) return UNKNOWN;
    const initFacts = () => once(init, seen, () => facts(init, new Set(seen).add(target.node)));
    if (target.kind === "parameter") return { ...UNKNOWN, notUndefined: initFacts().notUndefined };
    // `const` and `let` throw before their initializer runs, so a read never sees `undefined`
    // there. `var` is hoisted and does.
    if (target.kind !== "const" && target.kind !== "let") return UNKNOWN;
    if (canHaveUntrackedWrites(target.node, target.kind)) return UNKNOWN;
    if (init.end > reference.start) return UNKNOWN;
    if (isFunctionNode(expression(init, true))) functions.add(target.node);
    return { ...initFacts(), truthy: false };
  }

  function withOrigin(value: Node): ValueFacts {
    const result = facts(value);
    const inlineOrigin = originOf(expression(value, true));
    return inlineOrigin ? { ...result, inlineOrigin } : result;
  }

  function originOf(node: Node): ValueFacts["inlineOrigin"] {
    if (
      node.type === "ArrayExpression" ||
      (node.type === "ObjectExpression" &&
        node.properties.every((property) => {
          const key = propertyName(property);
          return key !== undefined && key !== "__proto__";
        })) ||
      (node.type === "Literal" && !("regex" in node))
    )
      return "literal";
    if (
      node.type !== "CallExpression" ||
      node.optional ||
      node.arguments.length !== 1 ||
      node.arguments[0].type === "SpreadElement"
    )
      return undefined;
    const callee = expression(node.callee, true);
    if (callee.type !== "MemberExpression" || callee.optional || memberName(callee) !== "parse")
      return undefined;
    const object = expression(callee.object, true);
    return object.type === "Identifier" &&
      object.name === "JSON" &&
      !evidence.binding(object) &&
      !evidence.propertyWritten("JSON", "parse")
      ? "decoded"
      : undefined;
  }
  function canHaveUntrackedWrites(identifier: Node, kind: "const" | "let"): boolean {
    const declarator = evidence.parent(identifier);
    const declaration = declarator && evidence.parent(declarator);
    const container = declaration && evidence.parent(declaration);
    return (
      container?.type === "ExportNamedDeclaration" ||
      (kind === "let" && container?.type === "Program" && !isModule())
    );
  }

  return withOrigin;
}

function both(left: ValueFacts, right: ValueFacts): ValueFacts {
  return {
    notUndefined: left.notUndefined && right.notUndefined,
    notNull: left.notNull && right.notNull,
    truthy: left.truthy && right.truthy,
    owned: left.owned && right.owned,
  };
}

export type ClosedCallerSet = Extract<CallerSet, { closed: true }>;

/** How a message names the calls of a closed set: "the one call to `f`" or "all 3 calls to `f`". */
export function callsTo(set: ClosedCallerSet): string {
  return set.calls.length === 1
    ? `the one call to \`${set.name}\``
    : `all ${set.calls.length} calls to \`${set.name}\``;
}

/** One finding of a Rule about the callers of a function: where, why, and the fix. */
export type CallerSetReport = (node: Node, why: string, fix: string) => void;

/** A Rule that reads the calls of the functions it `wanted`, whose callers Doctor can list. */
export interface CallerSetCheck {
  ruleId: string;
  /** Text a file must contain for the check to run, so most files skip it before parsing. */
  prefilter?: string;
  wanted(fn: FunctionNode): boolean;
  visit(
    fn: FunctionNode,
    set: ClosedCallerSet,
    sets: CallerSets,
    evidence: LocalEvidence,
    text: string,
    report: CallerSetReport,
  ): void;
}

/**
 * Calls `visit` for each function in `program` that `wanted` accepts and whose callers Doctor can
 * list. With `usageOf`, an export counts as closed when Doctor lists every importer; without it, an
 * export stays open.
 */
export function closedFunctions(
  program: NodeOf<"Program">,
  wanted: (fn: FunctionNode) => boolean,
  visit: (
    fn: FunctionNode,
    set: ClosedCallerSet,
    sets: CallerSets,
    evidence: LocalEvidence,
  ) => void,
  usageOf?: ExportedUsage,
): void {
  const candidates: FunctionNode[] = [];
  walk(program, (node) => {
    if (isFunctionNode(node) && node.body && wanted(node)) candidates.push(node);
  });
  if (candidates.length === 0) return;
  const evidence = createLocalEvidence(program, { unwrapWriteAssertions: true });
  const sets = createCallerSets(program, evidence, usageOf);
  for (const fn of candidates) {
    const set = sets.of(fn);
    if (set.closed) visit(fn, set, sets, evidence);
  }
}

/**
 * Runs `check` on the functions of `program` that no module exports. Vue SFC scripts are skipped:
 * the template calls their bindings, out of this AST.
 */
export function eachClosedFunction(
  ctx: RuleContext,
  program: NodeOf<"Program">,
  check: CallerSetCheck,
  report: CallerSetReport,
): void {
  if (ctx.file.isVueSfc || (check.prefilter && !ctx.file.text.includes(check.prefilter))) return;
  closedFunctions(
    program,
    (fn) => check.wanted(fn),
    (fn, set, sets, evidence) => check.visit(fn, set, sets, evidence, ctx.file.text, report),
  );
}
