import { dirname, resolve } from "pathe";
import {
  moduleExportName,
  parentOf,
  propertyKeyOrIndex,
  setParent,
  TYPE_AND_PARENS,
  unwrapExpression,
  walk,
  type Node,
  type NodeOf,
} from "../../../../../core/ast.js";
import { appAliases, sourcePath } from "../../../../../core/internal/nuxt-import-paths.js";
import { rootOf } from "../../../../../core/internal/request-values-bindings.js";
import {
  resolveLexicalBinding,
  staticMemberName,
} from "../../../../../core/internal/request-values.js";
import type { RuleContext } from "../../../../../core/index.js";
import { nearestFunctionOrProgram } from "../../../../../core/rule-authoring.js";
import { nuxtAliasBase } from "../app-source-directory.js";
import { readProjectModule } from "../composable-analysis/syntax.js";
import { isConstant } from "./values.js";
import { precedingWrites, type WriteOperation } from "./writes.js";

const STRING_METHODS = new Set([
  "concat",
  "toLowerCase",
  "toUpperCase",
  "trim",
  "trimEnd",
  "trimStart",
]);
const META_FLAGS = new Set(["browser", "client", "dev", "prerender", "prod", "server", "test"]);

export function isImportMetaMember(node: NodeOf<"MemberExpression">): boolean {
  return metaMemberKind(node) !== undefined;
}

function metaMemberKind(node: NodeOf<"MemberExpression">): StaticKind | undefined {
  const member = staticMemberName(node);
  if (!member) return;
  const object = unwrapExpression(node.object, TYPE_AND_PARENS);
  if (
    object.type === "MetaProperty" &&
    object.meta.name === "import" &&
    object.property.name === "meta"
  ) {
    if (META_FLAGS.has(member)) return "scalar";
    if (member === "url") return "string";
  }
  if (object.type !== "MemberExpression" || staticMemberName(object) !== "env") return;
  const meta = unwrapExpression(object.object, TYPE_AND_PARENS);
  if (meta.type !== "MetaProperty" || meta.meta.name !== "import" || meta.property.name !== "meta")
    return;
  if (["DEV", "PROD", "SSR"].includes(member)) return "scalar";
  if (["MODE", "BASE_URL"].includes(member)) return "string";
  if (member.startsWith("VITE_")) return "scalar";
}

type StaticKind = "string" | "scalar" | "regexp" | "data";

function isScalar(kind: StaticKind | undefined): boolean {
  return kind === "string" || kind === "scalar";
}

function isJsonData(kind: StaticKind | undefined): boolean {
  return isScalar(kind) || kind === "data";
}

function hasOrderedEvaluation(node: Node, scope: Node, reading: boolean): boolean {
  for (let parent = parentOf(node); parent && parent !== scope; parent = parentOf(parent)) {
    switch (parent.type) {
      case "PropertyDefinition":
      case "AccessorProperty":
        return false;
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
        if (reading) return false;
    }
  }
  return true;
}

function isLaterStatement(write: Node, read: Node, scope: Node): boolean {
  if (write.start < read.end || nearestFunctionOrProgram(write) !== scope) return false;
  for (
    let child = read, parent = parentOf(child);
    parent;
    child = parent, parent = parentOf(child)
  ) {
    if (
      (parent.type === "BlockStatement" || parent.type === "Program") &&
      child.end <= write.start &&
      write.end <= parent.end
    )
      return true;
    if (parent === scope) break;
  }
  return false;
}

