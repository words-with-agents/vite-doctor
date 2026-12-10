import { expect, test } from "vite-plus/test";
import { nitroRulePack } from "../../src/rule-packs/nitro/index.js";
import { piniaRulePack } from "../../src/rule-packs/pinia/index.js";
import nuxtRulePack from "../../src/rule-packs/nuxt/rules/nuxt/index.js";
import typescriptRulePack from "../../src/rule-packs/typescript/rules/index.js";
import viteRulePack from "../../src/rule-packs/vite/rules/index.js";
import vueRulePack from "../../src/rule-packs/vue/rules/vue/index.js";
import {
  diagnosticsCollectionSource,
  getDiagnosticDocuments,
  getRuleDocuments,
  rulesCollectionSource,
} from "./source.js";

test("TS0001 run and verify instructions show opt-in config before the CLI filter", async () => {
  const ruleId = "typescript/evidence/no-chained-type-assertions";
  const rule = getRuleDocuments().find((item) => item.id === ruleId)!;
  const diagnostic = getDiagnosticDocuments().find((item) => item.code === "TS0001")!;
  const pages = [
    await rulesCollectionSource.getItem(rule.key),
    await diagnosticsCollectionSource.getItem(diagnostic.key),
  ];
  const command = `pnpm vite-doctor . --rules ${ruleId}`;
  for (const page of pages) {
    expect(page).toContain(command);
    const setup = page.split(command)[0];
    expect(setup).toContain(`"${ruleId}": "warn"`);
    expect(setup).toContain("doctor.config.json");
    expect(setup).toContain("does not enable");
  }
});

test("Vitest run and verify instructions show opt-in config before the CLI filter", async () => {
  const rules = getRuleDocuments().filter(
    (rule) => rule.framework === "vitest" && rule.id.startsWith("vitest/mocks/"),
  );
  expect(rules).toHaveLength(2);
  for (const rule of rules) {
    const diagnostic = getDiagnosticDocuments().find((item) => item.ruleId === rule.id)!;
    const sections = [
      (await rulesCollectionSource.getItem(rule.key)).split("## Run this rule")[1],
      (await diagnosticsCollectionSource.getItem(diagnostic.key)).split("## Verify the fix")[1],
    ];
    for (const section of sections) {
      const command = `pnpm vite-doctor . --rules ${rule.id}`;
      expect(section).toContain(command);
      const setup = section.split(command)[0];
      expect(setup).toContain(`"${rule.id}": "warn"`);
      expect(setup).toContain("doctor.config.json");
      expect(setup).toContain("does not enable");
    }
  }
});

test("Vitest test rules run through the Strict Preset", async () => {
  for (const rule of getRuleDocuments().filter((item) => item.id.startsWith("vitest/tests/"))) {
    expect(await rulesCollectionSource.getItem(rule.key), rule.id).toContain(
      `pnpm vite-doctor . --extends auto,vitest/strict --rules ${rule.id}`,
    );
  }
});

test("Strict-only Nitro rule pages run the rule through the Strict Preset", async () => {
  const recommended = new Set(nitroRulePack.presets.recommended);
  const strictOnly = (nitroRulePack.presets.strict ?? []).filter((id) => !recommended.has(id));
  expect(strictOnly).toContain("nitro/structure/prefer-server-utils");

  for (const rule of getRuleDocuments().filter((item) => item.framework === "nitro")) {
    const markdown = await rulesCollectionSource.getItem(rule.key);
    const command = strictOnly.includes(rule.id)
      ? `pnpm vite-doctor . --framework nitro --extends auto,nitro/strict --rules ${rule.id}`
      : `pnpm vite-doctor . --framework nitro --rules ${rule.id}`;
    expect(markdown, rule.id).toContain(command);
  }
});

test("Strict-only Nuxt rule commands survive combined preset discovery", async () => {
  const recommended = new Set(nuxtRulePack.presets.recommended);
  const strictOnly = (nuxtRulePack.presets.strict ?? []).filter((id) => !recommended.has(id));
  expect(strictOnly).toContain("nuxt/structure/no-stateless-composable");
  for (const rule of getRuleDocuments().filter((item) => strictOnly.includes(item.id))) {
    const markdown = await rulesCollectionSource.getItem(rule.key);
    expect(markdown, rule.id).toContain(
      `pnpm nuxt doctor --extends auto,nuxt/strict --rules ${rule.id}`,
    );
  }
});

test("NUXT0006 run and verify commands enable the Nuxt Image Strict Preset", async () => {
  const ruleId = "nuxt-image/prefer-nuxtimg";
  const rule = getRuleDocuments().find((item) => item.id === ruleId)!;
  const diagnostic = getDiagnosticDocuments().find((item) => item.code === "NUXT0006")!;
  const command = `pnpm vite-doctor . --extends auto,nuxt-image/strict --rules ${ruleId}`;

  expect((await rulesCollectionSource.getItem(rule.key)).split("## Run this rule")[1]).toContain(
    command,
  );
  expect(
    (await diagnosticsCollectionSource.getItem(diagnostic.key)).split("## Verify the fix")[1],
  ).toContain(command);
});

test.each([
  ["pinia", piniaRulePack, "pinia/state/no-action-bypass", "pnpm vite-doctor ."],
  [
    "typescript",
    typescriptRulePack,
    "typescript/performance/no-array-filter-map",
    "pnpm vite-doctor .",
  ],
  ["vite", viteRulePack, "vite/define/no-unused-define", "pnpm vite-doctor . --framework vite"],
  [
    "vue",
    vueRulePack,
    "vue/template/prefer-true-attribute-shorthand",
    "pnpm vite-doctor . --framework vue",
  ],
] as const)(
  "%s commands match actual preset membership",
  async (framework, pack, strictExample, prefix) => {
    const recommended = new Set(pack.presets.recommended);
    expect(pack.presets.strict).toContain(strictExample);
    const documents = getRuleDocuments();
    for (const id of pack.presets.strict ?? []) {
      const rule = documents.find((item) => item.id === id);
      expect(rule, id).toBeDefined();
      const markdown = await rulesCollectionSource.getItem(rule!.key);
      const command = markdown.split("## Run this rule")[1].split("```")[1];
      expect(command.includes(`--extends auto,${framework}/strict`), id).toBe(!recommended.has(id));
      if (id === strictExample)
        expect(command, id).toContain(`${prefix} --extends auto,${framework}/strict --rules ${id}`);
    }
  },
);
