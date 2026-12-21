import {
  ruleReporter,
  createRule,
  type TemplateChildNode,
  type TemplateElementNode,
} from "../../../../core/index.js";
import { vueDiagnosticRegistry } from "../../diagnostics.js";
import {
  findTemplateDirective,
  TemplateNodeType,
  walkScriptLocal as walkEveryKey,
} from "../../../../core/rule-authoring.js";
import {
  isFunctionNode,
  parentOf,
  propertyIdentifier,
  type FunctionNode,
  type Node,
} from "../../../../core/ast.js";

export { createRule };

export const BROWSER_GLOBALS = new Set([
  "window",
  "document",
  "localStorage",
  "sessionStorage",
  "navigator",
]);

export const report = ruleReporter(vueDiagnosticRegistry);

export { namePattern } from "../../../../core/rule-authoring.js";

export function isAfterAwaitInWatcherCallback(node: Node): boolean {
  const callback = nearestFunctionAncestor(node);
  if (!callback || !isWatcherCallback(callback)) return false;
  let foundCleanup = false;
  let seenAwait = false;
  walkScriptLocal(callback.body ?? callback, (current) => {
    if (current === node) {
      foundCleanup = true;
      return;
    }
    if (
      !foundCleanup &&
      current.type === "AwaitExpression" &&
      nearestFunctionAncestor(current) === callback
    )
      seenAwait = true;
  });
  return seenAwait;
}

const WATCHERS = new Set(["watch", "watchEffect", "watchPostEffect", "watchSyncEffect"]);

function isWatcherCallback(functionNode: FunctionNode): boolean {
  const call = parentOf(functionNode);
  if (call?.type !== "CallExpression") return false;
  const { callee } = call;
  if (callee.type === "Identifier") return WATCHERS.has(callee.name);
  if (callee.type !== "MemberExpression") return false;
  const property = propertyIdentifier(callee);
  return property !== undefined && WATCHERS.has(property);
}

export function nearestFunctionAncestor(node: Node): FunctionNode | undefined {
  for (let current = parentOf(node); current; current = parentOf(current))
    if (isFunctionNode(current)) return current;
  return undefined;
}

/** Visits `node` and every node below it, following every own property rather than visitor keys. */
export function walkScriptLocal(node: Node, visit: (node: Node) => void): void {
  walkEveryKey(node, visit);
}

/** Whether Nuxt runs the file at `path` as Vue app code in the browser and on the server. */
export function isNuxtVueRuntimePath(path: string) {
  if (
    path.includes(".client.") ||
    /\.(md|mdc|markdown)$/.test(path) ||
    /^(content|server|app\/server|shared\/types|generated|app\/generated)\//.test(path)
  )
    return false;
  return /^(app\/)?(components|composables|layouts|middleware|pages|plugins|utils)\//.test(path);
}

export function isEmitListener(emits: ReadonlySet<string>, key: string): boolean {
  const handler = key.slice(2);
  const name = handler === "Once" ? handler : handler.replace(/Once$/, "");
  return (
    emits.has(name.charAt(0).toLowerCase() + name.slice(1)) ||
    emits.has(name.replace(/\B([A-Z])/g, "-$1").toLowerCase()) ||
    emits.has(name)
  );
}

const NON_INHERITING_ROOT_TAGS = new Set(["Teleport", "teleport", "Suspense", "suspense"]);
export const FORWARDING_ROOT_TAGS = new Set([
  "Transition",
  "transition",
  "KeepAlive",
  "keep-alive",
]);

/** The rendered elements that can receive fallthrough attrs, at most one per root branch. */
export function fallthroughRoots(children: TemplateChildNode[]) {
  const roots: { element: TemplateElementNode; confidence: "proven" | "heuristic-medium" }[] = [];
  let hasRoot = false;
  let expectsNextBranch = false;
  let hasLeadingComment = false;
  for (const child of children) {
    if (child.type === TemplateNodeType.COMMENT) {
      hasLeadingComment = true;
      continue;
    }
    if (child.type === TemplateNodeType.TEXT && !child.content.trim()) continue;
    if (child.type !== TemplateNodeType.ELEMENT) return [];
    const elseIf = findTemplateDirective(child, "else-if");
    const chained = Boolean(elseIf || findTemplateDirective(child, "else"));
    if (chained ? !expectsNextBranch : hasRoot) return [];
    hasRoot = true;
    expectsNextBranch = Boolean(elseIf || findTemplateDirective(child, "if"));
    const element = renderedElement(child, chained, chained && hasLeadingComment);
    hasLeadingComment = false;
    if (!element) continue;
    const confidence = fallthroughConfidence(element);
    if (confidence) roots.push({ element, confidence });
  }
  return roots;
}

function renderedElement(
  element: TemplateElementNode,
  chained: boolean,
  hasLeadingComment: boolean,
): TemplateElementNode | undefined {
  if (findTemplateDirective(element, "for")) return undefined;
  if (element.tagType === 0 || element.tagType === 1) return element;
  if (
    element.tagType !== 3 ||
    hasLeadingComment ||
    (!chained && !findTemplateDirective(element, "if"))
  )
    return undefined;
  const content = element.children.filter(
    (child) => !(child.type === TemplateNodeType.TEXT && !child.content.trim()),
  );
  const [only] = content;
  if (
    content.length !== 1 ||
    only.type !== TemplateNodeType.ELEMENT ||
    (only.tagType !== 0 && only.tagType !== 1) ||
    findTemplateDirective(only, "if") ||
    findTemplateDirective(only, "for")
  )
    return undefined;
  return only;
}

function fallthroughConfidence(element: TemplateElementNode) {
  if (element.tagType === 0 || FORWARDING_ROOT_TAGS.has(element.tag)) return "proven";
  if (NON_INHERITING_ROOT_TAGS.has(element.tag)) return undefined;
  if (element.tag !== "TransitionGroup" && element.tag !== "transition-group")
    return "heuristic-medium";
  const hasDynamicTag = element.props.some(
    (prop) =>
      prop.type === TemplateNodeType.DIRECTIVE &&
      prop.name === "bind" &&
      (!prop.arg?.isStatic || prop.arg.content === "tag"),
  );
  if (hasDynamicTag) return "heuristic-medium";
  const hasStaticTag = element.props.some(
    (prop) =>
      prop.type === TemplateNodeType.ATTRIBUTE && prop.name === "tag" && prop.value?.content,
  );
  return hasStaticTag ? "proven" : undefined;
}