export function createStaticSourceProof(
  ctx: RuleContext,
  writes: WeakMap<object, WriteOperation[]>,
) {
  const modulePaths = new WeakMap<Node, string>();
  const writtenValues = new WeakMap<
    Node,
    Map<Node, { write: WriteOperation; nested: boolean }[]>
  >();
  const nuxt = ctx.project.nuxt;
  const aliases = nuxt ? appAliases(nuxt) : [];
  let work = 0;

  function hasMemberWrite(value: Node, read: Node | undefined): boolean {
    const root = rootOf(value);
    let written = writtenValues.get(root);
    if (!written) {
      written = new Map();
      writtenValues.set(root, written);
      const byValue = written;
      for (const operation of precedingWrites(root, writes)) {
        const target =
          operation.type === "AssignmentExpression"
            ? operation.left
            : operation.type === "CallExpression"
              ? operation.callee
              : operation.argument;
        let receiver = unwrapExpression(target, TYPE_AND_PARENS);
        if (receiver.type !== "MemberExpression") continue;
        receiver = unwrapExpression(receiver.object, TYPE_AND_PARENS);
        const seen = new Set<Node>();
        let nested = false;
        const record = (node: Node) => {
          const entry = { write: operation, nested };
          const entries = byValue.get(node);
          if (entries) entries.push(entry);
          else byValue.set(node, [entry]);
        };
        while (!seen.has(receiver)) {
          seen.add(receiver);
          if (receiver.type === "MemberExpression") {
            nested = true;
            receiver = unwrapExpression(receiver.object, TYPE_AND_PARENS);
            continue;
          }
          record(receiver);
          const binding = resolveLexicalBinding(receiver);
          if (binding) record(binding);
          if (!isConstant(binding) || !binding.init) break;
          receiver = unwrapExpression(binding.init, TYPE_AND_PARENS);
        }
      }
    }
    const operations = written.get(value);
    if (!operations) return false;
    const scope = read && nearestFunctionOrProgram(read);
    if (!read || !scope || !hasOrderedEvaluation(read, scope, true)) return true;
    const freshLocal =
      (value.type === "ObjectExpression" || value.type === "ArrayExpression") &&
      nearestFunctionOrProgram(value) === scope;
    return operations.some(
      ({ write, nested }) =>
        !isLaterStatement(write, read, scope) ||
        !hasOrderedEvaluation(write, scope, false) ||
        (scope.type !== "Program" && (!freshLocal || nested)),
    );
  }

  const importedKind = (
    source: string,
    name: string,
    from: string,
    depth: number,
  ): StaticKind | undefined => {
    if (depth > 32 || ++work > 1024) return;
    const builtin = /^(~~?|@@?)\/(.*)$/.exec(source);
    const base = builtin ? nuxtAliasBase(ctx, from, builtin[1], nuxt) : undefined;
    const target = builtin
      ? base && resolve(base, builtin[2])
      : /^\.\.?\//.test(source)
        ? resolve(dirname(from), source)
        : sourcePath(source, aliases, ctx.project.root);
    const module = readProjectModule(ctx, target);
    if (!module) return;
    if (!modulePaths.has(module.program)) {
      modulePaths.set(module.program, module.path);
      walk(module.program, (node, parent) => {
        if (parent) setParent(node, parent);
      });
    }
    for (const statement of module.program.body) {
      if (statement.type === "ExportDefaultDeclaration" && name === "default")
        return kindOf(statement.declaration, depth + 1);
      if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") continue;
      if (
        statement.declaration?.type === "VariableDeclaration" &&
        statement.declaration.kind === "const"
      ) {
        const declaration = statement.declaration.declarations.find(
          ({ id }) => id.type === "Identifier" && id.name === name,
        );
        if (declaration) return kindOf(declaration.init, depth + 1);
      }
      for (const specifier of statement.specifiers) {
        if (specifier.exportKind === "type" || moduleExportName(specifier.exported) !== name)
          continue;
        return statement.source
          ? importedKind(
              statement.source.value,
              moduleExportName(specifier.local),
              module.path,
              depth + 1,
            )
          : kindOf(specifier.local, depth + 1);
      }
    }
    if (name === "default") return;
    for (const statement of module.program.body) {
      if (
        statement.type !== "ExportAllDeclaration" ||
        statement.exportKind === "type" ||
        statement.exported
      )
        continue;
      const kind = importedKind(statement.source.value, name, module.path, depth + 1);
      if (kind) return kind;
    }
  };

  function kindOf(
    input: Node | null | undefined,
    depth: number,
    read?: Node,
  ): StaticKind | undefined {
    if (!input || depth > 32 || ++work > 1024) return;
    const node = unwrapExpression(input, TYPE_AND_PARENS);
    const inspect = (part: Node | null | undefined) => kindOf(part, depth + 1, read);
    switch (node.type) {
      case "Literal":
        if ("regex" in node) return "regexp";
        if ("bigint" in node) return;
        return typeof node.value === "string" ? "string" : "scalar";
      case "Identifier": {
        const binding = resolveLexicalBinding(node);
        if (isConstant(binding)) return inspect(binding.init);
        const declaration = parentOf(binding);
        if (declaration?.type !== "ImportDeclaration" || declaration.importKind === "type") return;
        const name =
          binding?.type === "ImportDefaultSpecifier"
            ? "default"
            : binding?.type === "ImportSpecifier" && binding.importKind !== "type"
              ? moduleExportName(binding.imported)
              : undefined;
        if (name !== undefined) {
          const kind = importedKind(
            declaration.source.value,
            name,
            modulePaths.get(rootOf(node)) ?? ctx.file.path,
            depth + 1,
          );
          return kind === "data" && binding && hasMemberWrite(binding, read) ? undefined : kind;
        }
        return;
      }
      case "TemplateLiteral":
        return node.expressions.every((expression) => isScalar(inspect(expression)))
          ? "string"
          : undefined;
      case "BinaryExpression": {
        if (node.operator === "in" || node.operator === "instanceof") return;
        const left = inspect(node.left);
        const right = inspect(node.right);
        if (!isScalar(left) || !isScalar(right)) return;
        return node.operator === "+" && (left === "string" || right === "string")
          ? "string"
          : "scalar";
      }
      case "UnaryExpression":
        return ["!", "+", "-", "~"].includes(node.operator) && isScalar(inspect(node.argument))
          ? "scalar"
          : undefined;
      case "ConditionalExpression": {
        if (!isScalar(inspect(node.test))) return;
        const consequent = inspect(node.consequent);
        const alternate = inspect(node.alternate);
        if (consequent === alternate) return consequent;
        if (isScalar(consequent) && isScalar(alternate)) return "scalar";
        if (isJsonData(consequent) && isJsonData(alternate)) return "data";
        return;
      }
      case "MemberExpression":
        return metaMemberKind(node);
      case "ArrayExpression":
        return !hasMemberWrite(node, read) &&
          node.elements.every((item) => item === null || isJsonData(inspect(item)))
          ? "data"
          : undefined;
      case "ObjectExpression":
        return !hasMemberWrite(node, read) &&
          node.properties.every((property) => {
            if (property.type !== "Property" || property.kind !== "init" || property.method)
              return false;
            const name = propertyKeyOrIndex(property.key, property.computed, TYPE_AND_PARENS);
            return (
              name !== undefined &&
              name !== "__proto__" &&
              name !== "toJSON" &&
              isJsonData(inspect(property.value))
            );
          })
          ? "data"
          : undefined;
      case "CallExpression": {
        const callee = unwrapExpression(node.callee, TYPE_AND_PARENS);
        if (callee.type !== "MemberExpression") return;
        const method = staticMemberName(callee);
        if (!method) return;
        const receiver = unwrapExpression(callee.object, TYPE_AND_PARENS);
        if (
          method === "stringify" &&
          receiver.type === "Identifier" &&
          receiver.name === "JSON" &&
          !resolveLexicalBinding(receiver)
        ) {
          const args = node.arguments.map((argument) => kindOf(argument, depth + 1, node));
          if (
            args.length > 0 &&
            args.length <= 3 &&
            isJsonData(args[0]) &&
            args.slice(1).every(isScalar)
          )
            return "string";
          return;
        }
        if (inspect(receiver) !== "string") return;
        const args = node.arguments.map(inspect);
        if (method === "replace" || method === "replaceAll") {
          if (args.every((kind, index) => isScalar(kind) || (index === 0 && kind === "regexp")))
            return "string";
        } else if (STRING_METHODS.has(method) && args.every(isScalar)) {
          return "string";
        }
      }
    }
  }
  return (node: Node) => {
    work = 0;
    return kindOf(node, 0);
  };
}
