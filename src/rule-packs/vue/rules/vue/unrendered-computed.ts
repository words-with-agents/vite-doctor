import type { SFCDescriptor } from "@vue/compiler-sfc";
import type { RuleContext } from "../../../../core/index.js";
import { renderTemplateReads } from "./template-reads.js";
import type { IndexedScript } from "./vue-api.js";
import {
  declaredVariables,
  isNode,
  parentOf,
  scopeNode,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";

/**
 * Whether the value of `const name = computed(...)` can reach a render: the script reads it where
 * the server can run, or the template of a `<script setup>` renders it. A computed that only event
 * handlers and client-only code read never runs while the server renders.
 */
export function computedReachesRender(
  ctx: RuleContext,
  script: IndexedScript,
  node: Node,
  declarator: NodeOf<"VariableDeclarator">,
): boolean {
  const variable = declaredVariables(script, declarator).find((item) =>
    item.identifiers.some((identifier) => scopeNode(identifier) === declarator.id),
  );
  const readInScript = variable?.references.some(
    (ref) =>
      ref.isRead() &&
      !ctx.helpers.isClientOnlyExecutionContext(
        originalNode(node, ref.identifier.range[0]),
        ctx.file.text,
      ),
  );
  return Boolean(
    readInScript ||
    (isInScriptSetup(ctx, node) &&
      declarator.id.type === "Identifier" &&
      renderTemplateReads(ctx).has(declarator.id.name)),
  );
}

export function isInScriptSetup(ctx: RuleContext, node: Node): boolean {
  // Boundary: the SFC handle types its descriptor `unknown`; it is the compiler-sfc descriptor.
  const block = (ctx.file.sfc?.descriptor as SFCDescriptor | undefined)?.scriptSetup;
  if (!ctx.file.isVueSfc || !block) return false;
  return node.start >= block.loc.start.offset && node.end <= block.loc.end.offset;
}

/** The identifier starting at `start` in the visitor AST that holds `node`. */
function originalNode(node: Node, start: number): Node | undefined {
  let root = node;
  for (let parent = parentOf(root); parent; parent = parentOf(root)) root = parent;
  function visit(current: unknown): Node | undefined {
    if (!isNode(current)) return undefined;
    if (current.type === "Identifier" && current.start === start) return current;
    for (const [key, value] of Object.entries(current)) {
      if (key === "parent") continue;
      for (const child of Array.isArray(value) ? value : [value]) {
        const found = visit(child);
        if (found) return found;
      }
    }
    return undefined;
  }
  return visit(root);
}
