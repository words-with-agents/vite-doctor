import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { describe, expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../../src/doctor.ts";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import {
  piniaRulePack,
  storeNameMatchesId,
  uniqueStoreId,
} from "../../../src/rule-packs/pinia/index.ts";
import { expectedStoreName } from "../../../src/rule-packs/pinia/rules/shared.ts";
import {
  diagnosticsCollectionSource,
  getDiagnosticDocuments,
  getRuleDocuments,
  rulesCollectionSource,
} from "../../../docs/rules/source.ts";

const pinia = { pinia: "^3.0.0" };

function duplicates(files: Record<string, string>) {
  return runProjectFixture({ dependencies: pinia, rules: [uniqueStoreId], files });
}

function names(files: Record<string, string>) {
  return runProjectFixture({ dependencies: pinia, rules: [storeNameMatchesId], files });
}

describe("Pinia lexical bindings", () => {
  test.each(["\u2028", "\u2029"])(
    "preserves Unicode line separator %j in both rules",
    async (separator) => {
      const files = {
        "src/imported.ts": [
          "import { defineStore } from 'pinia'",
          "export const wrong = defineStore('cart', {})",
        ].join(separator),
        "src/auto.ts": ["const unrelated = 1", "export const wrong = defineStore('cart', {})"].join(
          separator,
        ),
      };
      expect((await duplicates(files)).diagnostics).toHaveLength(2);
      expect((await names(files)).diagnostics).toHaveLength(2);
    },
  );

  test.each([
    ["direct", "import { defineStore } from 'pinia'", "defineStore"],
    ["alias", "import { defineStore as store } from 'pinia'", "store"],
    ["namespace", "import * as Pinia from 'pinia'", "Pinia"],
    ["auto-import", "", "defineStore"],
  ])("ignores shadowed %s bindings in both rules", async (_kind, declaration, local) => {
    const call = local === "Pinia" ? "Pinia.defineStore" : local;
    const files = {
      "src/stores/cart.ts": "export const useCartStore = defineStore('cart', {})",
      "src/stores/shadows.ts": [
        declaration,
        `function parameter(${local}: any) { const wrong = ${call}('cart', {}) }`,
        `function variable() { const wrong = ${call}('cart', {}); var ${local}: any }`,
        `{ const ${local}: any = {}; const wrong = ${call}('cart', {}) }`,
        `function declared() { const wrong = ${call}('cart', {}); function ${local}() {} }`,
        `try {} catch (${local}) { const wrong = ${call}('cart', {}) }`,
        `function destructured({ ${local} }: any) { const wrong = ${call}('cart', {}) }`,
      ].join("\n"),
    };
    expect((await duplicates(files)).diagnostics).toEqual([]);
    expect((await names(files)).diagnostics).toEqual([]);
    files["src/stores/shadows.ts"] +=
      `\nfunction unshadowed() { const wrong = ${call}('cart', {}) }`;
    expect((await duplicates(files)).diagnostics).toHaveLength(2);
    expect((await names(files)).diagnostics).toHaveLength(1);
  });

  test("preserves TypeScript assertions and JSX while resolving bindings", async () => {
    const result = await names({
      "src/assertion.ts":
        "import { defineStore } from 'pinia'; const wrong = <unknown>defineStore('cart', {})",
      "src/component.tsx":
        "import { defineStore } from 'pinia'; const view = <div />; const wrong = defineStore('cart', {})",
    });
    expect(result.diagnostics).toHaveLength(2);
  });

  test("resolves shadowing in Vue scripts and preserves file locations", async () => {
    const files = {
      "src/stores/cart.ts": "export const useCartStore = defineStore('cart', {})",
      "src/Store.vue": `<template><div /></template>
<script setup lang="ts">
import { defineStore } from 'pinia'
const useCartStore = defineStore('cart', {})
function shadow(defineStore: any) { const wrong = defineStore('cart', {}) }
</script>`,
    };
    const result = await duplicates(files);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics.find((item) => item.file.endsWith(".vue"))?.range?.line).toBe(4);
    expect((await names(files)).diagnostics).toEqual([]);
  });
});

