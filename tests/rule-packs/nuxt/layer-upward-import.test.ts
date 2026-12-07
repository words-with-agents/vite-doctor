import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { join, relative } from "pathe";
import { defineDoctorExtension, defineRulePack, runDoctor } from "../../../src/core/index.ts";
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

async function run(extra: Record<string, string>, manifest = false) {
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
      });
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
  ["import { brandName } from '~/utils/brand'", "'~/utils/brand'"],
  ["import { brandName } from '../../../../app/utils/brand'", "'../../../../app/utils/brand'"],
  ["export { brandName } from '~~/app/utils/brand'", "'~~/app/utils/brand'"],
  ["const brand = await import('~/utils/brand')", "'~/utils/brand'"],
])("reports a base layer importing the app: %s", async (source, text) => {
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
