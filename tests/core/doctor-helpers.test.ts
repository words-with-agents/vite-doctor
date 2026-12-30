import { expect, test } from "vite-plus/test";
import type { ScriptAstNodeOf, SourceFileHandle } from "../../src/core/primitives.ts";
import { parentOf } from "../../src/core/ast.ts";
import { createHelpers } from "../../src/core/internal/doctor-helpers/index.ts";
import { parseScript } from "../../src/core/internal/script.ts";
import { runVisitor } from "../../src/core/internal/rule-runner.ts";

function sourceFile(source: string): SourceFileHandle {
  return {
    path: "/fixture.ts",
    relativePath: "fixture.ts",
    sourceKind: "app",
    text: source,
    hash: "fixture",
    isVueSfc: false,
    scriptAst: parseScript("fixture.ts", source),
    templateAst: null,
    project: {
      root: "/",
      framework: "vite",
      ssr: false,
      vueVersion: "3.5.0",
      isMonorepo: false,
    },
    matches: () => true,
    inAppDir: () => false,
    isModuleSource: () => false,
  };
}

test("client execution context stays stable across repeated helper calls", async () => {
  const source = "onMounted(() => window.alert('ready')); window.alert('setup');";
  const file = sourceFile(source);
  const calls: unknown[] = [];
  await runVisitor(
    {
      CallExpression(node) {
        calls.push(node);
      },
    },
    file,
  );

  const helpers = createHelpers();
  const results = calls.map((node) =>
    Array.from({ length: 8 }, () => helpers.isClientOnlyExecutionContext(node, source)),
  );

  expect(results).toEqual([
    [false, false, false, false, false, false, false, false],
    [true, true, true, true, true, true, true, true],
    [false, false, false, false, false, false, false, false],
  ]);
});

test("parent-chain memoization observes a changed direct parent", async () => {
  const source = "onMounted(() => window.alert('ready'));";
  const file = sourceFile(source);
  let target: ScriptAstNodeOf<"CallExpression"> | undefined;
  await runVisitor(
    {
      CallExpression(node) {
        if (String(node.callee.type).endsWith("MemberExpression")) target = node;
      },
    },
    file,
  );

  const helpers = createHelpers();
  if (!target) throw new Error("Expected the nested member call.");
  expect(helpers.isClientOnlyExecutionContext(target, source)).toBe(true);
  Object.defineProperty(target, "__doctorParent", {
    value: { type: "Program" },
    configurable: true,
  });
  expect(helpers.isClientOnlyExecutionContext(target, source)).toBe(false);
});

async function identifiersNamed(source: string, names: string[]) {
  const found: ScriptAstNodeOf<"Identifier">[] = [];
  await runVisitor(
    {
      Identifier(node) {
        if (names.includes(node.name)) found.push(node);
      },
    },
    sourceFile(source),
  );
  return found;
}

test("local bindings cover every pattern shape a scope declares", async () => {
  const source = [
    "const { a, b: [c], ...d } = x;",
    "function f({ e = 1 }, ...g) { try {} catch ({ h }) { use(a, c, d, e, g, h, i, j, k, l) } }",
    "for (const [i] of y) i;",
    "{ var j; }",
    "class K { constructor(private k: number) { k; } }",
    "use(l, (window as Window), document!, globalThis satisfies object);",
  ].join("\n");
  const helpers = createHelpers();
  const ids = await identifiersNamed(source, [
    "a",
    "c",
    "d",
    "e",
    "g",
    "h",
    "i",
    "j",
    "k",
    "l",
    "window",
    "document",
  ]);
  expect(ids.map((id) => `${id.name}@${id.start}:${helpers.hasLocalBinding(id)}`)).toEqual([
    "a@8:true",
    "a@8:true",
    "c@15:true",
    "d@22:true",
    "e@44:true",
    "e@44:true",
    "g@56:true",
    "h@77:true",
    "h@77:true",
    "a@88:true",
    "c@91:true",
    "d@94:true",
    "e@97:true",
    "g@100:true",
    "h@103:true",
    "i@106:false",
    "j@109:true",
    "k@112:false",
    "l@115:false",
    "i@134:true",
    "i@143:true",
    "j@152:true",
    "k@187:true",
    "k@200:true",
    "l@211:false",
    "window@215:false",
    "document@234:false",
  ]);
});

