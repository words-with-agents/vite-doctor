import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { join, relative } from "pathe";
import { defineDoctorExtension, defineRulePack, runDoctor } from "../../../src/core/index.ts";
import nuxtRulePack from "../../../src/rule-packs/nuxt/rules/nuxt/index.ts";
import { noUpwardLayerImport } from "../../../src/rule-packs/nuxt/rules/nuxt/no-upward-layer-import.ts";
import { withFixture, writeFileManifest } from "./nuxt-modern-rules-fixture.ts";

const config = "export default defineNuxtConfig({})\n";
const tool = "export const tool = 1\n";

const files = {
  "nuxt.config.ts": config,
  "app/utils/brand.ts": tool,
  "layers/base/nuxt.config.ts": config,
  "layers/base/app/utils/own.ts": tool,
  "layers/base/app/utils/other.ts": tool,
  "layers/top/nuxt.config.ts": config,
  "layers/top/app/utils/top.ts": tool,
};

async function run(
  extra: Record<string, string>,
  manifest: boolean | Record<string, unknown> = false,
  configAfterPrepare?: string,
) {
  let found: Array<{ file: string; code: string; confidence?: string; text: string }> = [];
  await withFixture({ ...files, ...extra }, {}, async (root) => {
    if (manifest)
      await writeFileManifest(root, [], {
        generatedAt: "2100-01-01T00:00:00.000Z",
        layers: [
          { root, priority: 0 },
          { root: join(root, "layers/top"), priority: 1 },
          { root: join(root, "layers/base"), priority: 2 },
        ],
        ...(typeof manifest === "object" ? manifest : {}),
      });
    if (configAfterPrepare !== undefined) {
      const path = join(root, "nuxt.config.ts");
      writeFileSync(path, configAfterPrepare);
      const editedAt = new Date("2100-01-02T00:00:00.000Z");
      utimesSync(path, editedAt, editedAt);
    }
    const result = await runDoctor({
      root,
      framework: "nuxt",
      cache: false,
      extensions: [
        defineDoctorExtension({
          name: "fixture",
          rulePacks: [
            defineRulePack({
              name: "fixture",
              version: "0.0.0",
              rules: [noUpwardLayerImport],
              presets: { recommended: [noUpwardLayerImport.meta.id] },
            }),
          ],
        }),
      ],
    });
    found = result.diagnostics
      .filter((diagnostic) => diagnostic.code === "NUXT0113")
      .map((diagnostic) => {
        const source = readFileSync(diagnostic.file ?? "", "utf8");
        return {
          file: relative(root, diagnostic.file ?? ""),
          code: diagnostic.code,
          confidence: diagnostic.confidence,
          text: diagnostic.range ? source.slice(diagnostic.range.start, diagnostic.range.end) : "",
        };
      });
  });
  return found;
}

test.each([
  ["import { brandName } from '../../../../app/utils/brand'", "'../../../../app/utils/brand'"],
  [
    "import { brandName } from '../../../../app/utils/brand.js'",
    "'../../../../app/utils/brand.js'",
  ],
  ["export { brandName } from '../../../../app/utils/brand'", "'../../../../app/utils/brand'"],
  ["const brand = await import('../../../../app/utils/brand')", "'../../../../app/utils/brand'"],
])("reports a base layer importing the app without a manifest: %s", async (source, text) => {
  const found = await run({ "layers/base/app/utils/own.ts": `${source}\n` });
  expect(found).toEqual([
    {
      file: "layers/base/app/utils/own.ts",
      code: "NUXT0113",
      confidence: "heuristic-high",
      text,
    },
  ]);
});

test("proves the claim when both layers come from the manifest", async () => {
  const found = await run(
    { "layers/base/app/utils/own.ts": "import { tool } from '../../../top/app/utils/top'\n" },
    true,
  );
  expect(found.map(({ file, confidence }) => ({ file, confidence }))).toEqual([
    { file: "layers/base/app/utils/own.ts", confidence: "proven" },
  ]);
});

