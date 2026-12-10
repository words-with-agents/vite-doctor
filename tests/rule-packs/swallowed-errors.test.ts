import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../src/core/testkit.ts";
import { noSwallowedHandlerError, nitroRulePack } from "../../src/rule-packs/nitro/index.ts";
import { noSwallowedAsyncDataError } from "../../src/rule-packs/nuxt/rules/nuxt/no-swallowed-async-data-error.ts";
import { noSwallowedHookError, viteRulePack } from "../../src/rules.ts";

async function run(
  rules: Parameters<typeof runProjectFixture>[0]["rules"],
  framework: "vite" | "nuxt",
  files: Record<string, string>,
) {
  const result = await runProjectFixture({ framework, rules, files });
  return result.diagnostics.map(({ code, range }) => [code, range?.line]);
}

const plugin = (hook: string) => `import type { Plugin } from "vite"
import { readFile } from "node:fs/promises"
export function inlineSvg(): Plugin {
  return {
    name: "inline-svg",
    ${hook}
  }
}
`;

const fallback = `try { return await read() } catch { return "export default {}" }`;

describe("framework catch completion", () => {
  test.each([
    `try {
      try { return await read() } catch (error) { lastError = error; return [] }
    } catch { return "export default {}" }`,
    `${fallback} finally { throw new Error("Unavailable") }`,
    `try { ${fallback} } finally { return replacement }`,
  ])("ignores a fallback that does not reach the framework: %s", async (body) => {
    expect(
      await run([noSwallowedHookError], "vite", {
        "plugins/svg.ts": plugin(`async load() { ${body} }`),
      }),
    ).toEqual([]);
    expect(
      await run([noSwallowedHandlerError], "nuxt", {
        "server/api/posts.get.ts": `export default defineEventHandler(async () => { ${body} })`,
      }),
    ).toEqual([]);
    expect(
      await run([noSwallowedAsyncDataError], "nuxt", {
        "app/pages/posts.vue": `<script setup>useAsyncData("posts", async () => { ${body} })</script><template><div /></template>`,
      }),
    ).toEqual([]);
  });
});

