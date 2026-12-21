import { createHash } from "node:crypto";
import { isFunctionNode, isNode, walk, type FunctionNode, type Node } from "../ast.js";
import type { FileMetrics } from "../primitives.js";
import type { ScriptProgram } from "../syntax-types.js";
import { lineColumnAt } from "./line-index.js";

/**
 * Counts one file's script. `any` counts every `any` type keyword, assertions count `as` and
 * angle-bracket casts but not `as const`, and a constant catch holds a `return` of a literal,
 * `undefined`, an empty array or an empty object.
 */
export function collectFileMetrics(program: ScriptProgram, text: string): FileMetrics {
  let any = 0;
  let assertions = 0;
  let nonNull = 0;
  let constantCatches = 0;
  const bodyHashes: string[] = [];
  let longestFunction: FileMetrics["longestFunction"];

  walk(program, (node, parent) => {
    switch (node.type) {
      case "TSAnyKeyword":
        any++;
        break;
      case "TSAsExpression":
        if (!(
          node.typeAnnotation.type === "TSTypeReference" &&
          node.typeAnnotation.typeName.type === "Identifier" &&
          node.typeAnnotation.typeName.name === "const"
        ))
          assertions++;
        break;
      case "TSTypeAssertion":
        assertions++;
        break;
      case "TSNonNullExpression":
        nonNull++;
        break;
      case "CatchClause":
        if (returnsConstant(node.body)) constantCatches++;
        break;
    }
    if (!isFunctionNode(node) || !node.body) return;
    const anchor =
      parent?.type === "MethodDefinition" ||
      (parent?.type === "Property" && (parent.method || parent.kind !== "init"))
        ? parent
        : node;
    const startLine = lineColumnAt(text, anchor.start).line;
    const lines = lineColumnAt(text, node.end).line - startLine + 1;
    if (!longestFunction || lines > longestFunction.lines)
      longestFunction = { lines, line: startLine, name: functionName(node, parent) };
    if (isNamedDefinition(node, parent)) bodyHashes.push(bodyHash(node.body));
  });

  return {
    ...(any && { any }),
    ...(assertions && { assertions }),
    ...(nonNull && { nonNull }),
    ...(constantCatches && { constantCatches }),
    ...(longestFunction && { longestFunction }),
    ...(bodyHashes.length && { bodyHashes }),
  };
}

function returnsConstant(block: Node): boolean {
  let found = false;
  walk(block, (node) => {
    if (found || isFunctionNode(node)) return false;
    if (node.type === "ReturnStatement" && node.argument && isConstant(node.argument)) found = true;
  });
  return found;
}

function isConstant(node: Node): boolean {
  switch (node.type) {
    case "Literal":
      return true;
    case "Identifier":
      return node.name === "undefined";
    case "TemplateLiteral":
      return node.expressions.length === 0;
    case "ArrayExpression":
      return node.elements.length === 0;
    case "ObjectExpression":
      return node.properties.length === 0;
    case "UnaryExpression":
      return (node.operator === "-" || node.operator === "+") && node.argument.type === "Literal";
    default:
      return false;
  }
}

function isNamedDefinition(node: FunctionNode, parent: Node | undefined): boolean {
  return (
    (node.type === "FunctionDeclaration" && node.id !== null) ||
    (parent?.type === "VariableDeclarator" && parent.id.type === "Identifier")
  );
}

function functionName(node: FunctionNode, parent: Node | undefined): string {
  if (node.type !== "ArrowFunctionExpression" && node.id) return node.id.name;
  switch (parent?.type) {
    case "VariableDeclarator":
      return parent.id.type === "Identifier" ? parent.id.name : "<anonymous>";
    case "MethodDefinition":
    case "PropertyDefinition":
    case "Property":
      return keyName(parent.key);
    case "AssignmentExpression":
      return parent.left.type === "MemberExpression"
        ? keyName(parent.left.property)
        : "<anonymous>";
    default:
      return "<anonymous>";
  }
}

function keyName(key: Node): string {
  if (key.type === "Identifier") return key.name;
  if (key.type === "Literal") return String(key.value);
  if (key.type === "PrivateIdentifier") return `#${key.name}`;
  return "<computed>";
}

const encodedObjectKeys = new Map<string, string>();

function isPlainJsonString(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x22 || code === 0x5c || (code >= 0xd800 && code <= 0xdfff)) {
      return false;
    }
  }
  return true;
}

function encodeObjectKey(key: string): string {
  let encoded = encodedObjectKeys.get(key);
  if (encoded === undefined) {
    encoded = isPlainJsonString(key) ? `string:"${key}";` : `string:${JSON.stringify(key)};`;
    encodedObjectKeys.set(key, encoded);
  }
  return encoded;
}

function encodePrimitive(value: unknown): string {
  if (value === null) return "object:null;";
  switch (typeof value) {
    case "string":
      return isPlainJsonString(value) ? `string:"${value}";` : `string:${JSON.stringify(value)};`;
    case "boolean":
      return value ? "boolean:true;" : "boolean:false;";
    case "number":
      return Number.isFinite(value) ? `number:${value};` : "number:null;";
    case "undefined":
      return "undefined:undefined;";
    case "bigint":
      return `bigint:"${value}";`;
    default:
      return `${typeof value}:${JSON.stringify(value)};`;
  }
}

const HASH_FLUSH_CHARS = 32768;

function bodyHash(body: Node): string {
  const hash = createHash("sha256");
  let buffer = "";
  const pending: unknown[] = [body];
  const isKey: boolean[] = [false];
  while (pending.length > 0) {
    if (buffer.length >= HASH_FLUSH_CHARS) {
      hash.update(buffer);
      buffer = "";
    }
    const value = pending.pop();
    if (isKey.pop()) {
      buffer += encodeObjectKey(value as string);
      continue;
    }
    if (value === null || typeof value !== "object") {
      buffer += encodePrimitive(value);
      continue;
    }
    if (Array.isArray(value)) {
      buffer += `array:${value.length};`;
      for (let i = value.length - 1; i >= 0; i--) {
        pending.push(value[i]);
        isKey.push(false);
      }
      continue;
    }
    const keys = Object.keys(value);
    const node = isNode(value);
    const record = value as Record<string, unknown>;
    let count = 0;
    for (let i = keys.length - 1; i >= 0; i--) {
      const key = keys[i];
      if (node && (key === "start" || key === "end" || key === "loc" || key === "range")) continue;
      pending.push(record[key], key);
      isKey.push(false, true);
      count++;
    }
    buffer += `object:${count};`;
  }
  return hash.update(buffer).digest("hex");
}
