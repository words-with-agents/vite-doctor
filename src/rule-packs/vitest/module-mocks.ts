import {
  TYPE_PARENS_CHAIN,
  calleeName,
  importedName,
  staticString,
  unwrapExpression,
  walk,
  type Node,
  type NodeOf,
} from "../../core/ast.js";
import type { RuleContext } from "../../core/index.js";

type ModuleMockKind = "vi.mock" | "vi.doMock" | "mockNuxtImport";

export interface ModuleMock {
  call: NodeOf<"CallExpression">;
  kind: ModuleMockKind;
  /** The module specifier, or for `mockNuxtImport` the auto-imported name. Undefined when not a string literal. */
  target: string | undefined;
  /** The second argument, which is the mock's factory when the call has one. */
  factory: Node | undefined;
}

const VITEST_OBJECTS = new Set(["vi", "vitest"]);
const NUXT_TEST_UTILS = /^@nuxt\/test-utils(?:\/|$)/;

/**
 * Every `vi.mock`, `vitest.mock`, `vi.doMock` and Nuxt `mockNuxtImport` call in the file, in
 * source order. `vi` is read from the `vitest` import, or as the global when the project runs
 * Vitest with `globals`. A `vi` that the file declares itself is not Vitest's.
 */
export function findModuleMocks(ctx: RuleContext, program: NodeOf<"Program">): ModuleMock[] {
  const imports = importBindings(program);
  const mocks: ModuleMock[] = [];
  walk(program, (node) => {
    if (node.type !== "CallExpression") return;
    const kind = mockKind(ctx, imports, node);
    if (!kind) return;
    const [target, factory] = node.arguments;
    mocks.push({ call: node, kind, target: staticString(target, TYPE_PARENS_CHAIN), factory });
  });
  return mocks;
}

interface ImportBinding {
  source: string;
  imported: string;
}

function importBindings(program: NodeOf<"Program">): Map<string, ImportBinding> {
  const bindings = new Map<string, ImportBinding>();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") continue;
      bindings.set(specifier.local.name, {
        source: String(statement.source.value),
        imported: specifier.type === "ImportDefaultSpecifier" ? "default" : importedName(specifier),
      });
    }
  }
  return bindings;
}

function mockKind(
  ctx: RuleContext,
  imports: Map<string, ImportBinding>,
  call: NodeOf<"CallExpression">,
): ModuleMockKind | undefined {
  const callee = unwrapExpression(call.callee, TYPE_PARENS_CHAIN);
  if (callee.type === "Identifier") {
    const binding = imports.get(callee.name);
    return binding?.imported === "mockNuxtImport" && NUXT_TEST_UTILS.test(binding.source)
      ? "mockNuxtImport"
      : undefined;
  }
  const method = calleeName(call);
  if (method !== "mock" && method !== "doMock") return undefined;
  if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier") return undefined;
  const object = callee.object;
  const binding = imports.get(object.name);
  const isVitest = binding
    ? binding.source === "vitest" && VITEST_OBJECTS.has(binding.imported)
    : VITEST_OBJECTS.has(object.name) && !ctx.helpers.hasLocalBinding(object);
  if (!isVitest) return undefined;
  return method === "mock" ? "vi.mock" : "vi.doMock";
}
