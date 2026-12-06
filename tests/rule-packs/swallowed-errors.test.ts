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

describe("VITE0036", () => {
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
        return null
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
          return undefined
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
