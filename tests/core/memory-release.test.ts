import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { expect, test } from "vite-plus/test";
import {
  loadedSourceText,
  hasLoadedSourceAst,
  loadSourceFile,
  parseSourceFiles,
  pinSourceFile,
  releaseSourceFile,
  sourceFacts,
  sourceHasParserGap,
} from "../../src/core/internal/facts.ts";
import { RuleInputs, textCacheBudget } from "../../src/core/internal/rule-inputs.ts";
import { createScanSession, persistScanCache } from "../../src/core/internal/scan-session.ts";
import { runFileRules } from "../../src/core/internal/rule-execution.ts";
import { parseScriptResult } from "../../src/core/internal/script.ts";
import { createLocalEvidence } from "../../src/rule-packs/typescript/rules/local-evidence.ts";
import { createTypeAliasResolver } from "../../src/rule-packs/typescript/rules/type-aliases.ts";
import { normalizeDiagnostic } from "../../src/core/internal/diagnostics.ts";
import {
  allDiagnostics,
  createRule,
  runDoctor,
  type RuleContext,
  type SourceFileHandle,
} from "../../src/core/index.ts";
import { walk } from "../../src/core/ast.ts";
import { fixtureExtension } from "./fixture-extension.ts";

test("parseSourceFiles and runFileRules release ASTs and source text after each file", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-memory-release-"));
  try {
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "src/b.ts"), "export const b = 2;\n");
    writeFileSync(join(root, "src/broken.ts"), "export const broken = (\n");

    const session = await createScanSession({ root, framework: "vite", cache: false });
    await parseSourceFiles(session);
    for (const handle of session.handles) {
      expect(loadedSourceText(handle)).toBeUndefined();
      expect(() => handle.scriptAst).toThrow();
    }

    await runFileRules(session);
    for (const handle of session.handles) {
      expect(loadedSourceText(handle)).toBeUndefined();
      expect(() => handle.scriptAst).toThrow();
      expect(handle.facts).toBeDefined();
    }

    const broken = session.handles.find((handle) => handle.relativePath === "src/broken.ts");
    expect(broken).toBeDefined();
    expect(sourceHasParserGap(broken!)).toBe(true);

    const facts = await sourceFacts(session);
    expect(facts).toHaveLength(3);
    for (const handle of session.handles) {
      expect(loadedSourceText(handle)).toBeUndefined();
      expect(() => handle.scriptAst).toThrow();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pinSourceFile keeps a loaded handle alive across nested release calls", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-pin-source-"));
  try {
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");

    const session = await createScanSession({ root, framework: "vite", cache: false });
    await parseSourceFiles(session);
    const [handle] = session.handles;
    const unpin = pinSourceFile(handle);
    await loadSourceFile(handle);
    releaseSourceFile(handle);
    expect(handle.scriptAst?.type).toBe("Program");
    expect(loadedSourceText(handle)).toContain("export const a = 1");

    unpin();
    expect(loadedSourceText(handle)).toBeUndefined();
    expect(() => handle.scriptAst).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("RuleInputs bounds cached file texts by memory budget while remaining readable", () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-rule-inputs-lru-"));
  try {
    const inputs = new RuleInputs(root, undefined, undefined, undefined, 8_000_000);
    const payload = "x".repeat(3_000_000);
    const paths = ["a.txt", "b.txt", "c.txt", "d.txt"].map((name) => {
      const path = join(root, name);
      writeFileSync(path, payload);
      return path;
    });
    for (const path of paths) expect(inputs.text(path)?.length).toBe(payload.length);
    // 4 * 3M = 12M exceeds the 8M char budget, so the oldest file was evicted while the newest remain.
    expect(inputs.hasText(paths[0])).toBe(false);
    expect(inputs.hasText(paths[3])).toBe(true);
    expect(inputs.text(paths[0])?.length).toBe(payload.length);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("createLocalEvidence shares program analysis across rules and option variants", () => {
  const parsed = parseScriptResult(
    "sample.ts",
    "const items = ([1, 2] as number[]).filter(Boolean).map((n) => n + 1);\n",
    "ts",
    { astType: "ts" },
  );
  const program = parsed.ast!;
  const unwrapTrue = createLocalEvidence(program, { unwrapArrayAssertions: true });
  const unwrapFalse = createLocalEvidence(program, { unwrapArrayAssertions: false });
  const decl = program.body[0];
  expect(decl.type).toBe("VariableDeclaration");
  if (decl.type !== "VariableDeclaration") return;
  const init = decl.declarations[0].init;
  expect(init?.type).toBe("CallExpression");
  if (init?.type !== "CallExpression" || init.callee.type !== "MemberExpression") return;
  const innerCall = init.callee.object;
  if (innerCall.type !== "CallExpression" || innerCall.callee.type !== "MemberExpression") return;
  const target = innerCall.callee.object;
  expect(unwrapTrue.parent(decl)).toBe(program);
  expect(unwrapFalse.parent(decl)).toBe(program);
  expect(unwrapTrue.isArray(target)).toBe(true);
  expect(unwrapFalse.isArray(target)).toBe(false);
});

test("createLocalEvidence keeps the option variants apart when the program tells them apart", () => {
  const parse = (text: string) =>
    parseScriptResult("sample.ts", text, "ts", { astType: "ts" }).ast!;
  const options = [{}, { unwrapWriteAssertions: true }, { includeFunctionSignatures: true }];

  for (const order of [options, options.toReversed()]) {
    const program = parse("let a = 1;\n(a as number) = 2;\ndeclare function sign(): void;\n");
    const [declaration] = program.body;
    if (declaration.type !== "VariableDeclaration") throw new Error("Expected a declaration");
    const name = declaration.declarations[0].id;
    const read = new Map(
      order.map((option) => {
        const evidence = createLocalEvidence(program, option);
        return [
          option,
          [evidence.binding(name)?.written, evidence.bindingAt("sign", program) !== null],
        ];
      }),
    );
    expect(options.map((option) => read.get(option))).toEqual([
      [false, false],
      [true, false],
      [false, true],
    ]);
  }

  const plain = parse("let a = 1;\na = 2;\n");
  const [declaration] = plain.body;
  if (declaration.type !== "VariableDeclaration") throw new Error("Expected a declaration");
  const [first, ...rest] = options.map((option) =>
    createLocalEvidence(plain, option).binding(declaration.declarations[0].id),
  );
  expect(first?.written).toBe(true);
  for (const binding of rest) expect(binding).toBe(first);
});

test("createLocalEvidence resolves names in the scope that encloses each node", () => {
  const source = `const kind = 0;
function read(input: number) {
  switch (kind) { default: const kind = input; return [kind]; }
}
namespace Inner { export const kind = 1; console.log(kind); }
`;
  const program = parseScriptResult("sample.ts", source, "ts", { astType: "ts" }).ast!;
  const evidence = createLocalEvidence(program);
  const found: unknown[] = [];
  walk(program, (node) => {
    if (node.type !== "Identifier" || node.name !== "kind") return;
    const declaration = evidence.binding(node)?.node;
    found.push([
      evidence.parent(node)?.type,
      declaration && source.slice(0, declaration.start).split("\n").length,
      evidence.owner(node)?.type,
    ]);
  });
  expect(found).toEqual([
    ["VariableDeclarator", 1, "Program"],
    ["SwitchStatement", 1, "FunctionDeclaration"],
    ["VariableDeclarator", 3, "FunctionDeclaration"],
    ["ArrayExpression", 3, "FunctionDeclaration"],
    ["VariableDeclarator", 5, "Program"],
    ["CallExpression", 5, "Program"],
  ]);
});

test("createTypeAliasResolver shares one resolver per program and setup boundary", () => {
  const parse = () =>
    parseScriptResult("sample.ts", "type Payload = any;\n", "ts", { astType: "ts" }).ast!;
  const program = parse();
  const file = (relativePath: string, setup?: object) =>
    ({ file: { relativePath, sfc: setup && { descriptor: { scriptSetup: setup } } } }) as Pick<
      RuleContext,
      "file" | "sfc"
    >;
  const setup = { attrs: {}, loc: { start: { offset: 0 }, end: { offset: 19 } } };

  const plain = createTypeAliasResolver(program);
  expect(createTypeAliasResolver(program, file("src/a.ts"))).toBe(plain);
  expect(createTypeAliasResolver(program, file("src/a.d.ts"))).not.toBe(plain);
  const scoped = createTypeAliasResolver(program, file("src/A.vue", setup));
  expect(scoped).not.toBe(plain);
  expect(createTypeAliasResolver(program, file("src/A.vue", setup))).toBe(scoped);
  expect(createTypeAliasResolver(parse())).not.toBe(plain);
});

test("normalizeDiagnostic clears Error.stack so lazy V8 frames do not retain rule closures", () => {
  const raw = allDiagnostics.DOC9999({
    why: "Test finding.",
    fix: "Apply test fix.",
  });
  const normalized = normalizeDiagnostic({
    diagnostic: raw,
    ruleId: "test/memory",
    severity: "warn",
    category: "architecture",
    file: "/tmp/example.ts",
  });
  expect(normalized.diagnostic.stack).toBeUndefined();
});

test("deferred reread after a mid-scan edit does not poison the cache for the original content", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-stale-reread-"));
  try {
    const original = "export const value = 1;\n";
    const mutated = "export const broken = (\n";
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    mkdirSync(join(root, "src"));
    const target = join(root, "src/a.ts");
    writeFileSync(target, original);

    const session = await createScanSession({ root, framework: "vite", cache: true });
    await parseSourceFiles(session);
    writeFileSync(target, mutated);
    await runFileRules(session);
    persistScanCache(session);

    writeFileSync(target, original);
    const warm = await runDoctor({ root, framework: "vite", cache: true });
    const cold = await runDoctor({ root, framework: "vite", cache: false });
    expect(warm.diagnostics.map((d) => `${d.ruleId}:${d.file}:${d.range?.start}`)).toEqual(
      cold.diagnostics.map((d) => `${d.ruleId}:${d.file}:${d.range?.start}`),
    );
    expect(warm.project.evidenceGaps).toEqual(cold.project.evidenceGaps);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("RuleInputs reports stale rereads when an evicted file changes on disk", () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-rule-inputs-stale-"));
  try {
    let staleReads = 0;
    const inputs = new RuleInputs(root, undefined, undefined, () => (staleReads += 1), 8_000_000);
    const payload = "x".repeat(3_000_000);
    const paths = ["a.txt", "b.txt", "c.txt", "d.txt"].map((name) => {
      const path = join(root, name);
      writeFileSync(path, payload);
      return path;
    });
    for (const path of paths) expect(inputs.text(path)?.length).toBe(payload.length);
    expect(inputs.hasText(paths[0])).toBe(false);
    expect(staleReads).toBe(0);

    writeFileSync(paths[0], "y".repeat(100));
    expect(inputs.text(paths[0])).toBe("y".repeat(100));
    expect(staleReads).toBe(1);

    rmSync(paths[1]);
    expect(inputs.text(paths[1])).toBeUndefined();
    expect(staleReads).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("RuleInputs counts text outside Latin-1 at the two bytes per character it takes in memory", () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-rule-inputs-bytes-"));
  try {
    const cachedAfterReading = (character: string) => {
      const inputs = new RuleInputs(root, undefined, undefined, undefined, 3_000);
      const files = ["a.txt", "b.txt"].map((name) => join(root, name));
      for (const path of files) {
        writeFileSync(path, character.repeat(1_000));
        inputs.text(path);
      }
      return files.map((path) => inputs.hasText(path));
    };
    expect(cachedAfterReading("x")).toEqual([true, true]);
    expect(cachedAfterReading("ж")).toEqual([false, true]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the text budget shrinks with the heap and stops growing on large heaps", () => {
  const megabyte = 1024 * 1024;
  expect(textCacheBudget(448 * megabyte)).toBe(28 * megabyte);
  expect(textCacheBudget(4288 * megabyte)).toBe(128_000_000);
});

test("RuleInputs reads each file of a large project once however many Rules walk it", () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-rule-inputs-passes-"));
  try {
    const reads: string[] = [];
    let staleReads = 0;
    const inputs = new RuleInputs(
      root,
      (path) => {
        reads.push(path);
        return undefined;
      },
      undefined,
      () => (staleReads += 1),
    );
    const payload = "x".repeat(3_000_000);
    const files = ["a.txt", "b.txt", "c.txt", "d.txt"].map((name) => join(root, name));
    for (const path of files) writeFileSync(path, payload);
    const missing = join(root, "missing.txt");
    const directory = join(root, "directory.txt");
    mkdirSync(directory);
    const paths = [...files, missing, directory];
    const walk = () => paths.map((path) => inputs.frame().fs.readText(path)?.length);
    const first = walk();
    expect(first).toEqual([...files.map(() => payload.length), undefined, undefined]);

    writeFileSync(files[0], "edited");
    rmSync(files[1]);
    writeFileSync(missing, "created");
    expect(walk()).toEqual(first);
    expect(walk()).toEqual(first);
    expect(reads).toEqual(paths);
    expect(staleReads).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a file edited while Rules walk a large project is analyzed again by the next run", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-large-mid-run-edit-"));
  try {
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    for (const name of ["a", "b", "c", "d"])
      writeFileSync(join(root, `${name}.txt`), "x".repeat(3_000_000));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
    const target = join(root, "a.txt");
    const seen: string[] = [];
    let edit = true;
    const walkingRule = (id: string) =>
      createRule({
        meta: {
          id: `fixture/${id}`,
          title: id,
          category: "fixture",
          severity: "warn",
          confidence: "proven",
          fixable: false,
          docsUrl: "https://example.com",
          execution: "workspace",
          requires: { crossFile: true },
          requiresContext: ["cross-file"],
        },
        create: (ctx) => ({
          onWorkspaceEnd() {
            const texts = ["a", "b", "c", "d"].map((name) =>
              ctx.fs.readText(join(root, `${name}.txt`)),
            );
            seen.push(`${id}:${texts[0]?.[0]}`);
            if (edit) writeFileSync(target, "y".repeat(3_000_000));
            edit = false;
          },
        }),
      });
    const extensions = [
      fixtureExtension("fixture/walk", walkingRule("first"), walkingRule("second")),
    ];
    const run = () => runDoctor({ root, framework: "vite", cache: true, extensions });

    await run();
    expect(seen.splice(0)).toEqual(["first:x", "second:x"]);
    await run();
    expect(seen.splice(0)).toEqual(["first:y", "second:y"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const largeBody = Array.from({ length: 2_000 }, (_, index) => `const v${index} = ${index};`);

test.each([
  ["tiny Vue", "a.vue", "<script setup>const a = 1</script><template><p>{{ a }}</p></template>\n"],
  [
    "large Vue",
    "a.vue",
    `<script setup>\n${largeBody.join("\n")}\n</script>\n<template><p>{{ v1 }}</p></template>\n`,
  ],
  ["partly parsed Vue", "a.vue", "<script setup>const a = 1</script><template><p></template>\n"],
  ["tiny TypeScript", "a.ts", "export const a = 1;\n"],
  ["large TypeScript", "a.ts", `${largeBody.join("\n")}\nexport {};\n`],
])(
  "run-level Rules parse a %s file only on access, each with its own AST",
  async (_, name, text) => {
    const root = mkdtempSync(join(tmpdir(), "doctor-manifest-parse-"));
    try {
      writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
      mkdirSync(join(root, "src"));
      writeFileSync(join(root, "src", name), text);
      writeFileSync(join(root, "src/z.ts"), "export const z = 1;\n");
      const loaded: boolean[] = [];
      const handles = new Set<SourceFileHandle>();
      const runLevelRule = (id: string, onWorkspaceEnd: (ctx: RuleContext) => void) =>
        createRule({
          meta: {
            id: `fixture/${id}`,
            title: id,
            category: "fixture",
            severity: "warn",
            execution: "workspace",
            cacheScope: "none",
          },
          create: (ctx) => ({
            onWorkspaceEnd() {
              handles.add(ctx.file);
              onWorkspaceEnd(ctx);
            },
          }),
        });
      const reader = (id: string) =>
        runLevelRule(id, (ctx) => {
          const { scriptAst, sfc, templateAst } = ctx.file;
          expect(Boolean(sfc)).toBe(ctx.file.isVueSfc);
          expect(Boolean(templateAst)).toBe(ctx.file.isVueSfc);
          expect(ctx.file.scriptAst).toBe(scriptAst);
          ctx.report(
            allDiagnostics.DOC9999({
              why: `Has ${scriptAst?.body.length} statements.`,
              fix: "Fix it.",
            }),
            { range: ctx.range(0, 1) },
          );
          scriptAst?.body.splice(0);
        });
      const extension = fixtureExtension(
        "fixture/manifest-parse",
        runLevelRule("unread", ({ file }) => loaded.push(hasLoadedSourceAst(file))),
        reader("first-reader"),
        reader("second-reader"),
        runLevelRule("text", ({ file }) => {
          expect(file.text).toBe(text);
          loaded.push(hasLoadedSourceAst(file));
        }),
      );
      const run = async (cache: boolean, affectedFiles?: string[]) => {
        loaded.length = 0;
        const result = await runDoctor({
          root,
          framework: "vite",
          cache,
          affectedFiles,
          extensions: [extension],
        });
        for (const handle of handles) {
          expect(loadedSourceText(handle)).toBeUndefined();
          expect(() => handle.scriptAst).toThrow("before parsing it");
        }
        return {
          findings: result.diagnostics
            .filter(({ ruleId }) => ruleId.startsWith("fixture/"))
            .map(({ diagnostic, range }) => [diagnostic.why, range?.line]),
          gaps: result.project.evidenceGaps,
        };
      };
      const uncached = await run(false);
      expect(loaded).toEqual([false, false]);
      expect(uncached.findings).toHaveLength(2);
      expect(uncached.findings[0]).toEqual(uncached.findings[1]);
      expect(uncached.findings[0][0]).not.toBe("Has 0 statements.");
      expect(await run(true)).toEqual(uncached);
      expect(await run(true)).toEqual(uncached);
      expect(loaded).toEqual([false, false]);
      const scoped = await run(false, [join(root, "src/z.ts")]);
      expect(scoped.findings).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("a run-level Rule that throws after reading the AST releases the file", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-manifest-throw-"));
  try {
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(root, "a.vue"), "<template><p /></template>\n");
    let handle: SourceFileHandle | undefined;
    const rule = createRule({
      meta: {
        id: "fixture/throws",
        title: "Throws",
        category: "fixture",
        severity: "warn",
        execution: "manifest",
      },
      create(ctx) {
        handle = ctx.file;
        expect(ctx.sfc).toBeDefined();
        throw new Error("rule failed");
      },
    });
    const extensions = [fixtureExtension("fixture/throws", rule)];
    await expect(runDoctor({ root, framework: "vite", cache: false, extensions })).rejects.toThrow(
      "rule failed",
    );
    expect(hasLoadedSourceAst(handle)).toBe(false);
    expect(loadedSourceText(handle)).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