test("client-only callers are found through calls, values and shorthand properties", async () => {
  const source = [
    "function load() { window.a; }",
    "onMounted(load);",
    "function open() { window.b; }",
    "onMounted(() => (open as () => void)());",
    "function share() { window.c; }",
    "const api = { share };",
    "function both() { window.d; }",
    "onMounted(both); both();",
    "export function useThing() { function inner() { window.e; } return { inner }; }",
  ].join("\n");
  const helpers = createHelpers();
  const windows = await identifiersNamed(source, ["window"]);
  expect(
    windows.map((id) => helpers.isClientOnlyExecutionContext(id, source, { vueSfc: false })),
  ).toEqual([true, true, false, false, true]);
});

test("a chain of callers is followed once per function", async () => {
  const chain = (depth: number, call: (name: string) => string) =>
    [
      "function f0() { window.a; }",
      ...Array.from({ length: depth }, (_, i) => `function f${i + 1}() { ${call(`f${i}`)}; }`),
      `f${depth}();`,
    ].join("\n");
  const visits = async (source: string, clientOnly: boolean) => {
    const [id] = await identifiersNamed(source, ["window"]);
    let program = id as object;
    for (let parent = parentOf(id); parent; parent = parentOf(parent)) program = parent;
    const body = Reflect.get(program, "body");
    let reads = 0;
    Object.defineProperty(program, "body", {
      configurable: true,
      enumerable: true,
      get: () => (reads++, body),
    });
    expect(createHelpers().isClientOnlyExecutionContext(id, source)).toBe(clientOnly);
    return reads;
  };
  for (const call of [
    (name: string) => `${name}()`,
    (name: string) => `setTimeout(${name})`,
    (name: string) => `setTimeout(() => ${name}())`,
  ]) {
    const short = await visits(chain(5, call), false);
    expect(short).toBeGreaterThan(0);
    expect(await visits(chain(10, call), false)).toBeLessThanOrEqual(short * 2);
  }
  const methods = (depth: number) =>
    [
      'import { defineComponent } from "vue";',
      "export default defineComponent({ methods: { f0() { window.a; },",
      ...Array.from({ length: depth }, (_, i) => `f${i + 1}() { this.f${i}(); },`),
      `}, mounted() { this.f${depth}(); } });`,
    ].join("\n");
  const short = await visits(methods(5), true);
  expect(short).toBeGreaterThan(0);
  expect(await visits(methods(10), true)).toBeLessThanOrEqual(short * 2);
});

test("caller chains keep setters, cycles, nested functions and mixed callers apart", async () => {
  const source = [
    'import { computed, onMounted } from "vue";',
    "function a() { window.a; }",
    "const model = computed({ get: () => 1, set: () => a() });",
    "onMounted(() => { model.value = 2; });",
    "function b() { window.b; }",
    "const shared = computed({ get: () => 1, set: () => b() });",
    "shared.value = 2;",
    "function c() { window.c; d(); }",
    "function d() { c(); }",
    "onMounted(d);",
    "function e() { window.e; f(); }",
    "function f() { e(); }",
    "f();",
    "function g() { window.g; }",
    "function outer() { function inner() { g(); } inner(); }",
    "onMounted(outer);",
    "function h() { window.h; }",
    "function viaClient() { h(); }",
    "function viaServer() { h(); }",
    "onMounted(viaClient); viaServer();",
  ].join("\n");
  const helpers = createHelpers();
  const windows = await identifiersNamed(source, ["window"]);
  expect(
    windows.map((id) => helpers.isClientOnlyExecutionContext(id, source, { vueSfc: false })),
  ).toEqual([true, false, true, false, true, false]);
});

test("callee and node names cover member chains, literals and a bare callee object", async () => {
  const source =
    'a(); a.b.c(); a["b"](); a[0](); (a as A).b(); a?.b(); this.x(); f()(); new N(); const v = a.b;';
  const helpers = createHelpers();
  const names: unknown[] = [];
  await runVisitor(
    {
      CallExpression(node) {
        names.push([
          helpers.getCalleeName(node),
          helpers.isCall(node, "a.b"),
          helpers.getNodeName(node.callee),
        ]);
      },
      NewExpression(node) {
        names.push([helpers.getCalleeName(node), helpers.isCall(node), helpers.getNodeName(node)]);
      },
      VariableDeclarator(node) {
        names.push([helpers.getCalleeName({ callee: node.init }), helpers.getNodeName(node.id)]);
      },
    },
    sourceFile(source),
  );
  expect(names).toEqual([
    ["a", false, "a"],
    ["a.b.c", false, "a.b.c"],
    ["a.b", true, "a.b"],
    ["a.0", false, "a.0"],
    ["b", false, "b"],
    ["a.b", true, "a.b"],
    ["x", false, "x"],
    [null, false, null],
    ["f", false, "f"],
    ["N", false, null],
    ["a.b", "v"],
  ]);
});
