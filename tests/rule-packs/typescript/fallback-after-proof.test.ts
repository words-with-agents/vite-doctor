import { parseSync } from "oxc-parser";
import { expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.js";
import {
  noFallbackAfterProof,
  typescriptRulePack,
} from "../../../src/rule-packs/typescript/index.js";
import { getRuleDocuments, getDiagnosticDocuments } from "../../../docs/rules/source.js";

const parameters =
  "node: any, other: any, call: any, options: any, program: any, request: any, accounts: any";
const wrap = (source: string) => `export function check(${parameters}) {\n${source}\n}`;

const cases: [string, string, number][] = [
  [
    "early return on the node type, reduced from cross-realm.ts at 801d66ab",
    `function walk(evidence, references, index) {
  for (const reference of references) {
    const call = evidence.parent(reference);
    if (call?.type !== "CallExpression" || call.callee !== reference) return;
    const args = call.arguments ?? [];
    const argument = args[index];
  }
}`,
    1,
  ],
  ["if block", 'if (node.type === "CallExpression") { use(node.arguments || []) }', 1],
  ["conditional", 'const list = node.type === "NewExpression" ? node.arguments ?? [] : []', 1],
  ["and chain", 'const first = node.type === "CallExpression" && (node.arguments ?? [])[0]', 1],
  [
    "or chain on the failed check",
    'const first = node.type !== "CallExpression" || (node.arguments ?? []).length',
    1,
  ],
  [
    "optional chain on the field",
    'if (node.type === "CallExpression") { use(node.arguments?.[0]) }',
    1,
  ],
  [
    "switch case",
    'switch (node.type) { case "FunctionDeclaration": return node.params ?? []; default: return [] }',
    1,
  ],
  [
    "switch cases that share a body",
    'switch (node.type) { case "FunctionDeclaration": case "ArrowFunctionExpression": return node.params ?? [] }',
    1,
  ],
  [
    "loose equality and a flipped comparison",
    'if ("Program" == node.type) { use(node.body ?? []) }',
    1,
  ],
  [
    "early continue in a loop",
    'for (const node of nodes) { if (node.type !== "ObjectExpression") continue; use(node.properties ?? []) }',
    1,
  ],
  [
    "inside a closure of an unwritten binding",
    'const call = read(); if (call.type === "CallExpression") { items.map(() => call.arguments ?? []) }',
    1,
  ],
  [
    "one of two types with the field",
    'if (node.type === "CallExpression" || node.type === "NewExpression") { use(node.arguments ?? []) }',
    1,
  ],
  [
    "a type that has no such field",
    'if (node.type === "CallExpression" || node.type === "MemberExpression") { use(node.arguments ?? []) }',
    0,
  ],
  [
    "a field the parser may leave out",
    'if (node.type === "CallExpression") { use(node.typeArguments ?? []) }',
    0,
  ],
  [
    "a node reached through another node",
    'if (node.type === "CallExpression") { use(node.callee.arguments ?? []) }',
    0,
  ],
  ["no check at all", "use(node.arguments ?? [])", 0],
  [
    "a check after the fallback",
    'use(node.arguments ?? []); if (node.type === "CallExpression") {}',
    0,
  ],
  [
    "a check in the other branch",
    'if (node.type === "CallExpression") { use(1) } else { use(node.arguments ?? []) }',
    0,
  ],
  [
    "a check on another binding",
    'if (other.type === "CallExpression") { use(node.arguments ?? []) }',
    0,
  ],
  [
    "a shadowing binding",
    'if (node.type === "CallExpression") { const read = (node) => node.arguments ?? []; read(x) }',
    0,
  ],
  [
    "a guard that does not exit",
    'if (node.type !== "CallExpression") { log(node) } use(node.arguments ?? [])',
    0,
  ],
  [
    "an or guard that may hold either side",
    'if (node.type === "CallExpression" || ready) { use(node.arguments ?? []) }',
    0,
  ],
  [
    "a reassigned binding",
    'if (node.type === "CallExpression") { node = other; use(node.arguments ?? []) }',
    0,
  ],
  [
    "a member write on the binding",
    'if (node.type === "CallExpression") { node.arguments = undefined; use(node.arguments ?? []) }',
    0,
  ],
  [
    "a switch case that falls through from another body",
    'switch (node.type) { case "Program": log(); case "FunctionDeclaration": return node.params ?? [] }',
    0,
  ],
  [
    "a default switch case",
    'switch (node.type) { case "FunctionDeclaration": break; default: return node.params ?? [] }',
    0,
  ],
  [
    "a type string the parser never emits for the field",
    'if (node.type === "Property") { use(node.arguments ?? []) }',
    0,
  ],
  ["a computed property name", 'if (node.type === "CallExpression") { use(node[name] ?? []) }', 0],
  [
    "a call on a typed object, from vitehub console mcp-client-fixture.ts:134",
    "const visible = accounts.filter((account) => request.arguments?.scope === 'household')",
    0,
  ],
  [
    "a possibly missing parent, from vite-doctor nitro-static-config.ts:410",
    "for (const item of options?.properties ?? []) { use(item) }",
    0,
  ],
  [
    "a program that may be missing, from vite-doctor component-facts-script.ts:54",
    "for (const statement of program?.body ?? []) { use(statement) }",
    0,
  ],
];

test.each(cases)("checks %s", async (_name, source, expected) => {
  const result = await runProjectFixture({
    framework: "vite",
    rules: [noFallbackAfterProof],
    files: { "index.ts": wrap(source) },
  });
  expect(result.diagnostics.map((item) => item.code)).toEqual(Array(expected).fill("TS0034"));
});

const alwaysArray: [string, string, string][] = [
  ["ArrayExpression", "elements", "[]"],
  ["ArrayPattern", "elements", "const [] = value"],
  ["ArrowFunctionExpression", "params", "() => {}"],
  ["BlockStatement", "body", "{}"],
  ["CallExpression", "arguments", "f()"],
  ["ClassBody", "body", "class A {}"],
  ["ExportNamedDeclaration", "specifiers", "export const a = 1"],
  ["FunctionDeclaration", "params", "function f() {}"],
  ["FunctionExpression", "params", "(function () {})"],
  ["ImportDeclaration", "specifiers", 'import "a"'],
  ["NewExpression", "arguments", "new A"],
  ["ObjectExpression", "properties", "({})"],
  ["ObjectPattern", "properties", "const {} = value"],
  ["Program", "body", ""],
  ["SequenceExpression", "expressions", "(a, b)"],
  ["SwitchStatement", "cases", "switch (a) {}"],
  ["SwitchCase", "consequent", "switch (a) { case 1: }"],
  ["TemplateLiteral", "expressions", "`a`"],
  ["TemplateLiteral", "quasis", "`a`"],
  ["VariableDeclaration", "declarations", "let a"],
];

function find(node: unknown, type: string): Record<string, unknown> | undefined {
  if (!node || typeof node !== "object") return undefined;
  if ("type" in node && node.type === type) return Object.fromEntries(Object.entries(node));
  for (const value of Object.values(node)) {
    const found = find(value, type);
    if (found) return found;
  }
  return undefined;
}

test.each(alwaysArray)("the parser always gives %s an array in %s", async (type, field, source) => {
  const node = find(parseSync("index.ts", source).program, type);
  expect(Array.isArray(node?.[field])).toBe(true);
  const result = await runProjectFixture({
    framework: "vite",
    rules: [noFallbackAfterProof],
    files: {
      "index.ts": wrap(`if (node.type === "${type}") { use(node.${field} ?? []) }`),
    },
  });
  expect(result.diagnostics.map((item) => item.code)).toEqual(["TS0034"]);
});

test("reports the fallback with the check that proves the field", async () => {
  const result = await runProjectFixture({
    framework: "vite",
    rules: [noFallbackAfterProof],
    files: {
      "index.ts": wrap('if (call.type === "CallExpression") { use(call.arguments ?? []) }'),
    },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]).toMatchObject({
    why: expect.stringContaining(
      '`call.arguments` is always an array after `call.type === "CallExpression"`',
    ),
    suggestion: expect.stringContaining("Read `call.arguments` directly"),
  });
});

test("exports a strict rule with generated rule and diagnostic documentation", () => {
  expect(typescriptRulePack.presets.strict).toContain(noFallbackAfterProof.meta.id);
  expect(typescriptRulePack.presets.recommended).not.toContain(noFallbackAfterProof.meta.id);
  expect(
    getRuleDocuments().find((rule) => rule.id === noFallbackAfterProof.meta.id)?.examples.length,
  ).toBeGreaterThan(0);
  expect(getDiagnosticDocuments().find((diagnostic) => diagnostic.code === "TS0034")?.ruleId).toBe(
    noFallbackAfterProof.meta.id,
  );
});

test("reports TypeScript Vue scripts with source locations", async () => {
  const result = await runProjectFixture({
    rules: [noFallbackAfterProof],
    files: {
      "App.vue":
        '<template><p>Example</p></template>\n<script setup lang="ts">\n' +
        wrap('if (call.type === "CallExpression") { use(call.arguments ?? []) }') +
        "\n</script>",
    },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.range?.line).toBe(4);
});
