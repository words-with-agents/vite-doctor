import type { Node as ScriptNode } from "../../../core/ast.js";
import { scriptVisitorKeys } from "../../../core/internal/script-scope.js";

// The node shapes the upstream @shadcn/lint Rules read, spelled out locally. Script nodes are oxc's
// TS-ESTree nodes, which Doctor's runner gives `parent`, `loc`, and `range` like ESLint's parsers do.
// Template nodes follow vue-eslint-parser's shapes, built from `@vue/compiler-sfc`'s template AST.

export interface Position {
  /** 1-based. */
  line: number;
  /** 0-based. */
  column: number;
}
export interface SourceLocation {
  start: Position;
  end: Position;
}
export type Range = [number, number];

interface TemplateNodeBase {
  range: Range;
  loc: SourceLocation;
}

export interface VIdentifier extends TemplateNodeBase {
  type: "VIdentifier";
  parent: VAttribute | VDirectiveKey;
  name: string;
  rawName: string;
}
export interface VLiteral extends TemplateNodeBase {
  type: "VLiteral";
  parent: VAttribute;
  value: string;
}
export interface VText extends TemplateNodeBase {
  type: "VText";
  parent: VElement | VDocumentFragment;
  value: string;
}

export interface Variable {
  id: ScriptNode;
  kind: "v-for" | "scope";
  references: Reference[];
}
export interface Reference {
  id: ScriptNode & { type: "Identifier" };
  mode: "r" | "w" | "rw";
  variable: Variable | null;
  isValueReference?: boolean;
  isTypeReference?: boolean;
}

export interface VForExpression extends TemplateNodeBase {
  type: "VForExpression";
  parent: VExpressionContainer;
  left: Array<ScriptNode | null>;
  right: ScriptNode;
}
export interface VOnExpression extends TemplateNodeBase {
  type: "VOnExpression";
  parent: VExpressionContainer;
  body: ScriptNode[];
}
export interface VSlotScopeExpression extends TemplateNodeBase {
  type: "VSlotScopeExpression";
  parent: VExpressionContainer;
  params: ScriptNode[];
}
export interface VExpressionContainer extends TemplateNodeBase {
  type: "VExpressionContainer";
  parent: VElement | VDocumentFragment | VDirective | VDirectiveKey;
  expression: ScriptNode | VForExpression | VOnExpression | VSlotScopeExpression | null;
  references: Reference[];
}
export interface VDirectiveKey extends TemplateNodeBase {
  type: "VDirectiveKey";
  parent: VDirective;
  name: VIdentifier;
  argument: VExpressionContainer | VIdentifier | null;
  modifiers: VIdentifier[];
}
export interface VStartTag extends TemplateNodeBase {
  type: "VStartTag";
  parent: VElement;
  selfClosing: boolean;
  attributes: Array<VAttribute | VDirective>;
}
export interface VEndTag extends TemplateNodeBase {
  type: "VEndTag";
  parent: VElement;
}
export interface VAttribute extends TemplateNodeBase {
  type: "VAttribute";
  parent: VStartTag;
  directive: false;
  key: VIdentifier;
  value: VLiteral | null;
}
export interface VDirective extends TemplateNodeBase {
  type: "VAttribute";
  parent: VStartTag;
  directive: true;
  key: VDirectiveKey;
  value: VExpressionContainer | null;
}
export interface VElement extends TemplateNodeBase {
  type: "VElement";
  parent: VElement | VDocumentFragment;
  /** Lowercased, except for the camelCase names of SVG elements. */
  name: string;
  rawName: string;
  namespace: string;
  startTag: VStartTag;
  endTag: VEndTag | null;
  children: Array<VElement | VText | VExpressionContainer>;
  variables: Variable[];
}
export interface VDocumentFragment extends TemplateNodeBase {
  type: "VDocumentFragment";
  parent: null;
  children: Array<VElement | VText | VExpressionContainer>;
}

export type VNode =
  | VAttribute
  | VDirective
  | VDirectiveKey
  | VDocumentFragment
  | VElement
  | VEndTag
  | VExpressionContainer
  | VForExpression
  | VIdentifier
  | VLiteral
  | VOnExpression
  | VSlotScopeExpression
  | VStartTag
  | VText;

/** An oxc node as ESLint's parsers give it to a Rule: `parent` can be a template node. */
type LinkedScriptNode = ScriptNode extends infer N
  ? N extends unknown
    ? Omit<N, "parent"> & { parent: Node | null }
    : never
  : never;