test("stays silent on downward, same-layer, package and unresolved imports", async () => {
  expect(
    await run(
      {
        "app/utils/brand.ts": "import { tool } from '../../layers/base/app/utils/other'\n",
        "layers/base/app/utils/own.ts":
          "import { tool } from './other'\nimport { ref } from 'vue'\nimport { x } from '~/utils/missing'\nimport { y } from '~/utils/' + name\n",
      },
      true,
    ),
  ).toEqual([]);
});

test("stays silent when the manifest ranks the imported layer below the importer", async () => {
  expect(
    await run(
      { "layers/top/app/utils/top.ts": "import { tool } from '../../../base/app/utils/other'\n" },
      true,
    ),
  ).toEqual([]);
});

test("stays silent on app code overriding a base layer file", async () => {
  expect(await run({ "app/utils/own.ts": tool })).toEqual([]);
});

test.each(["~/utils/brand", "~/utils/brand.js"])(
  "does not mistake the layer-local %s for an app import",
  async (specifier) => {
    const found = await run(
      {
        "layers/base/app/utils/brand.ts": tool,
        "layers/base/app/utils/own.ts": `import { tool } from '${specifier}'\n`,
      },
      true,
    );
    expect(found).toEqual([]);
  },
);

test.each(["~/utils/brand", "@/utils/brand", "~~/app/utils/brand"])(
  "reports %s as an app import when the manifest turns layer aliases off",
  async (specifier) => {
    const found = await run(
      { "layers/base/app/utils/own.ts": `import { tool } from '${specifier}'\n` },
      {
        localLayerAliases: false,
        aliases: { "~": "app", "@": "app", "~~": ".", "@@": "." },
      },
    );
    expect(found.map(({ file, confidence }) => ({ file, confidence }))).toEqual([
      { file: "layers/base/app/utils/own.ts", confidence: "proven" },
    ]);
  },
);

test("stays silent on a folder the current manifest does not list as a layer", async () => {
  const found = await run(
    { "layers/base/app/utils/own.ts": "import { tool } from '../../../../app/utils/brand'\n" },
    { autoRegisteredLayers: ["base", "top"], layers: [{ root: "", priority: 0 }] },
  );
  expect(found).toEqual([]);
});

test("falls back to relative-only imports after restoring local layer aliases without preparing again", async () => {
  const found = await run(
    {
      "nuxt.config.ts":
        "export default defineNuxtConfig({ experimental: { localLayerAliases: false } })\n",
      "layers/base/app/utils/brand.ts": tool,
      "layers/base/app/utils/own.ts":
        "import { tool as local } from '~/utils/brand'\nimport { tool as app } from '../../../../app/utils/brand'\n",
    },
    { localLayerAliases: false, aliases: { "~": "app" } },
    config,
  );
  expect(found.map(({ confidence, text }) => ({ confidence, text }))).toEqual([
    { confidence: "heuristic-high", text: "'../../../../app/utils/brand'" },
  ]);
});

test.each([
  "import type { Tool } from '../../../top/app/utils/top'",
  "export type { Tool } from '../../../top/app/utils/top'",
])("stays silent on the type-only %s", async (source) => {
  const found = await run({ "layers/base/app/utils/own.ts": `${source}\n` }, true);
  expect(found).toEqual([]);
});

test.each([
  "import { tool, type Tool } from '../../../top/app/utils/top'",
  "import { type Tool } from '../../../top/app/utils/top'",
])("still reports %s, which can survive type stripping", async (source) => {
  const found = await run({ "layers/base/app/utils/own.ts": `${source}\n` }, true);
  expect(found).toHaveLength(1);
});

test("layer upward imports run in the Strict Preset only", () => {
  const id = noUpwardLayerImport.meta.id;
  expect(nuxtRulePack.presets.recommended).not.toContain(id);
  expect(nuxtRulePack.presets.strict).toContain(id);
});
