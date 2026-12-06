import { parseSync } from "oxc-parser";
import { expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.js";
import {
  noFallbackAfterProof,
  typescriptRulePack,
} from "../../../src/rule-packs/typescript/index.js";
import { getRuleDocuments, getDiagnosticDocuments } from "../../../docs/rules/source.js";

const parserImport = 'import { parseSync } from "oxc-parser";\n';
const callNode = 'parseSync("a.js", "f()").program.body[0].expression';
const parameters = "other: any, options: any, program: any, request: any, accounts: any";
const wrap = (source: string, setup = `const node = ${callNode};`) =>
  parserImport + `export function check(${parameters}) {\n${setup}\n${source}\n}`;

const regressions = [
  [
    "a Babel visitor parameter even in a file importing oxc",
    `function visit(node: any) {
      if (node?.type !== "ObjectExpression") return;
      return node.properties?.some(use);
    }`,
  ],
  [
    "an inherited tag",
    `const node = ${callNode}; if (node.type === "constructor") return node.body ?? [];`,
  ],
  [
    "a hoisted call before the guard",
    `const node = ${callNode}; const args = collect();
    if (node.type !== "CallExpression") return args;
    function collect() { return node.arguments ?? []; }`,
  ],
  [
    "a switch case shadows the discriminant",
    `const node = ${callNode};
    switch (node.type) { case "CallExpression":
      const node = parseSync("a.js", "42").program.body[0].expression;
      return node.arguments ?? [];
    }`,
  ],
  [
    "a mutation through Object.assign",
    `const node = ${callNode}; if (node.type !== "CallExpression") return;
    Object.assign(node, { arguments: undefined }); return node.arguments ?? [];`,
  ],
  [
    "a rebind through a local helper",
    `let node = ${callNode}; if (node.type !== "CallExpression") return;
    mutate(); return node.arguments ?? [];
    function mutate() { node = parseSync("a.js", "42").program.body[0].expression; }`,
  ],
  [
    "a handwritten node with an optional field",
    'const read = (node: { type: "CallExpression"; arguments?: string[] }) =>\n' +
      '  node.type === "CallExpression" ? (node.arguments ?? []).map(String) : [];',
  ],
  [
    "a lazy parser result",
    `const node = parseSync("a.js", 'import "pkg";', { experimentalLazy: true }).program.body[0];
    if (node.type === "ImportDeclaration") return node.specifiers ?? [];`,
  ],
  [
    "an alias that exposes the fresh node",
    `const node = ${callNode}; const alias = node;
    if (node.type !== "CallExpression") return;
    modify(alias); return node.arguments ?? [];`,
  ],
  [
    "a shadowed parser import",
    'const parseSync = () => ({ program: { type: "Program" } });\n' +
      'const node = parseSync("a.js", "f()").program;\n' +
      'if (node.type === "Program") return node.body ?? [];',
  ],
];

test.each(regressions)("leaves fallbacks alone with %s", async (_name, source) => {
  const result = await runProjectFixture({
    framework: "vite",
    rules: [noFallbackAfterProof],
    files: { "index.ts": wrap(source, "") },
  });
  expect(result.diagnostics).toEqual([]);
});

test("the lazy parser can omit the specifiers array", () => {
  const options = { lang: "js" as const, experimentalLazy: true };
  const [node] = parseSync("a.js", 'import "pkg";', options).program.body;
  expect(node).toMatchObject({ type: "ImportDeclaration", specifiers: null });
});

const cases: [string, string, number][] = [
  [
    "early return on a parent of unknown provenance, reduced from cross-realm.ts at 801d66ab",
    `function walk(evidence, references, index) {
  for (const reference of references) {
    const call = evidence.parent(reference);
    if (call?.type !== "CallExpression" || call.callee !== reference) return;
    const args = call.arguments ?? [];
    const argument = args[index];
  }
}`,
    0,
  ],
  ["if block", 'if (node.type === "CallExpression") { use(node.arguments || []) }', 1],
  ["early return", 'if (node?.type !== "CallExpression") return; return node.arguments ?? [];', 1],
  [
    "early break",
    'while (next()) { if (node.type !== "CallExpression") break; use(node.arguments ?? []); }',
    1,
  ],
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
    `for (const source of sources) {
      const node = parseSync("a.js", source).program.body[0].expression;
      if (node.type !== "ObjectExpression") continue;
      use(node.properties ?? []);
    }`,
    1,
  ],
  [
    "guard inside the closure that reads the field",
    'const read = () => { if (node.type === "CallExpression") return node.arguments ?? [] };',
    1,
  ],
  [
    "guard outside a nested closure",
    'if (node.type === "CallExpression") { items.map(() => node.arguments ?? []) }',
    0,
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
    `let call = ${callNode}; if (call.type === "CallExpression") { call = other; use(call.arguments ?? []) }`,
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

const alwaysArray: [string, string, string, string][] = [
  ["ArrayExpression", "elements", "[]", ".body[0].expression"],
  ["ArrayPattern", "elements", "const [] = value", ".body[0].declarations[0].id"],
  ["ArrowFunctionExpression", "params", "() => {}", ".body[0].expression"],
  ["BlockStatement", "body", "{}", ".body[0]"],
  ["CallExpression", "arguments", "f()", ".body[0].expression"],
  ["ClassBody", "body", "class A {}", ".body[0].body"],
  ["ExportNamedDeclaration", "specifiers", "export const a = 1", ".body[0]"],
  ["FunctionDeclaration", "params", "function f() {}", ".body[0]"],
  ["FunctionExpression", "params", "const f = function () {}", ".body[0].declarations[0].init"],
  ["ImportDeclaration", "specifiers", 'import "a"', ".body[0]"],
  ["NewExpression", "arguments", "new A", ".body[0].expression"],
  ["ObjectExpression", "properties", "const o = {}", ".body[0].declarations[0].init"],
  ["ObjectPattern", "properties", "const {} = value", ".body[0].declarations[0].id"],
  ["Program", "body", "", ""],
  ["SequenceExpression", "expressions", "a, b", ".body[0].expression"],
  ["SwitchStatement", "cases", "switch (a) {}", ".body[0]"],
  ["SwitchCase", "consequent", "switch (a) { case 1: }", ".body[0].cases[0]"],
  ["TemplateLiteral", "expressions", "`a`", ".body[0].expression"],
  ["TemplateLiteral", "quasis", "`a`", ".body[0].expression"],
  ["VariableDeclaration", "declarations", "let a", ".body[0]"],
];

test.each(alwaysArray)(
  "the parser always gives %s an array in %s",
  async (type, field, source, path) => {
    let node: unknown = parseSync("index.ts", source).program;
    for (const key of path.match(/\w+/g) ?? []) {
      if (!node || typeof node !== "object") throw new Error(`Missing AST child: ${key}`);
      node = Reflect.get(node, key);
    }
    expect(node).toMatchObject({ type, [field]: expect.any(Array) });
    const result = await runProjectFixture({
      framework: "vite",
      rules: [noFallbackAfterProof],
      files: {
        "index.ts": wrap(
          `if (node.type === "${type}") { use(node.${field} ?? []) }`,
          `const node = parseSync("index.ts", ${JSON.stringify(source)}).program${path};`,
        ),
      },
    });
    expect(result.diagnostics.map((item) => item.code)).toEqual(["TS0034"]);
  },
);

test("reports the fallback with the check that proves the field", async () => {
  const result = await runProjectFixture({
    framework: "vite",
    rules: [noFallbackAfterProof],
    files: {
      "index.ts": wrap('if (node.type === "CallExpression") { use(node.arguments ?? []) }'),
    },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]).toMatchObject({
    why: expect.stringContaining(
      '`node.arguments` is always an array after `node.type === "CallExpression"`',
    ),
    suggestion: expect.stringContaining("Read `node.arguments` directly"),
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
        wrap('if (node.type === "CallExpression") { use(node.arguments ?? []) }') +
        "\n</script>",
    },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.range?.line).toBe(6);
});
