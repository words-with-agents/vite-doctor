import {
  isFunctionNode,
  parentOf,
  TYPE_AND_PARENS,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../../../core/ast.js";
import { isValueReference } from "../../../../../core/internal/doctor-helpers/client-context.js";
import { rootOf } from "../../../../../core/internal/request-values-bindings.js";
import {
  resolveLexicalBinding,
  staticMemberName,
} from "../../../../../core/internal/request-values.js";
import { nearestFunctionOrProgram, walkScriptLocal } from "../../../../../core/rule-authoring.js";
import { calleeImportName } from "../module-scope-state.js";
import { isNuxtAppSource } from "../nuxt-app-binding.js";
import { reachingWrite, type HeadScriptState } from "./state.js";
import { isConstant } from "./values.js";
import { precedingWrites, type WriteOperation } from "./writes.js";

type ConfigPath = (string | undefined)[];
const functionUses = new WeakMap<Node, Map<Node, Node[]>>();

function contains(outer: Node, inner: Node): boolean {
  return outer.start <= inner.start && inner.end <= outer.end;
}

function callableUses(program: Node, binding: Node): readonly Node[] {
  let byBinding = functionUses.get(program);
  if (!byBinding) {
    byBinding = new Map();
    const uses = byBinding;
    walkScriptLocal(program, (node) => {
      if (node.type !== "Identifier") return;
      const parent = parentOf(node);
      const invoked =
        (parent?.type === "CallExpression" || parent?.type === "NewExpression") &&
        parent.callee === node;
      if (!invoked && !isValueReference(node)) return;
      const binding = resolveLexicalBinding(node);
      if (
        binding?.type !== "FunctionDeclaration" &&
        !(isConstant(binding) && binding.init && isFunctionNode(binding.init))
      )
        return;
      const use = invoked ? parent : node;
      const previous = uses.get(binding);
      if (previous) previous.push(use);
      else uses.set(binding, [use]);
    });
    functionUses.set(program, byBinding);
  }
  return byBinding.get(binding) ?? [];
}

export function createRuntimeConfigReadProof(
  state: HeadScriptState,
  cache: WeakMap<object, WriteOperation[]>,
) {
  const { ctx, call } = state;
  const program = rootOf(call);
  let writtenPaths: { write: WriteOperation; path: ConfigPath }[] | undefined;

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

  function readAfterWrite(
    write: Node,
    read: Node,
    deferred: boolean,
    registration: Node = call,
    seen = new Set<Node>(),
  ): boolean {
    const writer = nearestFunctionOrProgram(write);
    const setup = nearestFunctionOrProgram(registration);
    let readScope = nearestFunctionOrProgram(read);
    for (let depth = 0; readScope && readScope !== writer && depth < state.captures.size; depth++) {
      const capture = state.captures.get(readScope);
      if (!capture) break;
      readScope = nearestFunctionOrProgram(capture);
    }
    const reader =
      deferred && setup && readScope && readScope !== writer && contains(setup, readScope)
        ? setup
        : readScope;
    if (
      !reader ||
      reader.type === "Program" ||
      !contains(reader, registration) ||
      contains(reader, write)
    )
      return Boolean(reachingWrite(state, write, read, deferred, true, registration));

    if (seen.has(reader)) return false;
    seen.add(reader);
    const parent = parentOf(reader);
    const unknown = () => Boolean(writer && contains(writer, reader));
    const invokes = (use: Node) => {
      const atRegistration = reader === setup;
      return readAfterWrite(
        write,
        use,
        deferred && atRegistration,
        atRegistration ? use : registration,
        seen,
      );
    };
    try {
      if (
        (parent?.type === "CallExpression" || parent?.type === "NewExpression") &&
        parent.callee === reader
      )
        return invokes(parent);
      const binding =
        reader.type === "FunctionDeclaration" && parent?.type !== "ExportNamedDeclaration"
          ? reader
          : parent?.type === "VariableDeclarator" &&
              isConstant(parent) &&
              parentOf(parentOf(parent))?.type !== "ExportNamedDeclaration"
            ? parent
            : undefined;
      return binding
        ? callableUses(program, binding).some((use) =>
            use.type === "Identifier" ? unknown() : invokes(use),
          )
        : unknown();
    } finally {
      seen.delete(reader);
    }
  }

  function canReach(write: Node, read: Node, deferred: boolean, seen = new Set<Node>()): boolean {
    if (readAfterWrite(write, read, deferred)) return true;
    const owner = nearestFunctionOrProgram(write);
    if (
      !owner ||
      owner.type === "Program" ||
      seen.has(owner) ||
      state.captures.has(owner) ||
      contains(owner, read) ||
      contains(owner, call)
    )
      return false;
    seen.add(owner);
    const parent = parentOf(owner);
    if (parent?.type === "CallExpression" || parent?.type === "NewExpression")
      return canReach(parent, read, deferred, seen);
    if (owner.type === "FunctionDeclaration" && parent?.type !== "ExportNamedDeclaration")
      return callableUses(program, owner).some((use) => canReach(use, read, deferred, seen));
    if (parent?.type === "VariableDeclarator" && isConstant(parent))
      return callableUses(program, parent).some((use) => canReach(use, read, deferred, seen));
    return true;
  }

  function isDeferredRead(read: Node): boolean {
    if (state.at === call) return false;
    let scope = nearestFunctionOrProgram(read);
    for (let depth = 0; scope && depth < state.captures.size; depth++) {
      const capture = state.captures.get(scope);
      if (!capture) break;
      scope = nearestFunctionOrProgram(capture);
    }
    return Boolean(scope && !contains(scope, call));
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
      return written ? [{ write, path: written }] : [];
    });
    const deferred = isDeferredRead(node);
    return !writtenPaths.some(
      ({ write, path: written }) =>
        written
          .slice(0, path.length)
          .every((key, index) => key === undefined || key === path[index]) &&
        canReach(write, node, deferred),
    );
  };
}
