import { expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { noPlainEnvInAppCode } from "../../../src/rule-packs/nuxt/rules/nuxt.ts";

const originTrial = `import process from 'node:process'

export const DEFAULT_WEBMCP_OT_CHROME = 'token'

export function shouldRenderOriginTrial(env: Record<string, string | undefined> = process.env) {
  if (env.NUXT_PUBLIC_WEBMCP_OT_RENDER === '0')
    return false
  return env.CONTEXT === 'production' || env.VERCEL_ENV === 'production'
}

export function originTrialMeta(chrome: unknown) {
  return typeof chrome === 'string' ? [{ 'http-equiv': 'origin-trial', content: chrome }] : []
}
`;

const plugin = `import { originTrialMeta } from '~/utils/origin-trial'
export default defineNuxtPlugin(() => {
  useHead({ meta: originTrialMeta(useRuntimeConfig().public.webmcpOtChrome) })
})
`;

async function reportedLines(files: Record<string, string>) {
  const result = await runProjectFixture({
    framework: "nuxt",
    rules: [noPlainEnvInAppCode],
    files: {
      "nuxt.config.ts": `import { DEFAULT_WEBMCP_OT_CHROME } from './app/utils/origin-trial'
export default defineNuxtConfig({ runtimeConfig: { public: { webmcpOtChrome: DEFAULT_WEBMCP_OT_CHROME } } })
`,
      "app/plugins/origin-trial.ts": plugin,
      "tests/webmcp.spec.ts": `import { shouldRenderOriginTrial } from '../app/utils/origin-trial'
shouldRenderOriginTrial({ CONTEXT: 'production' })
`,
      ...files,
    },
  });
  return result.diagnostics
    .filter((diagnostic) => diagnostic.code === "NUXT0053")
    .map(
      (diagnostic) => `${diagnostic.file?.replace(/^.*?(?=app\/)/, "")}:${diagnostic.range?.line}`,
    );
}

test("ignores process.env in a helper that only tests call (debs-obrien/debbie.codes utils/origin-trial.ts:12)", async () => {
  expect(await reportedLines({ "app/utils/origin-trial.ts": originTrial })).toEqual([]);
});

test.each([
  [
    "a plugin imports it",
    {
      "app/plugins/render.ts": `import { shouldRenderOriginTrial } from '~/utils/origin-trial'
export default defineNuxtPlugin(() => { if (shouldRenderOriginTrial()) useHead({}) })
`,
    },
  ],
  [
    "a client plugin imports it from #imports",
    {
      "app/plugins/render.client.ts": `import { shouldRenderOriginTrial } from '#imports'
export default defineNuxtPlugin(() => { if (shouldRenderOriginTrial()) useHead({}) })`,
    },
  ],
  [
    "a plugin imports it through a star barrel",
    {
      "app/utils/barrel.ts": `export * from './origin-trial'`,
      "app/plugins/render.ts": `import { shouldRenderOriginTrial } from '~/utils/barrel'
export default defineNuxtPlugin(() => { if (shouldRenderOriginTrial()) useHead({}) })`,
    },
  ],
  [
    "a plugin imports its public alias without spelling the local name",
    {
      "app/utils/origin-trial.ts": `${originTrial.replace("export function shouldRenderOriginTrial", "function shouldRenderOriginTrial")}
export { shouldRenderOriginTrial as shouldRender }
`,
      "app/plugins/render.ts": `import { shouldRender } from '~/utils/origin-trial'
export default defineNuxtPlugin(() => { if (shouldRender()) useHead({}) })`,
    },
  ],
  [
    "a page script auto-imports it",
    {
      "app/pages/index.vue": `<script setup lang="ts">
const render = shouldRenderOriginTrial()
</script>
<template><div v-if="render" /></template>`,
    },
  ],
  [
    "a page template auto-imports it",
    {
      "app/pages/index.vue": `<template><div v-if="shouldRenderOriginTrial()" /></template>`,
    },
  ],
  [
    "another function in its file calls it",
    {
      "app/utils/origin-trial.ts": `${originTrial}
export function originTrialHead() {
  return shouldRenderOriginTrial() ? originTrialMeta('token') : []
}
`,
    },
  ],
])("still reports the helper when %s", async (_, files) => {
  expect(await reportedLines({ "app/utils/origin-trial.ts": originTrial, ...files })).toEqual([
    "app/utils/origin-trial.ts:5",
  ]);
});

test("still reports a top-level process.env read in a module that only tests import", async () => {
  expect(
    await reportedLines({
      "app/utils/origin-trial.ts": `${originTrial}
export const renderByDefault = process.env.CONTEXT === 'production'
`,
    }),
  ).toEqual(["app/utils/origin-trial.ts:15"]);
});

test("exempts the dotted build-time mode read in TypeScript and Vue scripts", async () => {
  expect(
    await reportedLines({
      "app/utils/mode.ts": `export const dev = process.env.NODE_ENV === 'development'
export const token = process.env.API_TOKEN
export const all = process.env
`,
      "app/app.vue": `<script setup lang="ts">
import { dev, token, all } from '~/utils/mode'
void [dev, token, all, process.env.NODE_ENV, import.meta.env.MODE]
</script>
`,
    }),
  ).toEqual(["app/utils/mode.ts:2", "app/utils/mode.ts:3"]);
});

test.each([
  "void process[env].NODE_ENV",
  "void process['env'].NODE_ENV",
  "void process.env['NODE_ENV']",
  "void process?.env.NODE_ENV",
  "void process.env?.NODE_ENV",
  "void process /* comment */ .env.NODE_ENV",
  "process.env.NODE_ENV = 'test'",
  "process.env.NODE_ENV ||= 'test'",
  "process.env.NODE_ENV++",
  "delete (process.env.NODE_ENV)",
  "[process.env.NODE_ENV] = modes",
  "({ mode: process.env.NODE_ENV = 'test' } = config)",
  "for (process.env.NODE_ENV of modes) {}",
])("reports runtime access: %s", async (statement) => {
  expect(
    await reportedLines({
      "app/plugins/mode.client.ts": `export default defineNuxtPlugin(() => {
  ${statement}
})`,
    }),
  ).toEqual(["app/plugins/mode.client.ts:2"]);
});

test("does not mistake mode reads inside a write for write targets", async () => {
  expect(
    await reportedLines({
      "app/plugins/mode.client.ts": `export default defineNuxtPlugin(() => {
  state.mode = process.env.NODE_ENV
  ;({ [process.env.NODE_ENV]: state.mode = process.env.NODE_ENV } = config)
  delete state[process.env.NODE_ENV]
})`,
    }),
  ).toEqual([]);
});