describe("pinia/stores/unique-store-id", () => {
  test("reports every definition of a duplicated id and points at the other file", async () => {
    const result = await duplicates({
      "src/stores/cart.ts":
        "import { defineStore } from 'pinia'\nexport const useCartStore = defineStore('cart', () => ({}))\n",
      "src/stores/checkout.ts":
        "import { defineStore } from 'pinia'\nexport const useCheckoutStore = defineStore('cart', {\n  state: () => ({ step: 1 }),\n})\n",
    });

    expect(result.diagnostics).toHaveLength(2);
    const [cart, checkout] = result.diagnostics.toSorted((a, b) => a.file.localeCompare(b.file));
    expect(cart).toMatchObject({
      code: "PINIA0001",
      ruleId: "pinia/stores/unique-store-id",
      severity: "error",
      confidence: "heuristic-medium",
      range: { line: 2, column: 41 },
    });
    expect(cart!.file.endsWith("src/stores/cart.ts")).toBe(true);
    expect(cart!.why).toContain("src/stores/checkout.ts:2:");
    expect(cart!.related).toEqual([
      expect.objectContaining({ file: checkout!.file, range: checkout!.range }),
    ]);
    expect(cart!.diagnostic.sources).toEqual([
      "src/stores/cart.ts:2:41",
      `src/stores/checkout.ts:${checkout!.range!.line}:${checkout!.range!.column}`,
    ]);
    expect(checkout!.why).toContain("src/stores/cart.ts:2:41");
    expect(checkout!.diagnostic.fix).toContain('store "cart"');
  });

  test("compares the object form id with the string form", async () => {
    const result = await duplicates({
      "src/stores/a.js":
        "import { defineStore } from 'pinia'\nexport const useCartStore = defineStore({ id: 'cart', state: () => ({}) })\n",
      "src/stores/b.js":
        "import { defineStore } from 'pinia'\nexport const useOtherStore = defineStore(`cart`, () => ({}))\n",
    });
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "PINIA0001",
      "PINIA0001",
    ]);
  });

  test("recognizes auto-imported, aliased, namespace, and SFC definitions", async () => {
    const result = await duplicates({
      "stores/auto.ts": "export const useUserStore = defineStore('user', () => ({}))\n",
      "stores/alias.ts":
        "import { defineStore as store } from 'pinia'\nexport const useUser = store('user', {})\n",
      "stores/namespace.ts":
        "import * as Pinia from 'pinia'\nexport const useUser2 = Pinia.defineStore('user', {})\n",
      "components/Inline.vue":
        "<script lang=\"ts\">\nimport { defineStore } from 'pinia'\nexport const useInline = defineStore('user', {})\n</script>\n<template><div /></template>\n",
    });
    expect(result.diagnostics).toHaveLength(4);
    expect(result.diagnostics.every((diagnostic) => diagnostic.related?.length === 3)).toBe(true);
  });

  test("ignores unique, dynamic, and non-Pinia ids", async () => {
    const result = await duplicates({
      "src/stores/cart.ts":
        "import { defineStore } from 'pinia'\nexport const useCartStore = defineStore('cart', () => ({}))\n",
      "src/stores/checkout.ts":
        "import { defineStore } from 'pinia'\nexport const useCheckoutStore = defineStore('checkout', () => ({}))\n",
      "src/stores/dynamic.ts":
        "import { defineStore } from 'pinia'\nconst id = 'cart'\nexport const a = defineStore(id, () => ({}))\nexport const b = (name: string) => defineStore(`cart-${name}`, () => ({}))()\n",
      "src/other/local.ts":
        "import { defineStore } from './define-store'\nexport const fake = defineStore('cart', {})\n",
      "src/other/declared.ts":
        "function defineStore(id: string, value: unknown) { return value }\nexport const fake = defineStore('cart', {})\n",
    });
    expect(result.diagnostics).toEqual([]);
  });

  test("ignores test, fixture, and spec files", async () => {
    const result = await duplicates({
      "src/stores/cart.ts":
        "import { defineStore } from 'pinia'\nexport const useCartStore = defineStore('cart', () => ({}))\n",
      "tests/cart.ts":
        "import { defineStore } from 'pinia'\nexport const useMock = defineStore('cart', () => ({}))\n",
      "src/fixtures/cart.ts":
        "import { defineStore } from 'pinia'\nexport const useFixture = defineStore('cart', () => ({}))\n",
      "src/stores/cart.spec.ts":
        "import { defineStore } from 'pinia'\nexport const useSpec = defineStore('cart', () => ({}))\n",
    });
    expect(result.diagnostics).toEqual([]);
  });

  test("compares ids only within the workspace packages that load both stores", async () => {
    const store = (id: string) =>
      `import { defineStore } from 'pinia'\nexport const useStore = defineStore('${id}', () => ({}))\n`;
    const manifest = (name: string, dependencies: Record<string, string> = {}) =>
      JSON.stringify({ name, dependencies: { ...pinia, ...dependencies } });
    const result = await duplicates({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "packages/stores/package.json": manifest("@acme/stores"),
      "packages/stores/src/cart.ts": store("cart"),
      "apps/web/package.json": manifest("web", { "@acme/stores": "workspace:*" }),
      "apps/web/src/stores/user.ts": store("user"),
      "apps/web/src/stores/cart.ts": store("cart"),
      "apps/admin/package.json": manifest("admin"),
      "apps/admin/src/stores/user.ts": store("user"),
      "apps/admin/src/stores/session.ts": store("user"),
      "apps/admin/src/stores/cart.ts": store("cart"),
    });
    const relative = (file: string) => file.slice(file.search(/\/(apps|packages)\//) + 1);
    expect(result.diagnostics.map((item) => relative(item.file)).sort()).toEqual([
      "apps/admin/src/stores/session.ts",
      "apps/admin/src/stores/user.ts",
      "apps/web/src/stores/cart.ts",
      "packages/stores/src/cart.ts",
    ]);
    const shared = result.diagnostics.find((item) =>
      item.file.endsWith("packages/stores/src/cart.ts"),
    );
    expect(shared?.diagnostic.sources).toEqual([
      "packages/stores/src/cart.ts:2:37",
      "apps/web/src/stores/cart.ts:2:37",
    ]);
    expect(shared?.why).toContain("Workspace package apps/web can load both.");
  });

  test.each([
    [
      "relative import",
      {},
      "import { useStore as useShared } from '../../../packages/stores/cart'",
      2,
    ],
    [
      "workspace alias",
      { "shared-stores": "workspace:@acme/stores@*" },
      "import { useStore as useShared } from 'shared-stores'",
      2,
    ],
    [
      "registry dependency",
      { "@acme/stores": "2.0.0" },
      "import { useStore as useShared } from '@acme/stores'",
      0,
    ],
    [
      "type-only import",
      {},
      "import type { useStore as Shared } from '../../../packages/stores/cart'",
      0,
    ],
    [
      "type-only inline import",
      {},
      "import { type Cart } from '../../../packages/stores/cart'\nexport type LocalCart = Cart",
      0,
    ],
    [
      "type-only inline re-export",
      {},
      "export { type Cart } from '../../../packages/stores/cart'",
      0,
    ],
    [
      "mixed import",
      {},
      "import { type Cart, useStore } from '../../../packages/stores/cart'\nexport const load = (): Cart => useStore()",
      2,
    ],
    [
      "mixed re-export",
      {},
      "export { type Cart, useStore } from '../../../packages/stores/cart'",
      2,
    ],
    ["side-effect import", {}, "import '../../../packages/stores/cart'", 2],
    [
      "build config import",
      {},
      "import { buildConfig } from '../../packages/stores/cart'\nexport default buildConfig",
      0,
      "apps/web/vite.config.ts",
    ],
  ] as const)(
    "uses local load evidence for a %s",
    async (_label, dependencies, source, count, importer?: string) => {
      const store =
        "import { defineStore } from 'pinia'\nexport const useStore = defineStore('cart', () => ({}))\n";
      const result = await duplicates({
        "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
        "packages/stores/package.json": JSON.stringify({ name: "@acme/stores", version: "1.0.0" }),
        "packages/stores/cart.ts": `${store}export type Cart = object\nexport const buildConfig = {}\n`,
        "apps/web/package.json": JSON.stringify({
          name: "web",
          dependencies: { ...pinia, ...dependencies },
        }),
        "apps/web/src/cart.ts": store,
        [importer ?? "apps/web/src/main.ts"]: source,
      });
      expect(result.diagnostics).toHaveLength(count);
    },
  );

  test("resolves each app's own @ alias before pairing its stores", async () => {
    const store = (id: string) =>
      `import { defineStore } from 'pinia'\nexport const useStore = defineStore('${id}', () => ({}))\n`;
    const viteConfig = [
      "import { fileURLToPath } from 'node:url'",
      "import { defineConfig } from 'vite'",
      "export default defineConfig({ resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } } })",
    ].join("\n");
    const app = (name: string) => ({
      [`apps/${name}/package.json`]: JSON.stringify({ name, dependencies: pinia }),
      [`apps/${name}/vite.config.ts`]: viteConfig,
      [`apps/${name}/src/settings.ts`]: "export default {}",
      [`apps/${name}/src/main.ts`]: "import settings from '@/settings'\nexport { settings }",
      [`apps/${name}/src/store/modules/app/settings.ts`]: store("appSettings"),
    });
    const result = await duplicates({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
      ...app("admin"),
      ...app("web"),
      "apps/web/src/store/modules/app/preferences.ts": store("appSettings"),
    });
    expect(result.diagnostics.map((item) => item.file.replace(/^.*\/apps\//, "")).sort()).toEqual([
      "web/src/store/modules/app/preferences.ts",
      "web/src/store/modules/app/settings.ts",
    ]);
  });

  test("follows a linked dependency transitively without the workspace protocol", async () => {
    const store =
      "import { defineStore } from 'pinia'\nexport const useStore = defineStore('cart', () => ({}))\n";
    await withProject(
      pinia,
      {
        "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
        "packages/stores/package.json": JSON.stringify({ name: "@acme/stores", version: "1.0.0" }),
        "packages/stores/cart.ts": store,
        "packages/ui/package.json": JSON.stringify({
          name: "@acme/ui",
          dependencies: { "@acme/stores": "^1.0.0" },
        }),
        "apps/web/package.json": JSON.stringify({
          dependencies: { ...pinia, "@acme/ui": "workspace:*" },
        }),
        "apps/web/cart.ts": store,
      },
      async (root) => {
        const scope = join(root, "packages/ui/node_modules/@acme");
        mkdirSync(scope, { recursive: true });
        symlinkSync(join(root, "packages/stores"), join(scope, "stores"), "junction");
        const result = await runViteDoctor({
          root,
          framework: "vue",
          cache: false,
          rules: uniqueStoreId.meta.id,
        });
        expect(result.diagnostics.filter(({ code }) => code === "PINIA0001")).toHaveLength(2);
      },
    );
  });

  test("does not name one loader when the related stores have separate loaders", async () => {
    const store =
      "import { defineStore } from 'pinia'\nexport const useStore = defineStore('cart', () => ({}))\n";
    const manifest = JSON.stringify({ dependencies: { ...pinia, "@acme/stores": "workspace:*" } });
    const result = await duplicates({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "packages/stores/package.json": JSON.stringify({ name: "@acme/stores" }),
      "packages/stores/cart.ts": store,
      "apps/web/package.json": manifest,
      "apps/web/cart.ts": store,
      "apps/admin/package.json": manifest,
      "apps/admin/cart.ts": store,
    });
    expect(result.diagnostics).toHaveLength(3);
    const shared = result.diagnostics.find((item) => item.file.endsWith("packages/stores/cart.ts"));
    expect(shared?.related?.map((item) => item.file)).toEqual([
      expect.stringMatching(/apps\/admin\/cart\.ts$/),
      expect.stringMatching(/apps\/web\/cart\.ts$/),
    ]);
    expect(shared?.why).not.toContain("Workspace package");
  });
});

describe("pinia/stores/store-name-matches-id", () => {
  test("reports a composable name that does not match the id", async () => {
    const result = await names({
      "src/stores/cart.ts":
        "import { defineStore } from 'pinia'\nexport const useBasket = defineStore('cart', () => ({}))\n",
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "PINIA0002",
        ruleId: "pinia/stores/store-name-matches-id",
        severity: "info",
        range: expect.objectContaining({ line: 2, column: 14 }),
      }),
    ]);
    expect(result.diagnostics[0]!.diagnostic.fix).toContain('"useCartStore"');
  });

  test("reads options, setup, and object-form definitions", async () => {
    const result = await names({
      "src/stores/a.ts":
        "import { defineStore } from 'pinia'\nexport const useA = defineStore({ id: 'cart', state: () => ({}) })\nexport const useB = defineStore('cart', { state: () => ({}) })\nexport const useC = defineStore('cart', () => ({}))\n",
    });
    expect(result.diagnostics.map((diagnostic) => diagnostic.range?.line)).toEqual([2, 3, 4]);
  });

  test("accepts conventional names for kebab, snake, camel, and Store-suffixed ids", async () => {
    const result = await names({
      "src/stores/names.ts": [
        "import { defineStore } from 'pinia'",
        "export const useCartStore = defineStore('cart', () => ({}))",
        "export const useShoppingCartStore = defineStore('shopping-cart', () => ({}))",
        "export const useUserSettingsStore = defineStore('user_settings', () => ({}))",
        "export const useAuthSessionStore = defineStore('authSession', () => ({}))",
        "export const useUIStore = defineStore('ui', () => ({}))",
        "export const useProfileStore = defineStore('profileStore', () => ({}))",
        "export const useTypedStore = defineStore('typed', () => ({})) as unknown",
      ].join("\n"),
    });
    expect(result.diagnostics).toEqual([]);
  });

  test("skips dynamic ids, unbound calls, and non-Pinia defineStore", async () => {
    const result = await names({
      "src/stores/skip.ts":
        "import { defineStore } from 'pinia'\nconst id = 'cart'\nexport const useBasket = defineStore(id, () => ({}))\nexport const useDynamic = defineStore(`cart-${id}`, () => ({}))\nexport default defineStore('cart', () => ({}))\n",
      "src/other/local.ts":
        "import { defineStore } from './local-store'\nexport const useBasket = defineStore('cart', {})\n",
    });
    expect(result.diagnostics).toEqual([]);
  });

  test("derives the conventional name from the id", () => {
    expect(expectedStoreName("cart")).toBe("useCartStore");
    expect(expectedStoreName("shopping-cart")).toBe("useShoppingCartStore");
    expect(expectedStoreName("shoppingCart")).toBe("useShoppingCartStore");
    expect(expectedStoreName("user_settings")).toBe("useUserSettingsStore");
    expect(expectedStoreName("cartStore")).toBe("useCartStore");
  });
});

