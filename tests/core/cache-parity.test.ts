import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "pathe";
import { expect, test } from "vite-plus/test";
import { allDiagnostics, createRule, type DoctorRunResult } from "../../src/core/index.ts";
import { recordMissingTypeScript } from "../../src/core/internal/project-typescript.ts";
import { createScanSession } from "../../src/core/internal/scan-session.ts";
import { runViteDoctor } from "../../src/doctor.ts";
import { fixtureExtension } from "./fixture-extension.ts";
import { readStoreFile } from "./cache-store-file.ts";

/** Reads every file a source file imports and reports imports of files that contain TODO. */
const importsTodo = createRule({
  meta: {
    id: "fixture/imports-todo",
    title: "Imports a TODO",
    category: "fixture",
    severity: "warn",
  },
  create(ctx) {
    const forbidden = forbiddenNames(ctx);
    for (const match of ctx.file.text.matchAll(/from "(\.\/[\w-]+)"/g)) {
      const target = join(dirname(ctx.file.path), `${match[1]}.ts`);
      if (!ctx.fs.readText(target)?.includes("TODO")) continue;
      ctx.report(
        allDiagnostics.DOC9999({
          why: `Imports ${match[1]}, which has a TODO.`,
          fix: "Finish it.",
        }),
        {
          range: ctx.range(match.index, match.index + match[0].length),
        },
      );
    }
    for (const name of forbidden) {
      const offset = ctx.file.text.indexOf(name);
      if (offset === -1) continue;
      ctx.report(allDiagnostics.DOC9999({ why: `Uses forbidden ${name}.`, fix: "Rename it." }), {
        range: ctx.range(offset, offset + name.length),
      });
    }
  },
});

/** Run-level Rule that lists the source directory and reads every file in it. */
const fixmeCount = createRule({
  meta: {
    id: "fixture/fixme-count",
    title: "Counts FIXME files",
    category: "fixture",
    severity: "info",
    execution: "manifest",
  },
  create(ctx) {
    return {
      onProjectEnd() {
        const names = (ctx.fs.readDir("src") ?? []).map((entry) => entry.name).sort();
        const fixme = names.filter((name) => ctx.fs.readText(`src/${name}`)?.includes("FIXME"));
        if (!fixme.length) return;
        ctx.report(
          allDiagnostics.DOC9999({ why: `FIXME in ${fixme.join(", ")}.`, fix: "Fix them." }),
          {
            file: join(ctx.project.root, "package.json"),
          },
        );
      },
    };
  },
});

// Remembered through ctx.cache, so the files that reuse it depend on markers.json too.
function forbiddenNames(ctx: Parameters<typeof importsTodo.create>[0]): string[] {
  const cached = ctx.cache.get<string[]>("fixture:forbidden");
  if (cached) return cached;
  const markers = ctx.fs.readJson("markers.json");
  const forbidden =
    typeof markers === "object" && markers !== null && "forbidden" in markers
      ? markers.forbidden
      : [];
  const names = Array.isArray(forbidden) ? forbidden.map(String) : [];
  ctx.cache.set("fixture:forbidden", names);
  return names;
}

const extension = fixtureExtension("fixture/cache-parity", importsTodo, fixmeCount);

function random(seed: number) {
  let state = seed;
  return (max: number) => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return state % max;
  };
}

function normalize(result: DoctorRunResult) {
  return {
    diagnostics: result.diagnostics.map((diagnostic) => ({
      ...diagnostic,
      diagnostic: { name: diagnostic.diagnostic.name, why: diagnostic.diagnostic.why },
    })),
    gaps: result.project.evidenceGaps,
    graph: result.graph,
    summary: result.summary,
  };
}

