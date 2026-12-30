import { expect, test } from "vite-plus/test";
import {
  type GuardContext,
  isClientOnlyExecutionContext,
} from "../../src/core/internal/doctor-helpers/guard-context.ts";
import { returnsDefinedOnServer } from "../../src/core/internal/doctor-helpers/server-values.ts";
import { parseScript } from "../../src/core/internal/script.ts";
import { runVisitor } from "../../src/core/internal/rule-runner.ts";
import { type FunctionNode, type Node } from "../../src/core/ast.ts";

async function visit(source: string) {
  const probes: Node[] = [];
  const functions: FunctionNode[] = [];
  await runVisitor(
    {
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "probe") probes.push(node);
      },
      ArrowFunctionExpression(node) {
        functions.push(node);
      },
    },
    {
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
    },
  );
  return { probes, functions };
}

async function clientOnly(source: string, context: Omit<GuardContext, "source"> = {}) {
  const { probes } = await visit(source);
  return probes.map((node) => isClientOnlyExecutionContext(node, { source, ...context }));
}

/** Each value reads the two before it, so the number of paths doubles every other value. */
function sharedValues(length: number, value: (index: number, a: string, b: string) => string) {
  return Array.from(
    { length },
    (_, index) =>
      `const v${index + 1} = ${value(index, `v${index}`, `v${Math.max(0, index - 1)}`)};`,
  ).join("\n");
}

test("a guard reads each value once however many guards share it", async () => {
  const length = 24;
  const reads: unknown[] = [];
  const source = `const v0 = false;\n${sharedValues(length, (index, a, b) => `flags.f${index} ? ${a} : ${b}`)}\nif (v${length}) probe();`;
  const emptyOnServer = (node: unknown) => {
    reads.push(node);
    return false;
  };

  expect(await clientOnly(source, { emptyOnServer })).toEqual([true]);
  expect(reads.length).toBeGreaterThan(0);
  expect(new Set(reads).size).toBe(reads.length);
});

test("deeply shared values keep their answer", async () => {
  const guard = (start: string) =>
    clientOnly(
      `const v0 = ${start};\n${sharedValues(200, (_, a, b) => `${a} && ${b}`)}\nif (v200) probe();`,
    );

  expect(await guard("import.meta.client")).toEqual([true]);
  expect(await guard("true")).toEqual([false]);

  const source = `const v0 = "a";\n${sharedValues(200, (_, a, b) => `flag ? ${a} : ${b}`)}\nconst read = () => v200;`;
  const { functions } = await visit(source);
  expect(functions.map((node) => returnsDefinedOnServer(node, source))).toEqual([true]);
});

test("an answer cut short by a cycle is not reused where the cycle is entered elsewhere", async () => {
  // Reading `a` first meets `b` while `a` is still open, where `b` cannot be shown empty.
  const source = `
    const a = b && false;
    const b = a || false;
    const c = (a || true) && b;
    if (c) probe();
  `;
  expect(await clientOnly(source)).toEqual([true]);
});

test("availability checks count only after the initial render", async () => {
  const source = `
    const available = typeof window !== "undefined";
    const either = available || available;
    if (either) probe();
  `;
  expect(await clientOnly(source)).toEqual([true]);
  expect(await clientOnly(source, { initialRender: true })).toEqual([false]);
});

test("early returns in shared computed guards read each member once", async () => {
  const source = `
    import { computed } from "vue";
    const v0 = computed(() => true);
    ${sharedValues(
      8,
      (_, a, b) => `computed(() => {
      if (!${a}.value) return false;
      if (!${b}.value) return false;
      return true;
    })`,
    )}
    if (v8.value) probe();
  `;
  const reads: unknown[] = [];
  const emptyOnServer = (node: unknown) => {
    reads.push(node);
    return false;
  };
  expect(await clientOnly(source, { emptyOnServer })).toEqual([false]);
  expect(reads).toHaveLength(17);
  expect(new Set(reads).size).toBe(reads.length);
});

test("logical guard fallback reuses false answers", async () => {
  let reads = 0;
  const source = "const shared = flags.enabled; if (shared && shared) probe();";
  const emptyOnServer = () => {
    reads++;
    return false;
  };
  expect(await clientOnly(source, { emptyOnServer })).toEqual([false]);
  expect(reads).toBe(1);
});