/** A script or template node, as ESLint hands it to a Rule. */
export type Node = LinkedScriptNode | VNode;

/** Line and column of an offset, counting the line breaks ESLint does. */
export class LineTable {
  private readonly starts = [0];
  private last = 0;

  /** `base` is the length of a byte order mark that ESLint's text leaves out of line 1. */
  constructor(
    text: string,
    private readonly base = 0,
  ) {
    for (const match of text.matchAll(/\r\n|[\r\n\u2028\u2029]/g))
      this.starts.push(match.index + match[0].length);
  }

  positionAt(offset: number): Position {
    // Nodes come in source order, so most positions share the line of the one before.
    let low = this.last;
    if (offset < this.starts[low] || offset >= (this.starts[low + 1] ?? Infinity)) {
      low = 0;
      let high = this.starts.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (this.starts[middle] <= offset) low = middle;
        else high = middle - 1;
      }
      this.last = low;
    }
    const column = offset - this.starts[low];
    return { line: low + 1, column: low === 0 ? Math.max(column - this.base, 0) : column };
  }
}

const templateKeys: Record<string, readonly string[]> = {
  VAttribute: ["key", "value"],
  VDirectiveKey: ["name", "argument", "modifiers"],
  VDocumentFragment: ["children"],
  VElement: ["startTag", "children", "endTag"],
  VEndTag: [],
  VExpressionContainer: ["expression"],
  VForExpression: ["left", "right"],
  VIdentifier: [],
  VLiteral: [],
  VOnExpression: ["body"],
  VSlotScopeExpression: ["params"],
  VStartTag: ["attributes"],
  VText: [],
};
let visitorKeys: Readonly<Record<string, readonly string[] | undefined>> | undefined;

/** The child keys of every script and template node type, as ESLint's `sourceCode.visitorKeys`. */
export function lintVisitorKeys(): Readonly<Record<string, readonly string[] | undefined>> {
  return (visitorKeys ??= { ...scriptVisitorKeys(), ...templateKeys });
}
const notChildren = new Set(["parent", "loc", "range", "start", "end", "comments", "tokens"]);

export type Located = { type: string; [key: string]: unknown };

/** The child nodes of `node`, in the order ESLint visits them. */
export function childrenOf(object: object): Located[] {
  const node = object as Located;
  const keys =
    lintVisitorKeys()[node.type] ?? Object.keys(node).filter((key) => !notChildren.has(key));
  const children: Located[] = [];
  for (const key of keys) {
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) if (isLocated(item)) children.push(item);
    } else if (isLocated(value)) children.push(value);
  }
  return children;
}

function isLocated(value: unknown): value is Located {
  return (
    typeof value === "object" && value !== null && typeof Reflect.get(value, "type") === "string"
  );
}

/**
 * Gives `root` and everything below it what ESLint's parsers give their nodes: `parent`, and `loc`
 * from the `range` or `start` and `end` the node already has. Returns the nodes in the order ESLint
 * visits them.
 */
export function decorate(root: object, parent: Node | null, lines: LineTable): Located[] {
  const nodes: Located[] = [];
  const stack: Array<[object, Node | null]> = [[root, parent]];
  for (let entry = stack.pop(); entry; entry = stack.pop()) {
    const [object, owner] = entry;
    const node = object as Located;
    nodes.push(node);
    const range = (node["range"] as Range | undefined) ?? [
      node["start"] as number,
      node["end"] as number,
    ];
    node["parent"] = owner;
    node["range"] = range;
    node["loc"] = { start: lines.positionAt(range[0]), end: lines.positionAt(range[1]) };
    const children = childrenOf(node);
    for (let index = children.length - 1; index >= 0; index--)
      stack.push([children[index], node as unknown as Node]);
  }
  return nodes;
}

/** Moves `root` and everything below it to other offsets, as ESLint's Vue parser does for the code it extracts. */
export function shiftOffsets(root: object, offsetOf: (offset: number) => number): void {
  const seen = new Set<object>();
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (seen.has(node)) continue;
    seen.add(node);
    const record = node as Located;
    const start = offsetOf(record["start"] as number);
    const end = offsetOf(record["end"] as number);
    record["start"] = start;
    record["end"] = end;
    record["range"] = [start, end];
    stack.push(...childrenOf(node));
  }
}