test.each([1, 2, 3, 4])(
  "warm-cache Diagnostics equal no-cache Diagnostics (seed %i)",
  async (seed) => {
    const next = random(seed);
    const root = mkdtempSync(join(tmpdir(), "doctor-cache-parity-"));
    const sources = new Map<string, string>();
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
      if (path.startsWith("src/")) sources.set(path, text);
    };
    const names = ["alpha", "beta", "gamma", "delta", "epsilon"];
    const moduleText = (name: string, imports: string[], marker = "") =>
      `${imports.map((other) => `import { ${other} } from "./${other}";`).join("\n")}\nexport const ${name} = 1; ${marker}\n`;
    try {
      write(
        "package.json",
        JSON.stringify({ type: "module", devDependencies: { vite: "^7.0.0" } }),
      );
      write("markers.json", JSON.stringify({ forbidden: [] }));
      for (const name of names) write(`src/${name}.ts`, moduleText(name, []));
      write("src/index.ts", names.map((name) => `export { ${name} } from "./${name}";`).join("\n"));
      write(
        "src/app.ts",
        'import { alpha, beta } from "./index";\nexport const app = alpha + beta;\n',
      );
      const options = { root, cache: true, extensions: [extension] };
      await runViteDoctor(options);
      const outcomes = new Set<string>();
      let reused = 0;

      for (let step = 0; step < 10; step++) {
        const name = names[next(names.length)]!;
        switch (next(7)) {
          case 0:
            write(`src/${name}.ts`, moduleText(name, [], next(2) ? "// TODO" : ""));
            break;
          case 1: {
            const imports = names.filter((other) => other !== name && next(3) === 0);
            write(`src/${name}.ts`, moduleText(name, imports, next(2) ? "// FIXME" : ""));
            break;
          }
          case 2:
            write(
              "markers.json",
              JSON.stringify({
                forbidden: names.filter(() => next(4) === 0).map((item) => `${item} =`),
              }),
            );
            break;
          case 3: {
            const kept = names.filter(() => next(2) === 0);
            write(
              "src/index.ts",
              kept.map((item) => `export { ${item} } from "./${item}";`).join("\n"),
            );
            break;
          }
          case 4: {
            const path = `src/${name}.ts`;
            if (sources.has(path)) {
              rmSync(join(root, path));
              sources.delete(path);
            } else write(path, moduleText(name, []));
            break;
          }
          case 5: {
            const [path, text] = [...sources][next(sources.size)]!;
            const time = new Date(Date.now() - 60_000 * (1 + next(5)));
            writeFileSync(join(root, path), text);
            utimesSync(join(root, path), time, time);
            break;
          }
          default:
            write(
              "src/app.ts",
              `import { ${name} } from "./index";\nexport const app = ${name};\n`,
            );
        }
        if (next(3) === 0) await new Promise((resolve) => setTimeout(resolve, 150));

        const cached = await runViteDoctor(options);
        reused += readStoreFile(join(root, ".vite-doctor/cache/store.json")).index.lastWrite
          ?.ruleResultsReused as number;
        const uncached = await runViteDoctor({ ...options, cache: false });
        expect(normalize(cached), `seed ${seed}, step ${step}`).toEqual(normalize(uncached));
        outcomes.add(
          JSON.stringify(
            cached.diagnostics.map((item) => [item.ruleId, relative(root, item.file)]),
          ),
        );
      }
      // The sequence changes what Doctor reports and still reuses cached Rule results.
      expect(outcomes.size).toBeGreaterThan(1);
      expect(reused).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("a prefilter skip is cached and re-evaluated when the file changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-cache-prefilter-"));
  let created = 0;
  const rule = createRule({
    meta: {
      id: "fixture/uses-legacy",
      title: "Uses legacy",
      category: "fixture",
      severity: "warn",
      prefilter: { names: ["legacyCall"] },
    },
    create(ctx) {
      created++;
      const offset = ctx.file.text.indexOf("legacyCall");
      if (offset === -1) return;
      ctx.report(allDiagnostics.DOC9999({ why: "Uses legacyCall.", fix: "Replace it." }), {
        range: ctx.range(offset, offset + "legacyCall".length),
      });
    },
  });
  const pack = fixtureExtension("fixture/prefilter", rule);
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
    await new Promise((resolve) => setTimeout(resolve, 150));
    const options = { root, cache: true, extensions: [pack], rules: "fixture/" };
    expect((await runViteDoctor(options)).diagnostics).toEqual([]);
    expect(created).toBe(0);

    const warm = await createScanSession(options);
    const { parseSourceFiles } = await import("../../src/core/internal/facts.ts");
    const { runFileRules } = await import("../../src/core/internal/rule-execution.ts");
    await parseSourceFiles(warm);
    await runFileRules(warm);
    expect(warm.cache.runStats()).toMatchObject({ filesRead: 0, ruleResultsReused: 1 });

    writeFileSync(join(root, "src/a.ts"), "export const a = legacyCall();\n");
    const edited = await runViteDoctor(options);
    expect(created).toBe(1);
    expect(edited.diagnostics.map((item) => item.ruleId)).toEqual(["fixture/uses-legacy"]);
    expect(edited.diagnostics).toEqual(
      (await runViteDoctor({ ...options, cache: false })).diagnostics,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cached template Rules read and parse nothing until the template changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-cache-template-"));
  const parsedExpressions: string[] = [];
  const rule = createRule({
    meta: {
      id: "fixture/bound-title",
      title: "Bound title",
      category: "fixture",
      severity: "warn",
      requires: { template: true },
    },
    create(ctx) {
      return {
        template: {
          directive(node) {
            if (node.name !== "bind" || node.arg?.content !== "title" || !node.exp) return;
            const expression = ctx.helpers.parseTemplateExpression(node.exp);
            if (expression?.type !== "Identifier") return;
            parsedExpressions.push(expression.name);
            ctx.report(allDiagnostics.DOC9999({ why: "Binds title.", fix: "Inline it." }), {
              range: ctx.range(expression),
            });
          },
        },
      };
    },
  });
  const pack = fixtureExtension("fixture/template", rule);
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    const file = join(root, "src/App.vue");
    writeFileSync(file, '<template><p :title="heading" /></template>\n');
    await new Promise((resolve) => setTimeout(resolve, 150));
    const options = {
      root,
      framework: "vue" as const,
      runtimeTarget: { vue: "3.5.0" },
      cache: true,
      extensions: [pack],
      rules: "fixture/",
    };
    const first = await runViteDoctor(options);
    expect(first.diagnostics.map((item) => item.range?.start)).toEqual([21]);
    expect(parsedExpressions).toEqual(["heading"]);

    const warm = await createScanSession(options);
    const { parseSourceFiles } = await import("../../src/core/internal/facts.ts");
    const { runFileRules } = await import("../../src/core/internal/rule-execution.ts");
    await parseSourceFiles(warm);
    await runFileRules(warm);
    expect(warm.cache.runStats()).toMatchObject({
      filesRead: 0,
      filesParsed: 0,
      ruleResultsReused: 1,
    });
    expect(warm.diagnostics.map((item) => item.range?.start)).toEqual([21]);
    expect(parsedExpressions).toEqual(["heading"]);

    writeFileSync(file, '<template>\n  <p :title="subtitle" /></template>\n');
    const edited = await runViteDoctor(options);
    expect(parsedExpressions).toEqual(["heading", "subtitle"]);
    expect(edited.diagnostics.map((item) => item.range?.start)).toEqual([24]);
    expect(edited.diagnostics).toEqual(
      (await runViteDoctor({ ...options, cache: false })).diagnostics,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a rule reading a released source after an edit cannot cache the edited result under the original hash", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-released-input-"));
  const target = join(root, "src/a.ts");
  const original = "export const a = 1;\n";
  let edit = true;
  const rule = createRule({
    meta: {
      id: "fixture/changed-input",
      title: "Changed input",
      category: "fixture",
      severity: "warn",
    },
    create(ctx) {
      if (ctx.file.relativePath !== "src/b.ts") return;
      if (edit) writeFileSync(target, "export const a = 2;\n");
      const changed = ctx.fs.readText(target)?.includes("a = 2");
      if (edit) writeFileSync(target, original);
      if (changed)
        ctx.report(allDiagnostics.DOC9999({ why: "Changed input.", fix: "Restore it." }), {
          range: ctx.range(0, 1),
        });
    },
  });
  const pack = fixtureExtension("fixture/changed-input", rule);
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(target, original);
    writeFileSync(join(root, "src/b.ts"), "export const b = 1;\n");
    const options = { root, cache: true, extensions: [pack], rules: "fixture/" };
    expect((await runViteDoctor(options)).diagnostics.map((d) => d.ruleId)).toEqual([rule.meta.id]);
    edit = false;
    const warm = await runViteDoctor(options);
    const cold = await runViteDoctor({ ...options, cache: false });
    expect(warm.diagnostics).toEqual(cold.diagnostics);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("uncached non-Vue rules parse lazily on warm cache only when AST is read", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-lazy-warm-ast-"));
  const { hasLoadedSourceAst, hasParsedScript, parseSourceFiles } =
    await import("../../src/core/internal/facts.ts");
  const { runFileRules } = await import("../../src/core/internal/rule-execution.ts");
  let sawLoadedAstOnEarlyExit: boolean | undefined;
  let sawProgramType: string | undefined;
  const earlyExitRule = createRule({
    meta: {
      id: "fixture/uncached-early-exit",
      title: "Uncached early exit",
      category: "fixture",
      severity: "warn",
      cacheScope: "none",
    },
    create(ctx) {
      if (ctx.file.relativePath !== "src/a.ts") return;
      if (!hasParsedScript(ctx.file)) return;
      sawLoadedAstOnEarlyExit = hasLoadedSourceAst(ctx.file);
    },
  });
  const readsAstRule = createRule({
    meta: {
      id: "fixture/uncached-reads-ast",
      title: "Uncached reads AST",
      category: "fixture",
      severity: "warn",
      cacheScope: "none",
    },
    create(ctx) {
      if (ctx.file.relativePath !== "src/b.ts") return;
      sawProgramType = ctx.file.scriptAst?.type;
      ctx.report(allDiagnostics.DOC9999({ why: "Read script AST.", fix: "Keep it." }), {
        range: ctx.range(0, 1),
      });
    },
  });
  const pack = fixtureExtension("fixture/lazy-warm", earlyExitRule, readsAstRule);
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "src/b.ts"), "export const b = 2;\n");
    await new Promise((resolve) => setTimeout(resolve, 150));
    const options = { root, cache: true, extensions: [pack], rules: "fixture/" };
    const cold = await runViteDoctor(options);
    expect(cold.diagnostics.map((d) => d.ruleId)).toEqual(["fixture/uncached-reads-ast"]);

    sawLoadedAstOnEarlyExit = undefined;
    sawProgramType = undefined;
    const warm = await createScanSession(options);
    await parseSourceFiles(warm);
    await runFileRules(warm);
    expect(sawLoadedAstOnEarlyExit).toBe(false);
    expect(sawProgramType).toBe("Program");
    expect(warm.diagnostics.map((d) => d.ruleId)).toEqual(["fixture/uncached-reads-ast"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a warm run lists the same evidence gap files as a cold run", async () => {
  const needsTypeScript = createRule({
    meta: {
      id: "fixture/needs-typescript",
      title: "Needs TypeScript",
      category: "fixture",
      severity: "warn",
    },
    create(ctx) {
      recordMissingTypeScript(ctx.project, ctx.file.path);
    },
  });
  const root = mkdtempSync(join(tmpdir(), "doctor-cache-gaps-"));
  try {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ type: "module", devDependencies: { vite: "^7.0.0" } }),
    );
    mkdirSync(join(root, "src"));
    for (const name of ["alpha", "beta", "gamma"])
      writeFileSync(join(root, `src/${name}.ts`), `export const ${name} = 1;\n`);
    const options = {
      root,
      cache: true,
      extensions: [fixtureExtension("fixture/cache-gaps", needsTypeScript)],
    };
    const cold = await runViteDoctor(options);
    const warm = await runViteDoctor(options);
    expect(cold.project.evidenceGaps).toMatchObject([
      { files: ["src/alpha.ts", "src/beta.ts", "src/gamma.ts"] },
    ]);
    expect(normalize(warm)).toEqual(normalize(cold));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