describe("VITE0036", () => {
  test.each([
    `const helper = { async load() { ${fallback} } }; export default defineConfig({})`,
    `const load = "cleanup"; ${plugin(`async [load]() { ${fallback} }`)}`,
    `const handler = "cleanup"; ${plugin(`load: { async [handler]() { ${fallback} } }`)}`,
  ])("ignores callbacks without plugin hook evidence: %s", async (source) => {
    expect(await run([noSwallowedHookError], "vite", { "vite.config.ts": source })).toEqual([]);
  });

  const hook = `async load(id) { try { return await readFile(id, "utf8") } catch { return "export default {}" } }`;

  test.each([
    `export default defineConfig(() => ({ plugins: [{ name: "svg", ${hook} }] }))`,
    `export default defineConfig(({ mode }) => { return { plugins: [{ name: "svg", ${hook} }] } })`,
    `export default () => ({ plugins: [{ name: "svg", ${hook} }] })`,
    `const svg = { name: "svg", ${hook} }; export default defineConfig({ plugins: [svg] })`,
    `const svg = { name: "svg", ${hook} }; export default { plugins: [svg] }`,
  ])("reports a plugin that a config registers: %s", async (source) => {
    expect(
      await run([noSwallowedHookError], "vite", {
        "vite.config.ts": `import { defineConfig } from "vite"\nimport { readFile } from "node:fs/promises"\n${source}`,
      }),
    ).toEqual([["VITE0036", 3]]);
  });

  test("follows defineConfig through an aliased import", async () => {
    expect(
      await run([noSwallowedHookError], "vite", {
        "vite.config.ts": `import { defineConfig as config } from "vite"
import { readFile } from "node:fs/promises"
export default config({ plugins: [{ name: "svg", ${hook} }] })`,
      }),
    ).toEqual([["VITE0036", 3]]);
  });

  test("ignores a hook-shaped constant that no config registers", async () => {
    expect(
      await run([noSwallowedHookError], "vite", {
        "vite.config.ts": `import { defineConfig } from "vite"
const helper = { name: "svg", ${hook} }
const other = { name: "other" }
export default defineConfig(() => ({ plugins: [other] }))`,
      }),
    ).toEqual([]);
  });

  test.each(["load", "transform"])(
    "describes the %s result without promising a build outcome",
    async (hook) => {
      const { diagnostics } = await runProjectFixture({
        framework: "vite",
        rules: [noSwallowedHookError],
        files: {
          "vite.config.ts": `export default { plugins: [{ name: "virtual", async ["${hook}"]() { ${fallback} } }] }`,
        },
      });
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]?.why).toContain("Vite receives this value as the hook result");
      expect(diagnostics[0]?.why).not.toContain("build");
    },
  );

  test.each(["return null", "return undefined", "return", "return void 0", "return (null)"])(
    "leaves a nullish %s, which is the documented not-mine answer",
    async (nothing) => {
      for (const hook of ["load", "transform"])
        expect(
          await run([noSwallowedHookError], "vite", {
            "plugins/svg.ts": plugin(
              `async ${hook}(id) { try { return await readFile(id, "utf8") } catch { ${nothing} } },`,
            ),
          }),
        ).toEqual([]);
    },
  );

  test("is strict only", () => {
    expect(viteRulePack.presets?.strict).toContain(noSwallowedHookError.meta.id);
    expect(viteRulePack.presets?.recommended).not.toContain(noSwallowedHookError.meta.id);
  });

  test("reports a load hook that turns a failed read into null", async () => {
    expect(
      await run([noSwallowedHookError], "vite", {
        "plugins/svg.ts": plugin(`async load(id) {
      try {
        return await readFile(id, "utf8")
      } catch {
        return "export default {}"
      }
    },`),
      }),
    ).toEqual([["VITE0036", 9]]);
  });

  test("reports a transform written as an object hook with a handler", async () => {
    expect(
      await run([noSwallowedHookError], "vite", {
        "plugins/svg.ts": plugin(`transform: {
      async handler(code) {
        try {
          return JSON.parse(await readFile(code, "utf8"))
        } catch {
          return "export {}"
        }
      },
    },`),
      }),
    ).toEqual([["VITE0036", 10]]);
  });

  test.each([
    [
      "a catch that reports through the plugin context",
      `async load(id) {
      try {
        return await readFile(id, "utf8")
      } catch (error) {
        this.error(error as Error)
      }
    },`,
    ],
    [
      "a catch that logs before it returns",
      `async load(id) {
      try {
        return await readFile(id, "utf8")
      } catch (error) {
        console.warn(error)
        return null
      }
    },`,
    ],
    [
      "a try that cannot fail",
      `load(id) {
      try {
        return id === "x" ? "export {}" : null
      } catch {
        return null
      }
    },`,
    ],
    [
      "a hook that is not load or transform",
      `async buildStart() {
      try {
        await readFile("x", "utf8")
      } catch {
        return null
      }
    },`,
    ],
    [
      "a failure inside a callback that the try does not await",
      `load(id) {
      try {
        const later = () => readFile(id, "utf8")
        return later === undefined ? "export {}" : null
      } catch {
        return null
      }
    },`,
    ],
  ])("accepts %s", async (_name, hook) => {
    expect(await run([noSwallowedHookError], "vite", { "plugins/svg.ts": plugin(hook) })).toEqual(
      [],
    );
  });

  test("ignores an object that is not a Vite plugin", async () => {
    expect(
      await run([noSwallowedHookError], "vite", {
        "src/parser.ts": `export const parser = {
  async load(id: string) {
    try {
      return await fetch(id)
    } catch {
      return null
    }
  },
}
`,
      }),
    ).toEqual([]);
  });
});