describe("pinia rule pack", () => {
  test("activates for pinia and @pinia/nuxt with composed presets", () => {
    expect(piniaRulePack.name).toBe("vite-doctor/pinia");
    expect(piniaRulePack.activation).toEqual({ packages: ["pinia", "@pinia/nuxt"] });
    expect(piniaRulePack.presets.recommended).not.toContain(storeNameMatchesId.meta.id);
    expect(piniaRulePack.presets.recommended).toEqual([
      "pinia/stores/unique-store-id",
      "pinia/stores/no-circular-setup-state-read",
      "pinia/state/no-store-destructure",
    ]);
    expect(piniaRulePack.presets.recommended).not.toContain("pinia/stores/no-module-scope-store");
    expect(piniaRulePack.presets.strict?.toSorted()).toEqual([
      "pinia/state/no-action-bypass",
      "pinia/state/no-store-destructure",
      "pinia/stores/no-circular-setup-state-read",
      "pinia/stores/no-module-scope-store",
      "pinia/stores/no-unreturned-setup-state",
      "pinia/stores/store-name-matches-id",
      "pinia/stores/unique-store-id",
    ]);
  });

  test("runs through the Vite Doctor distribution only for Pinia projects", async () => {
    const files = {
      "src/stores/cart.ts":
        "import { defineStore } from 'pinia'\nexport const useBasket = defineStore('cart', () => ({}))\n",
      "src/stores/checkout.ts":
        "import { defineStore } from 'pinia'\nexport const useCheckoutStore = defineStore('cart', () => ({}))\n",
    };
    const piniaCodes = (result: { diagnostics: Array<{ code: string }> }) =>
      result.diagnostics
        .map((diagnostic) => diagnostic.code)
        .filter((code) => code.startsWith("PINIA"))
        .sort();

    await withProject({ vue: "^3.5.0", pinia: "^3.0.0" }, files, async (root) => {
      const recommended = await runViteDoctor({ root, framework: "vue", cache: false });
      expect(piniaCodes(recommended)).toEqual(["PINIA0001", "PINIA0001"]);
      const strict = await runViteDoctor({
        root,
        framework: "vue",
        cache: false,
        extends: ["auto", "pinia/strict"],
      });
      expect(piniaCodes(strict)).toEqual(["PINIA0001", "PINIA0001", "PINIA0002", "PINIA0002"]);
    });

    await withProject({ nuxt: "^4.0.0", "@pinia/nuxt": "^0.11.0" }, files, async (root) => {
      const nuxt = await runViteDoctor({ root, framework: "nuxt", cache: false });
      expect(piniaCodes(nuxt)).toEqual(["PINIA0001", "PINIA0001"]);
    });

    await withProject({ vue: "^3.5.0" }, files, async (root) => {
      const withoutPinia = await runViteDoctor({ root, framework: "vue", cache: false });
      expect(piniaCodes(withoutPinia)).toEqual([]);
    });
  });

  test("reports state a setup store changes but does not return under the strict preset only", async () => {
    const files = {
      "src/stores/search.ts":
        "import { defineStore } from 'pinia'\nimport { ref } from 'vue'\nexport const useSearchStore = defineStore('search', () => {\n  const query = ref('')\n  function setQuery(value: string) {\n    query.value = value\n  }\n  return { setQuery }\n})\n",
    };
    await withProject({ vue: "^3.5.0", pinia: "^3.0.0" }, files, async (root) => {
      const auto = await runViteDoctor({ root, framework: "vue", cache: false });
      expect(auto.diagnostics.map((item) => item.code)).not.toContain("PINIA0007");
      const strict = await runViteDoctor({
        root,
        framework: "vue",
        cache: false,
        extends: ["auto", "pinia/strict"],
      });
      expect(strict.diagnostics.map((item) => item.code)).toContain("PINIA0007");
    });
  });

  test("documents every rule and diagnostic code", async () => {
    const documents = getRuleDocuments().filter((rule) => rule.framework === "pinia");
    expect(documents.map((rule) => [rule.id, rule.path, rule.diagnosticCodes])).toEqual([
      ["pinia/state/no-action-bypass", "/pinia/rules/state/no-action-bypass", ["PINIA0004"]],
      [
        "pinia/stores/no-circular-setup-state-read",
        "/pinia/rules/stores/no-circular-setup-state-read",
        ["PINIA0003"],
      ],
      [
        "pinia/stores/no-module-scope-store",
        "/pinia/rules/stores/no-module-scope-store",
        ["PINIA0006"],
      ],
      [
        "pinia/state/no-store-destructure",
        "/pinia/rules/state/no-store-destructure",
        ["PINIA0005"],
      ],
      [
        "pinia/stores/no-unreturned-setup-state",
        "/pinia/rules/stores/no-unreturned-setup-state",
        ["PINIA0007"],
      ],
      [
        "pinia/stores/store-name-matches-id",
        "/pinia/rules/stores/store-name-matches-id",
        ["PINIA0002"],
      ],
      ["pinia/stores/unique-store-id", "/pinia/rules/stores/unique-store-id", ["PINIA0001"]],
    ]);
    const page = await rulesCollectionSource.getItem(documents[6]!.key);
    expect(page).toContain("defineStore('checkout'");
    const cyclePage = await rulesCollectionSource.getItem(documents[1]!.key);
    expect(cyclePage).toContain("https://pinia.vuejs.org/cookbook/composing-stores.html");
    const diagnosticPages = getDiagnosticDocuments().filter((diagnostic) =>
      diagnostic.code.startsWith("PINIA"),
    );
    expect(
      await Promise.all(
        diagnosticPages.map((diagnostic) => diagnosticsCollectionSource.getItem(diagnostic.key)),
      ),
    ).toEqual([
      expect.stringContaining(
        "pnpm vite-doctor . --extends auto,pinia/strict --rules pinia/state/no-action-bypass",
      ),
      expect.stringContaining(
        "pnpm vite-doctor . --rules pinia/stores/no-circular-setup-state-read",
      ),
      expect.stringContaining(
        "pnpm vite-doctor . --extends auto,pinia/strict --rules pinia/stores/no-module-scope-store",
      ),
      expect.stringContaining("pnpm vite-doctor . --rules pinia/state/no-store-destructure"),
      expect.stringContaining(
        "pnpm vite-doctor . --extends auto,pinia/strict --rules pinia/stores/no-unreturned-setup-state",
      ),
      expect.stringContaining(
        "pnpm vite-doctor . --extends auto,pinia/strict --rules pinia/stores/store-name-matches-id",
      ),
      expect.stringContaining("pnpm vite-doctor . --rules pinia/stores/unique-store-id"),
    ]);
    expect(
      getDiagnosticDocuments()
        .filter((diagnostic) => diagnostic.code.startsWith("PINIA"))
        .map((diagnostic) => [diagnostic.code, diagnostic.rulePath]),
    ).toEqual([
      ["PINIA0004", "/pinia/rules/state/no-action-bypass"],
      ["PINIA0003", "/pinia/rules/stores/no-circular-setup-state-read"],
      ["PINIA0006", "/pinia/rules/stores/no-module-scope-store"],
      ["PINIA0005", "/pinia/rules/state/no-store-destructure"],
      ["PINIA0007", "/pinia/rules/stores/no-unreturned-setup-state"],
      ["PINIA0002", "/pinia/rules/stores/store-name-matches-id"],
      ["PINIA0001", "/pinia/rules/stores/unique-store-id"],
    ]);
  });
});

async function withProject(
  dependencies: Record<string, string>,
  files: Record<string, string>,
  run: (root: string) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), "vite-doctor-pinia-"));
  try {
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module", dependencies }));
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("accepts IDs already in use<Id>Store form without hiding mismatches", async () => {
  const result = await names({
    "app/stores/useServicesStore.ts": `export const useServicesStore = defineStore("useServicesStore", () => {
  const servicesData = ref([])
  return { servicesData }
})`,
    "app/stores/useSettingsStore.ts": `export const useSettingsStore = defineStore("useSettingsStore", () => {
  const colourScheme = ref("system")
  return { colourScheme }
})`,
    "app/stores/useURLStore.ts": 'export const useURLStore = defineStore("useURLStore", {})',
    "app/stores/wrong.ts": 'export const useBasket = defineStore("useCartStore", {})',
  });

  expect(result.diagnostics.map(({ suggestion }) => suggestion)).toEqual([
    'Rename "useBasket" to "useCartStore" and update its call sites, or change the store id to match the composable.',
  ]);
});
