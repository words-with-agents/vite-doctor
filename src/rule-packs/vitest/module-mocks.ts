import {
  TYPE_PARENS_CHAIN,
  memberName,
  propertyKey,
  staticString,
  unwrapExpression,
  walk,
  type Node,
  type NodeOf,
} from "../../core/ast.js";
import type { RuleContext } from "../../core/index.js";
import { namedImportSource } from "../../core/internal/doctor-helpers/framework-calls.js";

type ModuleMockKind = "vi.mock" | "vi.doMock" | "mockNuxtImport";

export interface ModuleMock {
  call: NodeOf<"CallExpression">;
  kind: ModuleMockKind;
  /** The static module specifier (possibly from import()), or the Nuxt auto-import name. */
  target: string | undefined;
  /** The second argument, which may be a factory or Vitest mock options. */
  factory: Node | undefined;
  spyOnly: boolean;
}

const VITEST_OBJECTS = new Set(["vi", "vitest"]);
const NUXT_TEST_UTILS = /^@nuxt\/test-utils(?:\/|$)/;

/**
 * Every `vi.mock`, `vitest.mock`, `vi.doMock` and Nuxt `mockNuxtImport` call in the file, in
 * source order. `vi` is read from the `vitest` import, or as the global when the project runs
 * Vitest with `globals`. A `vi` that the file declares itself is not Vitest's.
 */
export function findModuleMocks(ctx: RuleContext, program: NodeOf<"Program">): ModuleMock[] {
  const mocks: ModuleMock[] = [];
  walk(program, (node) => {
    if (node.type !== "CallExpression") return;
    const argument = unwrapExpression(node.arguments.at(0), TYPE_PARENS_CHAIN);
    const kind = mockKind(ctx, node, argument?.type === "ImportExpression");
    if (!kind) return;
    const factory = node.arguments.at(1);
    const specifier =
      kind !== "mockNuxtImport" && argument?.type === "ImportExpression"
        ? argument.source
        : argument;
    mocks.push({
      call: node,
      kind,
      target: staticString(specifier, TYPE_PARENS_CHAIN),
      factory,
      spyOnly: kind !== "mockNuxtImport" && isSpyOnly(factory),
    });
  });
  return mocks;
}

function isSpyOnly(options: Node | undefined): boolean {
  const object = unwrapExpression(options, TYPE_PARENS_CHAIN);
  if (object?.type !== "ObjectExpression") return false;
  for (let index = object.properties.length - 1; index >= 0; index--) {
    const property = object.properties[index];
    if (property.type === "SpreadElement") return false;
    const key = propertyKey(property.key, property.computed, TYPE_PARENS_CHAIN);
    if (property.computed && key === undefined) return false;
    if (key !== "spy") continue;
    const value = unwrapExpression(property.value, TYPE_PARENS_CHAIN);
    return property.kind === "init" && value.type === "Literal" && value.value === true;
  }
  return false;
}

function mockKind(
  ctx: RuleContext,
  call: NodeOf<"CallExpression">,
  needsImportRewrite: boolean,
): ModuleMockKind | undefined {
  const callee = unwrapExpression(call.callee, TYPE_PARENS_CHAIN);
  if (callee.type === "Identifier") {
    const source = namedImportSource(callee, "mockNuxtImport");
    return source && NUXT_TEST_UTILS.test(source) ? "mockNuxtImport" : undefined;
  }
  if (callee.type !== "MemberExpression") return undefined;
  const method = memberName(callee, TYPE_PARENS_CHAIN);
  if (method !== "mock" && method !== "doMock") return undefined;
  const receiver = unwrapExpression(callee.object, TYPE_PARENS_CHAIN);
  if (
    needsImportRewrite &&
    (callee.computed || receiver.type !== "Identifier" || !VITEST_OBJECTS.has(receiver.name))
  ) {
    return undefined;
  }
  if (!isVitestObject(ctx, receiver)) return undefined;
  return method === "mock" ? "vi.mock" : "vi.doMock";
}

function isVitestObject(ctx: RuleContext, object: Node): boolean {
  if (object.type === "MemberExpression") {
    const name = memberName(object, TYPE_PARENS_CHAIN);
    const namespace = unwrapExpression(object.object, TYPE_PARENS_CHAIN);
    return (
      !!name && VITEST_OBJECTS.has(name) && namedImportSource(namespace, name, true) === "vitest"
    );
  }
  if (object.type !== "Identifier") return false;
  if (!ctx.helpers.hasLocalBinding(object)) return VITEST_OBJECTS.has(object.name);
  return (
    namedImportSource(object, "vi") === "vitest" || namedImportSource(object, "vitest") === "vitest"
  );
}