describe("NITRO0037", () => {
  test.each([
    ["api/posts.get.ts", "return []", "returns a response body instead of propagating"],
    ["api/posts.get.ts", "return null", "returns a nullish value instead of propagating"],
    ["middleware/posts.ts", "return null", "returns a nullish value instead of propagating"],
  ])(
    "describes the fallback in %s without promising an HTTP status",
    async (file, fallback, outcome) => {
      const { diagnostics } = await runProjectFixture({
        framework: "nuxt",
        rules: [noSwallowedHandlerError],
        files: {
          [`server/${file}`]: `export default defineEventHandler(async (event) => {
        setResponseStatus(event, 502)
        try { return await read() } catch { ${fallback} }
      })`,
        },
      });
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]?.why).toContain(outcome);
      expect(diagnostics[0]?.why).not.toContain("200");
    },
  );

  test.each(["return", "return undefined", "return void 0"])(
    "lets optional middleware continue the request with `%s`",
    async (nothing) => {
      expect(
        await run([noSwallowedHandlerError], "nuxt", {
          "server/middleware/posts.ts": `export default defineEventHandler(async () => {
        try { await read() } catch { ${nothing} }
      })`,
        }),
      ).toEqual([]);
    },
  );

  test("still reports a bare return from a route handler", async () => {
    expect(
      await run([noSwallowedHandlerError], "nuxt", {
        "server/api/posts.get.ts": `export default defineEventHandler(async () => {
        try { await read() } catch { return }
      })`,
      }),
    ).toEqual([["NITRO0037", 2]]);
  });

  test.each([
    ["server/api/posts.get.ts", undefined, [["NITRO0037", 2]]],
    ["server/utils/posts.ts", "/", [["NITRO0037", 2]]],
    ["server/utils/posts.ts", "", []],
    ["server/utils/posts.ts", undefined, []],
  ])("checks route evidence for %s (configured route: %s)", async (file, route, expected) => {
    expect(
      await run([noSwallowedHandlerError], "nuxt", {
        "nuxt.config.ts": `export default defineNuxtConfig({ nitro: { handlers: [
          { handler: './${file}', middleware: true },
          ${route !== undefined ? `{ handler: './${file}', route: ${JSON.stringify(route)} },` : ""}
        ] } })`,
        [file]: `export default defineEventHandler(async () => {
          try { await read() } catch { return }
        })`,
      }),
    ).toEqual(expected);
  });

  test("is strict only", () => {
    expect(nitroRulePack.presets.strict).toContain(noSwallowedHandlerError.meta.id);
    expect(nitroRulePack.presets.recommended).not.toContain(noSwallowedHandlerError.meta.id);
  });

  test("reports a handler that answers a failed read with an empty list", async () => {
    expect(
      await run([noSwallowedHandlerError], "nuxt", {
        "server/api/posts.get.ts": `export default defineEventHandler(async () => {
  try {
    return await listPosts()
  } catch {
    return []
  }
})
`,
      }),
    ).toEqual([["NITRO0037", 4]]);
  });

  test.each([
    [
      "a catch that throws an error response",
      `export default defineEventHandler(async () => {
  try {
    return await listPosts()
  } catch (cause) {
    throw createError({ statusCode: 502, message: "Posts are unavailable", cause })
  }
})`,
    ],
    [
      "a catch that sets a status before it returns",
      `export default defineEventHandler(async (event) => {
  try {
    return await listPosts()
  } catch {
    setResponseStatus(event, 502)
    return { ok: false }
  }
})`,
    ],
    [
      "a helper that is not a handler",
      `async function load() {
  try {
    return await listPosts()
  } catch {
    return []
  }
}
export default defineEventHandler(() => load())`,
    ],
  ])("accepts %s", async (_name, source) => {
    expect(
      await run([noSwallowedHandlerError], "nuxt", { "server/api/posts.get.ts": source }),
    ).toEqual([]);
  });
});

describe("NUXT0112", () => {
  const page = (script: string) =>
    `<script setup lang="ts">\n${script}\n</script>\n<template><div /></template>`;

  test.each([
    `function useAsyncData(_key, _handler) {}; useAsyncData("posts", async () => { ${fallback} })`,
    `import { useAsyncData } from "#imports"; function run(useAsyncData) { useAsyncData("posts", async () => { ${fallback} }) }`,
  ])("ignores a shadowing async-data binding: %s", async (script) => {
    expect(
      await run([noSwallowedAsyncDataError], "nuxt", { "app/pages/posts.vue": page(script) }),
    ).toEqual([]);
  });

  test.each([
    `import { useAsyncData } from "#imports"; useAsyncData`,
    `import { useLazyAsyncData as run } from "#app"; run`,
    `const run = useAsyncData; run`,
  ])("recognizes genuine composable bindings: %s", async (callee) => {
    expect(
      await run([noSwallowedAsyncDataError], "nuxt", {
        "app/pages/posts.vue": page(`${callee}("posts", async () => { ${fallback} })`),
      }),
    ).toEqual([["NUXT0112", 2]]);
  });

  test("reports a useAsyncData handler that answers a failed fetch with an empty list", async () => {
    expect(
      await run([noSwallowedAsyncDataError], "nuxt", {
        "app/pages/posts.vue": page(`const { data } = await useAsyncData("posts", async () => {
  try {
    return await $fetch("/api/posts")
  } catch {
    return []
  }
})`),
      }),
    ).toEqual([["NUXT0112", 5]]);
  });

  test.each([
    [
      "a handler that lets the failure reject",
      `const { data, error } = await useAsyncData("posts", () => $fetch("/api/posts"))`,
    ],
    [
      "a catch that throws createError",
      `const { data } = await useAsyncData("posts", async () => {
  try {
    return await $fetch("/api/posts")
  } catch (cause) {
    throw createError({ statusCode: 502, cause })
  }
})`,
    ],
    [
      "a try inside a nested function",
      `const { data } = await useAsyncData("posts", async () => {
  const read = async () => {
    try {
      return await $fetch("/api/posts")
    } catch {
      return []
    }
  }
  return read()
})`,
    ],
  ])("accepts %s", async (_name, script) => {
    expect(
      await run([noSwallowedAsyncDataError], "nuxt", { "app/pages/posts.vue": page(script) }),
    ).toEqual([]);
  });
});
