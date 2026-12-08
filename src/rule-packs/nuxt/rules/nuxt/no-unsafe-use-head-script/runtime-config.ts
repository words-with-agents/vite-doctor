import {
  TYPE_AND_PARENS,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../../../core/ast.js";
import { rootOf } from "../../../../../core/internal/request-values-bindings.js";
import {
  resolveLexicalBinding,
  staticMemberName,
} from "../../../../../core/internal/request-values.js";
import type { RuleContext } from "../../../../../core/index.js";
import { calleeImportName } from "../module-scope-state.js";
import { isNuxtAppSource } from "../nuxt-app-binding.js";
import { isConstant } from "./values.js";
import { precedingWrites, type WriteOperation } from "./writes.js";

type ConfigPath = (string | undefined)[];

export function createRuntimeConfigReadProof(
  ctx: RuleContext,
  call: NodeOf<"CallExpression">,
  cache: WeakMap<object, WriteOperation[]>,
) {
  const program = rootOf(call);
  let writtenPaths: ConfigPath[] | undefined;

  function configPath(input: Node): ConfigPath | undefined {
    const path: ConfigPath = [];
    const seen = new Set<Node>();
    let node = unwrapExpression(input, TYPE_AND_PARENS);
    while (!seen.has(node)) {
      seen.add(node);
      if (node.type === "MemberExpression") {
        path.unshift(staticMemberName(node));
        node = unwrapExpression(node.object, TYPE_AND_PARENS);
      } else if (node.type === "Identifier") {
        const binding = resolveLexicalBinding(node);
        if (!isConstant(binding) || !binding.init) return;
        node = unwrapExpression(binding.init, TYPE_AND_PARENS);
      } else {
        if (
          node.type === "CallExpression" &&
          calleeImportName(ctx, unwrapExpression(node.callee, TYPE_AND_PARENS), (source) =>
            isNuxtAppSource(source, "nuxt"),
          ) === "useRuntimeConfig"
        )
          return path;
        return;
      }
    }
  }

  return (node: NodeOf<"MemberExpression">): boolean => {
    if (rootOf(node) !== program) return false;
    const path = configPath(node);
    if (!path || path.includes(undefined)) return false;
    writtenPaths ??= precedingWrites(call, cache).flatMap((write) => {
      const target = unwrapExpression(
        write.type === "AssignmentExpression"
          ? write.left
          : write.type === "CallExpression"
            ? write.callee
            : write.argument,
        TYPE_AND_PARENS,
      );
      if (target.type !== "MemberExpression") return [];
      const written = configPath(write.type === "CallExpression" ? target.object : target);
      return written ? [written] : [];
    });
    return !writtenPaths.some((written) =>
      written.slice(0, path.length).every((key, index) => key === undefined || key === path[index]),
    );
  };
}
