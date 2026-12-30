import { parseSync } from "oxc-parser";
import { describe, expect, test } from "vite-plus/test";
import { type BuildContext, buildImportResolver } from "../../src/plugin-build-imports.ts";

const page = "/src/Page.vue";
const script = `${page}?vue&type=script&setup=true&lang.ts`;

type Module = { code?: string; imports?: Record<string, string>; worker?: boolean };

function host(modules: Record<string, Module>) {
  const reads: string[] = [];
  const recorded = new Map(
    Object.entries(modules).map(([id, { imports = {} }]) => [id, new Map(Object.entries(imports))]),
  );
  const context = {
    parse: (code: string) => parseSync("module.js", code).program,
    getModuleInfo(id: string) {
      const module = modules[id];
      if (!module) return null;
      const ids = Object.values(module.imports ?? {});
      return {
        code: module.code ?? "export {}",
        meta: { "vite-doctor:worker-query": module.worker },
        get importedIds() {
          reads.push(id);
          return ids;
        },
        dynamicallyImportedIds: ids,
      };
    },
  } as unknown as BuildContext;
  const resolve = buildImportResolver(context, {
    static: recorded,
    dynamic: recorded,
    shared: new Map(),
  });
  return { resolve, reads };
}

function gallery(size: number) {
  const sources = Array.from({ length: size }, (_, index) => `@/Item${index}.vue`);
  const modules: Record<string, Module> = {
    [page]: { code: `import "${script}"`, imports: { [script]: script } },
    [script]: {
      code: sources.map((source) => `import "${source}"`).join("\n"),
      imports: Object.fromEntries(sources.map((source) => [source, source.replace("@", "/src")])),
    },
  };
  for (const source of sources) modules[source.replace("@", "/src")] = {};
  return { sources, ...host(modules) };
}

describe("build import resolver", () => {
  test("reads a Vue file's imports as often for many sources as for one", async () => {
    const small = gallery(1);
    const large = gallery(50);
    for (const { sources, resolve } of [small, large])
      for (const source of sources)
        expect(await resolve(source, page)).toBe(source.replace("@", "/src"));
    expect(large.reads).toEqual(small.reads);
  });

  test("resolves each kind of import through the file's own script modules", async () => {
    const other = "/src/Other.vue?vue&type=script&lang.ts";
    const { resolve } = host({
      [page]: {
        code: `import "${script}"; import "${other}"; import "@/both"`,
        imports: { [script]: script, [other]: other, "@/both": "/src/a.ts" },
      },
      [script]: {
        code: 'import "@/both"; import "@/own"; import "@/task?worker"; import("@/lazy")',
        imports: {
          "@/both": "/src/b.ts",
          "@/own": "/src/own.ts",
          "@/task?worker": "/src/task.ts?worker",
          "@/lazy": "/src/lazy.ts",
        },
      },
      [other]: { code: 'import "@/other"', imports: { "@/other": "/src/other.ts" } },
      "/src/a.ts": {},
      "/src/b.ts": {},
      "/src/own.ts": {},
      "/src/lazy.ts": {},
      "/src/other.ts": {},
      "/src/task.ts?worker": { worker: true },
    });
    expect(await resolve("@/own", page)).toBe("/src/own.ts");
    expect(await resolve("@/own", page, "worker")).toBeUndefined();
    expect(await resolve("@/own", page, "type-only")).toBeUndefined();
    expect(await resolve("@/task?worker", page, "worker")).toBe("/src/task.ts?worker");
    expect(await resolve("@/lazy", page)).toBeUndefined();
    expect(await resolve("@/lazy", page, "dynamic-import")).toBe("/src/lazy.ts");
    expect(await resolve("@/other", page)).toBeUndefined();
    expect(await resolve("@/both", page)).toBeUndefined();
  });
});
