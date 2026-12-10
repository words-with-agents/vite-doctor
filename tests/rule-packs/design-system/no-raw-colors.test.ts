import { symlink } from "node:fs/promises";
import { join } from "pathe";
import { expect, test } from "vite-plus/test";
import { defineDoctorExtension, defineRulePack, runDoctor } from "../../../src/core/index.ts";
import {
  noFixedColors,
  noHandPairedColors,
  noRawColors,
  noRawStatusColors,
} from "../../../src/rule-packs/design-system/index.ts";
import { fixedColorConsequence } from "../../../src/rule-packs/design-system/rules/copy.ts";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { colorUtility } from "../../../src/rule-packs/design-system/rules/tailwind.ts";
import { findingFor, sites, withLabels } from "./sites.ts";
import { withFixture } from "../nuxt/nuxt-modern-rules-fixture.ts";

const tailwind = { tailwindcss: "^4.0.0" };
const theme =
  '@import "tailwindcss";\n@theme { --color-primary: #3b82f6; --color-muted: #f4f4f5; }\n';

test("keeps both suggestions but omits conflicting edits to one class literal", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/App.vue": '<template><div class="text-blue-500 border border-blue-500" /></template>',
    },
  });
  expect(result.diagnostics).toHaveLength(1);
  const [finding] = result.diagnostics;
  expect(finding.suggestion).toContain("text-primary");
  expect(finding.related?.[0]?.message).toContain("border-primary");
  expect(finding.fix).toBeNull();
});

test.each([
  ['@import "tailwindcss" prefix(tw); @theme static { --color-brand: #123456; }', ""],
  [":root { --color-brand: #123456; }", ""],
  [":root { --color-brand: #123456; }", "--color-brand: #f00;"],
])("does not name a source-only paint token (%s, %s)", async (css, override) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "fixtures/theme.css": css,
      "src/App.vue": `<template><svg><rect fill="#123456" /></svg></template>
<style>.example { ${override} color: #123456; }</style>`,
    },
  });
  expect(result.diagnostics).toHaveLength(2);
  for (const diagnostic of result.diagnostics) {
    expect(diagnostic.suggestion).not.toContain("var(--color-brand)");
    expect(diagnostic.suggestion).toContain("theme variable with the same color");
  }
});

test.each(['style="fill:#ff0000"', "", ':fill="paint"'])(
  "does not infer monochrome paint with another shape (%s)",
  async (attribute) => {
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: tailwind,
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: {
        "src/styles.css": theme,
        "src/App.vue": `<template><svg><rect fill="#123456" /><rect ${attribute} /></svg></template>`,
      },
    });
    const diagnostic = sites(result.diagnostics).find((item) => item.why.includes("#123456"));
    expect(diagnostic?.suggestion).not.toContain("Use currentColor");
    expect(diagnostic?.suggestion).toContain('Replace fill="#123456" on this shape');
  },
);

test("recognizes declared color utilities, not size or width utilities, as dark counterparts", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noRawStatusColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": `${theme}@theme { --text-mini: 10px; }`,
      "src/App.vue": `<template>
  <div class="bg-red-500 dark:bg-primary" />
  <div class="text-red-500 dark:text-mini" />
  <div class="dark:border-zinc-700 border" />
</template>`,
    },
  });
  expect(sites(result.diagnostics)).toMatchObject([
    { code: "DS0011", why: expect.stringContaining("only through its hand-written dark: pair") },
    { code: "DS0012", why: expect.stringContaining(fixedColorConsequence) },
    { code: "DS0012", why: expect.stringContaining("The color applies only in dark mode") },
  ]);
});

test("keeps Nuxt UI dark counterparts on the same color utility", async () => {
  const result = await runProjectFixture({
    framework: "nuxt",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "app/assets/theme.css": '@import "tailwindcss";',
      "app/Box.vue": `<template>
  <div class="ring ring-red-500 dark:ring-offset-primary" />
  <div class="ring-offset-blue-500 dark:ring-offset-muted" />
  <div class="ring-green-500 dark:ring-primary" />
</template>`,
    },
  });
  const why = (name: string) => findingFor(result.diagnostics, name)?.why;
  expect(why("ring-red-500")).toContain(fixedColorConsequence);
  expect(why("ring-offset-blue-500")).toContain("only through its hand-written dark: pair");
  expect(why("ring-green-500")).toContain("only through its hand-written dark: pair");
});

test.each([
  ["^3.4.0", "@tailwind base;"],
  ["^4.0.0", '@import "tailwindcss";'],
])(
  "does not group near colors or assume Tailwind's variables are emitted (%s)",
  async (version, css) => {
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: { tailwindcss: version },
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: {
        "src/styles.css": `${css}\n:root { --color-exact: #b3d4fc; }`,
        "src/App.vue": `<template><div /></template>
<style>
.example { color: #fff; background: #fdfeff; border: 1px solid #b2d4fc; outline: 1px solid #b3d4fc; }
</style>`,
      },
    });
    const [finding] = result.diagnostics;
    expect(sites(result.diagnostics)).toHaveLength(4);
    for (const suggestion of [
      finding.suggestion,
      ...finding.related!.map((site) => site.message),
    ]) {
      expect(suggestion).toContain("var(--color-<name>)");
      expect(suggestion).not.toContain("Use the same variable");
    }
  },
);

test("does not recommend a token available only in another selector", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": `${theme}
.unrelated { --color-local: #123456; }
:root { --color-alias: var(--color-local); }
.sample::after { content: "--color-example: #123456;"; }`,
      "src/App.vue": `<template><div class="example" /></template>
<style>.example { color: #123456; }</style>`,
    },
  });
  expect(sites(result.diagnostics)[0]?.suggestion).toContain("var(--color-<name>)");
});

// harlan-zw/requestindexing.com layers/pro-gsc/app/components/pro/ProGscControlBar.vue:468
const controlBar = [
  "<template>",
  '  <button type="button" class="w-full rounded-md text-mini text-muted">Clear</button>',
  "</template>",
  "",
].join("\n");

// harlan-zw/requestindexing.com layers/pro-saas/app/components/ProLiveWorkDetails.vue:20
const liveWork = [
  "<template>",
  `  <span class="size-1.5 shrink-0 rounded-full" :class="activity.phase === 'running' ? 'bg-primary motion-safe:animate-pulse' : activity.phase === 'paused' ? 'bg-warning' : 'bg-dimmed'" aria-hidden="true" />`,
  "</template>",
  "",
].join("\n");

const nuxtConfig = (layers: string[]) =>
  `export default defineNuxtConfig({\n  extends: [${layers.map((layer) => `'${layer}'`).join(", ")}],\n})\n`;

const installedLayers = {
  "node_modules/@nuxtseo/pro-search/package.json": '{ "name": "@nuxtseo/pro-search" }\n',
  "node_modules/@nuxtseo/pro-search/nuxt.config.ts": nuxtConfig(["@nuxtseo/design-system"]),
  "node_modules/@nuxtseo/design-system/package.json": '{ "name": "@nuxtseo/design-system" }\n',
  "node_modules/@nuxtseo/design-system/nuxt.config.ts":
    "export default defineNuxtConfig({ css: ['~~/node_modules/@nuxtseo/design-system/css/global.css'] })\n",
  "node_modules/@nuxtseo/design-system/css/global.css":
    ":root {\n  --ui-text-dimmed: oklch(47.5% 0.052 292);\n}\n.text-mini {\n  @apply text-[10px];\n}\n",
};

const layeredApp = (
  layers: string[],
  { config = nuxtConfig(layers), installed = {} as Record<string, string> } = {},
) =>
  runProjectFixture({
    framework: "nuxt",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "nuxt.config.ts": config,
      "layers/core/app/assets/css/og-theme.css": theme,
      "layers/pro-gsc/nuxt.config.ts": "export default defineNuxtConfig({})\n",
      "layers/pro-gsc/app/components/pro/ProGscControlBar.vue": controlBar,
      "layers/pro-saas/nuxt.config.ts": "export default defineNuxtConfig({})\n",
      "layers/pro-saas/app/components/ProLiveWorkDetails.vue": liveWork,
      ...installed,
    },
  });

const undeclared = (result: Awaited<ReturnType<typeof layeredApp>>) =>
  sites(result.diagnostics).map((d) => [
    d.file!.slice(d.file!.indexOf("layers/")),
    (
      d.why.match(/^"([^"]+)" is not a declared/) ??
      d.why.match(/^Doctor could not find a declaration for "([^"]+)"/)
    )?.[1],
  ]);

test("reads the classes a package layer declares instead of calling them undeclared", async () => {
  const result = await layeredApp(
    ["./layers/pro-gsc", "./layers/pro-saas", "./layers/core", "@nuxtseo/pro-search"],
    { installed: installedLayers },
  );
  expect(undeclared(result)).toEqual([
    ["layers/pro-saas/app/components/ProLiveWorkDetails.vue", "bg-dimmed"],
  ]);
  expect(sites(result.diagnostics)[0]!.why).not.toContain("Evidence is partial");
});

test("reports an undeclared class with partial evidence when a package layer is not installed", async () => {
  const result = await layeredApp(["./layers/pro-gsc", "./layers/pro-saas", "@nuxtseo/pro-search"]);
  expect(undeclared(result)).toEqual([
    ["layers/pro-gsc/app/components/pro/ProGscControlBar.vue", "text-mini"],
    ["layers/pro-saas/app/components/ProLiveWorkDetails.vue", "bg-dimmed"],
  ]);
  for (const diagnostic of result.diagnostics) {
    expect(diagnostic.why).toContain(
      'Evidence is partial: Doctor could not read these Nuxt layers or their extends: "@nuxtseo/pro-search"',
    );
    expect(diagnostic.confidence).toBe("heuristic-low");
  }
});

test("finds package layers reached through a local layer", async () => {
  const result = await layeredApp([], {
    installed: {
      ...installedLayers,
      "app/components/ControlBar.vue": controlBar,
      "layers/pro-gsc/nuxt.config.ts": nuxtConfig(["@nuxtseo/pro-search"]),
    },
  });
  expect(undeclared(result)).toEqual([
    ["layers/pro-saas/app/components/ProLiveWorkDetails.vue", "bg-dimmed"],
  ]);
});

test.each([
  ["bg-slate-800 dark:hover:bg-primary", "hover:text-gray-100"],
  ["bg-slate-800 dark:bg-transparent", "text-gray-100"],
  ["bg-slate-800 dark:[background:transparent]", "text-gray-100"],
  ["bg-slate-800 bg-cover bg-[url(/surface.svg)]", "text-gray-100"],
  ["bg-white hover:bg-white/90", "text-slate-950"],
  ["bg-slate-800 bg-white", "text-gray-100"],
  ["bg-[#0008]", "text-gray-100"],
  ["bg-[rgb(0_0_0/0.5)]", "text-gray-100"],
  ["bg-[light-dark(black,white)]", "text-gray-100"],
  ["bg-[color:var(--surface)]", "text-gray-100"],
])("keeps the foreground on an uncertain surface (%s)", async (background, foreground) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/App.vue": `<template><div class="${background} ${foreground}" /></template>`,
    },
  });
  expect(result.diagnostics.map(({ why }) => why)).toContainEqual(
    expect.stringMatching(new RegExp(`^"${foreground}"`)),
  );
});

test.each([
  { deny: ["text-red-500"] },
  { contracts: [{ pattern: "^div$", deny: ["text-red-500"] }] },
])("keeps explicit foreground bans on a fixed surface (%j)", async (options) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    config: { rules: { "design-system/no-fixed-colors": ["warn", options] } },
    files: {
      "src/styles.css": theme,
      "src/App.vue": '<template><div class="bg-white text-red-500" /></template>',
    },
  });
  expect(result.diagnostics.map(({ why }) => why)).toEqual([
    expect.stringMatching(/^"text-red-500"/),
  ]);
});

test.each([
  [{}, /not a declared theme color/],
  [
    { message: "Use an approved color for {{className}}." },
    /Use an approved color for text-blue-1000/,
  ],
  [{ settings: { note: "See DESIGN.md." } }, /See DESIGN\.md\./],
])("keeps undeclared palette-shaped tokens in DS0002 (%j)", async (options, wording) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors],
    config: { rules: { "design-system/no-raw-colors": ["warn", options] } },
    files: {
      "src/styles.css": theme,
      "src/App.vue": '<template><div class="text-blue-1000 bg-slate-800" /></template>',
    },
  });
  expect(sites(result.diagnostics)).toMatchObject([
    { code: "DS0002", why: expect.stringMatching(wording) },
  ]);
});

test.each([
  [
    { message: "Use an approved color for {{className}}." },
    /Use an approved color for bg-slate-800/,
  ],
  [{ settings: { note: "See DESIGN.md." } }, /See DESIGN\.md\./],
])("keeps custom wording on a fixed fill (%j)", async (options, wording) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    config: { rules: { "design-system/no-fixed-colors": ["warn", options] } },
    files: {
      "src/styles.css": theme,
      "src/App.vue": '<template><div class="bg-slate-800" /></template>',
    },
  });
  expect(result.diagnostics.map(({ why }) => why)).toEqual([expect.stringMatching(wording)]);
});

test("only reads registered layer CSS and its stylesheet imports", async () => {
  const result = await layeredApp(["@nuxtseo/pro-search"], {
    installed: {
      ...installedLayers,
      "app/components/Box.vue": '<template><div class="text-mini bg-oops" /></template>',
      "node_modules/@nuxtseo/design-system/css/global.css": '@import "./tokens.css";',
      "node_modules/@nuxtseo/design-system/css/tokens.css": "@layer utilities { .text-mini {} }",
      "node_modules/@nuxtseo/design-system/css/example.css": ".bg-oops {}",
    },
  });
  const box = sites(result.diagnostics).filter((item) => item.file?.endsWith("Box.vue"));
  expect(box).toHaveLength(1);
  expect(box[0]?.why).toContain('"bg-oops"');
});

test("uses the consuming app's aliases for layer CSS registrations", async () => {
  const result = await layeredApp(["@nuxtseo/pro-search"], {
    config:
      "export default defineNuxtConfig({ srcDir: 'client', extends: ['@nuxtseo/pro-search'] })",
    installed: {
      ...installedLayers,
      "client/components/Box.vue":
        '<template><div class="bg-package-only bg-app-only" /></template>',
      "client/assets/theme.css": '@import "~/assets/tokens.css";',
      "client/assets/tokens.css": ".bg-app-only {}",
      "node_modules/@nuxtseo/design-system/nuxt.config.ts":
        "export default defineNuxtConfig({ srcDir: 'layer-src', css: ['~/assets/theme.css'] })",
      "node_modules/@nuxtseo/design-system/layer-src/assets/theme.css": ".bg-package-only {}",
    },
  });
  const box = sites(result.diagnostics).filter((item) => item.file?.endsWith("Box.vue"));
  expect(box.map((item) => item.why)).toEqual([
    expect.stringContaining('"bg-package-only" is not a declared'),
  ]);
});

test.each([
  ["default", "", "", "css", "~~/tokens.css", "tokens.css", "bg-oops"],
  [
    "explicit source",
    "",
    "srcDir: 'layer-src',",
    "layer-src",
    "@/tokens.css",
    "layer-src/tokens.css",
    "bg-oops",
  ],
  [
    "disabled",
    "experimental: { localLayerAliases: false },",
    "",
    "css",
    "~~/tokens.css",
    "tokens.css",
    "text-mini",
  ],
  [
    "unknown source",
    "",
    "srcDir: process.env.LAYER_SRC,",
    "css",
    "~~/tokens.css",
    "tokens.css",
    "both",
  ],
])(
  "resolves nested stylesheet aliases with %s layer settings",
  async (_, appOptions, layerOptions, dir, entry, layerTokens, expected) => {
    const layer = "node_modules/@nuxtseo/design-system";
    const result = await layeredApp(["@nuxtseo/pro-search"], {
      config: `export default defineNuxtConfig({ ${appOptions} srcDir: '.', extends: ['@nuxtseo/pro-search'] })`,
      installed: {
        ...installedLayers,
        "app/components/Box.vue": '<template><div class="text-mini bg-oops" /></template>',
        "tokens.css": ".bg-oops {}",
        [`${layer}/nuxt.config.ts`]: `export default defineNuxtConfig({ ${layerOptions} css: ['~~/${layer}/${dir}/global.css'] })`,
        [`${layer}/${dir}/global.css`]: `@import "${entry}";`,
        [`${layer}/${layerTokens}`]: ".text-mini {}",
      },
    });
    const box = sites(result.diagnostics).filter((item) => item.file?.endsWith("Box.vue"));
    if (expected === "both") {
      expect(box).toHaveLength(2);
      const finding = result.diagnostics.find((item) => item.file?.endsWith("Box.vue"));
      expect(finding?.related).toHaveLength(1);
      expect(finding?.confidence).toBe("heuristic-low");
      expect(finding?.why).toContain("@nuxtseo/design-system (its CSS)");
    } else {
      expect(box.map((item) => item.why)).toEqual([
        expect.stringContaining(`"${expected}" is not a declared`),
      ]);
    }
  },
);

test("does not assume a dot-relative registration is relative to the layer", async () => {
  const result = await layeredApp(["@nuxtseo/pro-search"], {
    installed: {
      ...installedLayers,
      "node_modules/@nuxtseo/design-system/nuxt.config.ts":
        "export default defineNuxtConfig({ css: ['./css/global.css'] })",
    },
  });
  expect(sites(result.diagnostics).find((item) => item.why.includes('"text-mini"'))).toMatchObject({
    confidence: "heuristic-low",
    why: expect.stringContaining("@nuxtseo/design-system (its CSS)"),
  });
});

test("qualifies undeclared classes when a package layer's extends is dynamic", async () => {
  const result = await layeredApp(["@nuxtseo/pro-search"], {
    installed: {
      ...installedLayers,
      "node_modules/@nuxtseo/pro-search/nuxt.config.ts":
        "import layers from './layers'; export default defineNuxtConfig({ extends: layers });",
    },
  });
  expect(sites(result.diagnostics).find((item) => item.why.includes('"text-mini"'))).toMatchObject({
    confidence: "heuristic-low",
    why: expect.stringContaining("@nuxtseo/pro-search (its extends)"),
  });
});

test("qualifies undeclared classes when the app's own extends is dynamic", async () => {
  const result = await layeredApp([], {
    config: "import layers from './layers'; export default defineNuxtConfig({ extends: layers });",
    installed: { ...installedLayers, "app/components/ControlBar.vue": controlBar },
  });
  expect(
    sites(result.diagnostics).find((item) => item.file?.endsWith("app/components/ControlBar.vue")),
  ).toMatchObject({
    confidence: "heuristic-low",
    why: expect.stringContaining("nuxt.config.ts (its extends)"),
    suggestion: "Check the unread layers before changing the class.",
  });
});

test.each([
  ["every layer is local", nuxtConfig(["./layers/pro-gsc", "./layers/core"])],
  [
    "a spread sets other options",
    "export default defineNuxtConfig({\n  ...(process.env.DEV ? { devtools: { enabled: true } } : {}),\n})\n",
  ],
])("still reports an undeclared color class when %s", async (_, config) => {
  const result = await layeredApp([], { config });
  expect(undeclared(result)).toEqual([
    ["layers/pro-gsc/app/components/pro/ProGscControlBar.vue", "text-mini"],
    ["layers/pro-saas/app/components/ProLiveWorkDetails.vue", "bg-dimmed"],
  ]);
  expect(sites(result.diagnostics)[0]!.why).not.toContain("Evidence is partial");
});

// Flo0806/nuxt.care app/components/maintainer/ModuleCard.vue:294-301,
// thunfisch987/otaku-dashboard app/components/GoogleSignIn.vue:197-198,
// wolfstar-project/wolfstar.rocks app/components/app/PreferencesDialog.vue:752,
// alexanderop/second-brain-nuxt app/components/content/Mermaid.vue:196-197,
// Ojansen/co-driver app/components/GearingPlot.vue:334-335
const translucent = [
  '<template><div class="shimmer" /></template>',
  "<style scoped>",
  ".shimmer {",
  "  background:",
  "    linear-gradient(",
  "      100deg,",
  "      transparent 0%,",
  "      rgba(251, 191, 36, 0) 15%,",
  "      rgba(251, 191, 36, 0.45) 50%,",
  "      rgba(251, 191, 36, 0) 85%,",
  "      transparent 100%",
  "    );",
  "}",
  ".google { box-shadow: 0 1px 2px 0 rgba(60, 64, 67, 0.3), 0 1px 3px 1px rgba(60, 64, 67, 0.15); }",
  ".current { background-color: oklch(0% 0 0 / 0.07); }",
  ".mindmap { background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.06); }",
  ".select { background: rgba(34, 211, 238, 0.12); border: 1px solid rgba(34, 211, 238, 0.4); }",
  ".plain { color: #00c16a; }",
  "</style>",
  "",
].join("\n");

const darkVariant = "@custom-variant dark (&:where(.dark, .dark *));\n";
const darkToggle = `document.documentElement.classList.toggle("dark", matchMedia("(prefers-color-scheme: dark)").matches);`;
const nuxtUiConfig = `export default defineNuxtConfig({ modules: ['@nuxt/ui'] });`;

test.each([
  { name: "an explicit class toggle", variant: darkVariant, toggle: darkToggle, pairs: true },
  { name: "only a custom variant", variant: darkVariant },
  {
    name: "only a custom variant and a commented toggle",
    variant: darkVariant,
    toggle: `// ${darkToggle}`,
  },
  { name: "the default media dark variant" },
  {
    name: "a TypeScript module that only reads the dark class",
    variant: darkVariant,
    script: `export function renderRow(row: HTMLElement): boolean {
  row.classList.add("tooltip-row");
  return document.documentElement.classList.contains("dark");
}`,
  },
  {
    name: "a class toggle inside a TypeScript function",
    variant: darkVariant,
    script: `export function applyTheme(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark);
}`,
    pairs: true,
  },
  {
    name: "a class setter in a classic script",
    variant: darkVariant,
    scriptFile: "app/theme.cjs",
    script: `const await = false; if (!await) document.documentElement.classList.add("dark");`,
    pairs: true,
  },
  { name: "an installed Nuxt UI dependency", config: "export default defineNuxtConfig({});" },
  { name: "enabled Nuxt UI color mode", config: nuxtUiConfig, pairs: true },
  {
    name: "disabled Nuxt UI color mode",
    config: `export default defineNuxtConfig({ modules: ['@nuxt/ui'], ui: { colorMode: false } });`,
  },
  {
    name: "Nuxt UI with a custom class suffix",
    config: `export default defineNuxtConfig({ modules: ['@nuxt/ui'], colorMode: { classSuffix: '-mode' } });`,
  },
])(
  "pairs a <style> color with its .dark override under $name",
  async ({ variant, toggle, script, scriptFile = "app/theme.ts", config, pairs }) => {
    const result = await runProjectFixture({
      framework: config ? "nuxt" : "vue",
      dependencies: config ? { ...tailwind, "@nuxt/ui": "^4.0.0" } : tailwind,
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: {
        ...(config ? { "nuxt.config.ts": config } : {}),
        ...(script ? { [scriptFile]: script } : {}),
        "app/styles.css": theme + (variant ?? ""),
        "app/App.vue": `<template><div class="gradient card" /></template>
${toggle ? `<script setup>\n${toggle}\n</script>` : ""}
<style>
.gradient { background-image: linear-gradient(#f8fafc, transparent); }
.dark .gradient { background-image: linear-gradient(#020420, transparent); }
.card { color: #111; }
.dark .card { background-color: #000; }
.title { color: #222; }
.dark .title .icon { color: #ddd; }
</style>`,
      },
    });
    expect(sites(result.diagnostics).map(({ why }) => /color (#\w+)/.exec(why)?.[1])).toEqual(
      pairs ? ["#111", "#222"] : ["#f8fafc", "#111", "#222"],
    );
  },
);

const viteUiConfig = (plugin: string) => `
import { defineConfig } from 'vite';
import nuxtUI from '@nuxt/ui/vite';
export default defineConfig({ plugins: [${plugin}] });`;
const installVueUi = `
import { createApp } from 'vue';
import ui from '@nuxt/ui/vue-plugin';
import App from './App.vue';
createApp(App).use(ui).mount('#app');`;

test.each([
  { name: "default color mode", plugin: "nuxtUI()", entry: installVueUi, pairs: true },
  {
    name: "enabled color mode",
    plugin: "nuxtUI({ colorMode: true })",
    entry: installVueUi.replace(
      "createApp(App).use(ui).mount('#app');",
      "const app = createApp(App); app.use(ui); app.mount('#app');",
    ),
    pairs: true,
  },
  { name: "disabled color mode", plugin: "nuxtUI({ colorMode: false })", entry: installVueUi },
  {
    name: "unknown color mode",
    plugin: "nuxtUI({ ...options })",
    entry: installVueUi,
  },
  { name: "only the runtime plugin", plugin: "", entry: installVueUi },
  { name: "only the Vite plugin", plugin: "nuxtUI()", entry: "" },
  { name: "only an installed dependency", plugin: "", entry: "" },
  {
    name: "a shadowed runtime plugin",
    plugin: "nuxtUI()",
    entry: installVueUi.replace(
      "createApp(App).use(ui).mount('#app');",
      "function mount(ui) { createApp(App).use(ui).mount('#app'); }",
    ),
  },
])("pairs .dark overrides in Nuxt UI for Vue with $name", async ({ plugin, entry, pairs }) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "vite.config.ts": viteUiConfig(plugin),
      "src/main.ts": entry,
      "src/styles.css": theme,
      "src/App.vue": `<template><div class="card" /></template>
<style>
.card { color: #111; }
.dark .card { color: #eee; }
</style>`,
    },
  });
  expect(result.diagnostics.map(({ why }) => /color (#\w+)/.exec(why)?.[1])).toEqual(
    pairs ? [] : ["#111"],
  );
});

test.each([
  ["module", ".dark .card", "", "", true],
  ["scoped", ":global(.dark) .card", "", "", true],
  ["scoped", ".dark .card", "", "", false],
  ["", ".dark .card", " !important", "", true],
  ["", ".dark .card", " !important", " !important", false],
])(
  "respects style mode and priority (%s, %s, %j, %j)",
  async (mode, selector, basePriority, darkPriority, reports) => {
    const result = await runProjectFixture({
      framework: "nuxt",
      dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: {
        "nuxt.config.ts": nuxtUiConfig,
        "app/styles.css": theme,
        "app/App.vue": `<template><div class="card" /></template>
<style ${mode}>
.card { color: #111${basePriority}; }
${selector} { color: #eee${darkPriority}; }
</style>`,
      },
    });
    expect(result.diagnostics.some(({ why }) => why.includes("#111"))).toBe(reports);
  },
);

test("asks for a matching theme variable in a <style> color fix and keeps opacity", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "app/assets/css/main.css":
        '@import "tailwindcss";\n@theme { --color-green-500: #00C16A; --color-green-950: #052E16; --color-glow: var(--glow); }\n:root { --glow: rgba(34, 211, 238, 0.6); }\n',
      "app/components/ModuleCard.vue": translucent,
    },
  });
  const fixes = sites(result.diagnostics).map((d) => [d.range!.line, d.suggestion ?? d.why]);
  const unnamed = (color: string, percent: string) =>
    `Replace ${color} with color-mix(in srgb, var(--color-<name>) ${percent}, transparent), where --color-<name> is a theme variable with the same color, declared in the theme stylesheet if none exists, and the mix keeps its ${percent} opacity.`;
  expect(fixes).toEqual(
    withLabels([
      [9, unnamed("rgba(251, 191, 36, 0.45)", "45%")],
      [
        14,
        `${unnamed("rgba(60, 64, 67, 0.3)", "30%")} Use the same variable for rgba(60, 64, 67, 0.15) in "box-shadow" in this rule, so the colors stay matched.`,
      ],
      [
        14,
        `${unnamed("rgba(60, 64, 67, 0.15)", "15%")} Use the same variable for rgba(60, 64, 67, 0.3) in "box-shadow" in this rule, so the colors stay matched.`,
      ],
      [15, unnamed("oklch(0% 0 0 / 0.07)", "7%")],
      [
        16,
        `${unnamed("rgba(255, 255, 255, 0.03)", "3%")} Use the same variable for rgba(255, 255, 255, 0.06) in "border" in this rule, so the colors stay matched.`,
      ],
      [
        16,
        `${unnamed("rgba(255, 255, 255, 0.06)", "6%")} Use the same variable for rgba(255, 255, 255, 0.03) in "background" in this rule, so the colors stay matched.`,
      ],
      [
        17,
        `${unnamed("rgba(34, 211, 238, 0.12)", "12%")} Use the same variable for rgba(34, 211, 238, 0.4) in "border" in this rule, so the colors stay matched.`,
      ],
      [
        17,
        `${unnamed("rgba(34, 211, 238, 0.4)", "40%")} Use the same variable for rgba(34, 211, 238, 0.12) in "background" in this rule, so the colors stay matched.`,
      ],
      [
        18,
        "Replace #00c16a with var(--color-<name>), where --color-<name> is a theme variable with the same color, declared in the theme stylesheet if none exists.",
      ],
    ]),
  );
});

// chaotic-art/app app/components/common/card/CollectionCard.client.vue:110,
// hslr-s/sun-panel src/views/home/components/AppStarter/index.vue:159
const darkClasses = [
  "<template>",
  '  <div class="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Volume</div>',
  '  <div class="bg-gray-100 dark:text-gray-400">Items</div>',
  '  <div class="p-[5px] rounded-xl overflow-auto border dark:border-zinc-700 bg-slate-200 dark:bg-zinc-900 ">Apps</div>',
  '  <div class="text-[12px] dark:text-red-500">Size is not a color</div>',
  '  <div class="hover:bg-blue-500 dark:hover:bg-[color:#414755]">Typed color</div>',
  "</template>",
  "",
].join("\n");

test("claims a dark: pair only when the class string sets the same color utility for dark mode", async () => {
  const files = { "app/assets/css/main.css": theme, "app/CollectionCard.vue": darkClasses };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files,
  });
  const why = (className: string) => findingFor(result.diagnostics, className)!.why;
  const pairs = result.diagnostics.filter(({ code }) => code === "DS0013");
  const paired = expect.stringContaining("only through its hand-written dark: pair");
  expect(why("text-gray-500")).toEqual(paired);
  expect(findingFor(pairs, "dark:text-gray-400")?.why).toEqual(paired);
  expect(why("bg-gray-100")).toEqual(expect.stringContaining(fixedColorConsequence));
  expect(why("dark:border-zinc-700")).toEqual(
    expect.stringContaining("The color applies only in dark mode"),
  );
  expect(why("bg-slate-200")).toEqual(paired);
  expect(why("dark:bg-zinc-900")).toEqual(paired);
  expect(why("dark:text-red-500")).toContain("The color applies only in dark mode");
  expect(why("hover:bg-blue-500")).toEqual(paired);
});

test("preserves small CSS and SVG alpha values", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": `${theme}\n:root { --color-ink: #003366; }`,
      "src/App.vue": `<template><svg><path fill="#00336680" /><path fill="#fff" /></svg></template>
<style>
.example { color: rgb(0 51 102 / 1e-4); background: rgb(0 51 102 / -10%); }
</style>`,
    },
  });
  expect(result.diagnostics).toHaveLength(3);
  const suggestion = (color: string) =>
    sites(result.diagnostics).find((item) => item.why.includes(color))?.suggestion;
  expect(suggestion("1e-4")).toContain(
    "color-mix(in srgb, var(--color-<name>) 0.01%, transparent)",
  );
  expect(suggestion("#00336680")).toContain("color-mix(in srgb, var(--color-<name>) 50.196");
});

// hslr-s/sun-panel src/icons/500.vue:3, Ojansen/co-driver app/components/cluster/Dial.vue:53,
// pondorasti/duodmv src/components/diagrams/HandSignalsDiagram.tsx:30-35
const illustration = [
  "<template>",
  '  <div class="text-primary">',
  '    <svg viewBox="0 0 400 300" fill="none">',
  '      <mask id="a"><path d="M0 0Z" fill="#fff" /></mask>',
  '      <path d="M0 0Z" fill="#EBEBEB" />',
  '      <path d="M1 1Z" fill="#fff" />',
  '      <path d="M2 2Z" fill="currentColor" />',
  "    </svg>",
  '    <svg viewBox="0 0 24 24"><path d="M3 3Z" fill="#455A64" stroke="#455A64" /></svg>',
  '    <svg viewBox="0 0 200 200">',
  '      <circle cx="100" cy="100" r="96" fill="#0f0f12" stroke="#27272a" stroke-width="1" />',
  "    </svg>",
  '    <svg viewBox="-60 0 120 120">',
  '      <line x1="25" y1="85" x2="-15" y2="85" stroke="#fbbf24" stroke-width="8" />',
  '      <circle cx="-15" cy="85" r="6" fill="#fbbf24" />',
  '      <path d="M4 4Z" fill="#00C16A" />',
  "    </svg>",
  "  </div>",
  "</template>",
  "",
].join("\n");

test("keeps distinct colors in SVG attributes written as JSX expressions", async () => {
  const result = await runProjectFixture({
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/Icon.tsx": `export const Icon = () => (
        <svg><path fill={"#ebebeb"} /><path fill={'#455a64'} /></svg>
      );`,
    },
  });
  expect(result.diagnostics).toHaveLength(2);
  for (const diagnostic of result.diagnostics) {
    expect(diagnostic.suggestion).toContain("The <svg> paints several colors");
  }
});

test("asks for matching SVG theme variables and keeps distinct paints", async () => {
  const files = {
    "src/styles.css":
      '@import "tailwindcss";\n@theme { --color-primary: #3b82f6; --color-green-500: #00C16A; --color-green-950: #052E16; --color-streak-500: #ff9600; }\n',
    "src/icons/500.vue": illustration,
  };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files,
  });
  const unnamed =
    "a theme variable with the same color, declaring --color-<name> in the theme stylesheet if none exists";
  const several =
    "The <svg> paints several colors, so currentColor would give its shapes the same color.";
  expect(sites(result.diagnostics).map((d) => [d.range!.line, d.suggestion ?? d.why])).toEqual(
    withLabels([
      [5, `Replace fill="#EBEBEB" on this shape with ${unnamed}. ${several}`],
      [6, `Replace fill="#fff" on this shape with ${unnamed}. ${several}`],
      [
        9,
        `Use currentColor with a text color class, or ${unnamed}. Use the same variable for the other paint attributes set to #455A64 on line 9, so they stay matched.`,
      ],
      [
        9,
        `Use currentColor with a text color class, or ${unnamed}. Use the same variable for the other paint attributes set to #455A64 on line 9, so they stay matched.`,
      ],
      [11, `Replace fill="#0f0f12" on this shape with ${unnamed}. ${several}`],
      [11, `Replace stroke="#27272a" on this shape with ${unnamed}. ${several}`],
      [
        14,
        `Replace stroke="#fbbf24" on this shape with ${unnamed}. Use the same variable for the other paint attributes set to #fbbf24 on line 15, so they stay matched. ${several}`,
      ],
      [
        15,
        `Replace fill="#fbbf24" on this shape with ${unnamed}. Use the same variable for the other paint attributes set to #fbbf24 on line 14, so they stay matched. ${several}`,
      ],
      [16, `Replace fill="#00C16A" on this shape with ${unnamed}. ${several}`],
    ]),
  );
});

test("skips SVG artwork and keeps themable icons", async () => {
  const svg = (file: string, body: string) => [
    `src/icons/${file}.vue`,
    `<template>\n  <svg viewBox="0 0 1 1">${body}</svg>\n</template>\n`,
  ];
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: Object.fromEntries([
      ["src/styles.css", theme],
      svg("deposit", '<path fill="#ff0000" /><path stroke="#00ff00" />'),
      svg("menu", '<path fill="#ff0000" />'),
      svg("illustration", '<path fill="#ff0000" /><path fill="#00ff00" /><path fill="#0000ff" />'),
      svg(
        "badge",
        '<path fill="url(#a)" /><linearGradient id="a"><stop stop-color="#f00" /><stop stop-color="#0f0" /><stop stop-color="#00f" /></linearGradient>',
      ),
      svg("brand-logo", '<path fill="#ff0000" />'),
      svg("Logo", '<path fill="#ff0000" />'),
      svg("catalog", '<path fill="#ff0000" />'),
    ]),
  });
  expect(sites(result.diagnostics).map((d) => d.file.split("/").pop())).toEqual([
    "catalog.vue",
    "deposit.vue",
    "deposit.vue",
    "menu.vue",
  ]);
});

test("skips a border color on an element that sets no border width, and keeps every other border", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/Toggle.vue": `<template>
  <div class="relative after:border after:border-gray-300 dark:border-gray-600 peer" />
  <div class="border-red-300 dark:border-red-700" />
</template>`,
      "src/Kept.vue": `<template>
  <div class="border border-stone-300 dark:border-stone-600" />
  <div class="border-t-2 border-sky-300" />
  <div class="btn border-teal-300" />
  <div :class="{ border: open }" class="border-pink-300" />
  <div class="after:border-fuchsia-300" />
  <hr class="border-cyan-300">
</template>`,
    },
  });
  expect(
    sites(result.diagnostics).map((d) => [d.file.split("/").pop(), d.why.split('" ')[0].slice(1)]),
  ).toEqual([
    ["Kept.vue", "border-stone-300"],
    ["Kept.vue", "dark:border-stone-600"],
    ["Kept.vue", "border-sky-300"],
    ["Kept.vue", "border-teal-300"],
    ["Kept.vue", "border-pink-300"],
    ["Kept.vue", "after:border-fuchsia-300"],
    ["Kept.vue", "border-cyan-300"],
    ["Toggle.vue", "after:border-gray-300"],
  ]);
});

test("keeps border colors when the start tag cannot establish whether the border paints", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/BaseCard.vue": '<template><div class="border" /></template>',
      "src/App.vue": `<script setup>
import BaseCard from './BaseCard.vue'
</script>
<template>
  <div style="border-width: 1px" class="border-red-300" />
  <div :style="{ borderWidth: '1px' }" class="border-orange-300" />
  <BaseCard class="border-blue-300" />
  <base-card class="border-indigo-300" />
  <div class="card-frame border-green-300" />
  <div class="border-teal-300" v-bind="attrs" />
</template>
<style scoped>.card-frame { border-width: 1px }</style>`,
    },
  });
  expect(sites(result.diagnostics).map((site) => site.why.split('" ')[0].slice(1))).toEqual([
    "border-red-300",
    "border-orange-300",
    "border-blue-300",
    "border-indigo-300",
    "border-green-300",
    "border-teal-300",
  ]);
});

test("keeps border colors when arbitrary or logical utilities may paint the host border", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/App.vue": `<template>
  <div class="border-[length:var(--hairline)] border-pink-300" />
  <div class="border-[0.5vw] border-red-300" />
  <div class="[border-width:3px] border-green-300" />
  <div class="border-bs border-blue-300" />
  <div class="[&amp;:focus]:border border-cyan-300" />
  <div class="[&amp;>*]:border-teal-300" />
  <div class="dark:after:border before:border dark:border-rose-300" />
</template>`,
    },
  });
  expect(sites(result.diagnostics).map((site) => site.why.split('" ')[0].slice(1))).toEqual([
    "border-pink-300",
    "border-red-300",
    "border-green-300",
    "border-blue-300",
    "border-cyan-300",
    "[&>*]:border-teal-300",
  ]);
});

test("requires geometry as well as fixed fills for two-color brand marks", async () => {
  const svg = (file: string, body: string, attributes = "", viewBox = "0 0 68 48") => [
    `src/components/${file}.vue`,
    `<template>\n  <div><svg viewBox="${viewBox}" fill="none"${attributes}>${body}</svg></div>\n</template>\n`,
  ];
  const plate =
    '<path fill="#f00" d="M66.52 7.74c-.78-2.93-2.49-5.23-5.42-6.01C55.79.3 34 0 34 0S12.21.3 6.9 1.73C3.97 2.51 2.27 4.81 1.48 7.74C.05 13.05 0 24 0 24s.05 10.95 1.48 16.26c.78 2.93 2.49 5.23 5.42 6.01C12.21 47.7 34 48 34 48s21.79-.3 27.1-1.73c2.93-.78 4.64-3.08 5.42-6.01C67.95 34.95 68 24 68 24S67.95 13.05 66.52 7.74z" />';
  const play = '<path fill="#fff" d="M45 24 27 14v20" />';
  const insetPlate =
    '<path fill="#f00" d="M66.52 7.74a8 8 0 0 0-5.62-5.66C55.91.74 34 .74 34 .74S12.09.74 7.1 2.08a8 8 0 0 0-5.62 5.66C.14 12.76.14 24 .14 24s0 11.24 1.34 16.26a8 8 0 0 0 5.62 5.66C12.09 47.26 34 47.26 34 47.26s21.91 0 26.9-1.34a8 8 0 0 0 5.62-5.66C67.86 35.24 67.86 24 67.86 24s0-11.24-1.34-16.26z" />';
  const lettering =
    '<path fill="white" d="M350 200V50h30l60 90V50h30v150h-30l-60-90v90z M498 92h30v60q0 20 16 20t16-20V92h30v64q0 44-46 44t-46-44z M608 200l37-56-34-52h30l20 30 20-30h30l-34 52 37 56h-30l-23-33-23 33z M725 92h20V60h28v32h27v25h-27v42q0 16 17 16h10v25h-17q-38 0-38-40v-43h-20z" />';
  const mountains =
    '<path fill="#00DC82" d="M168.303 200h111.522c3.543 0 7.022-.924 10.09-2.679A20.1 20.1 0 0 0 297.3 190a19.86 19.86 0 0 0 2.7-10.001 19.86 19.86 0 0 0-2.709-9.998L222.396 41.429a20.1 20.1 0 0 0-7.384-7.32 20.3 20.3 0 0 0-10.088-2.679c-3.541 0-7.02.925-10.087 2.68a20.1 20.1 0 0 0-7.384 7.32l-19.15 32.896L130.86 9.998a20.1 20.1 0 0 0-7.387-7.32A20.3 20.3 0 0 0 113.384 0c-3.542 0-7.022.924-10.09 2.679a20.1 20.1 0 0 0-7.387 7.319L2.709 170A19.85 19.85 0 0 0 0 179.999c-.002 3.511.93 6.96 2.7 10.001a20.1 20.1 0 0 0 7.385 7.321A20.3 20.3 0 0 0 20.175 200h70.004c27.737 0 48.192-12.075 62.266-35.633l34.171-58.652 18.303-31.389 54.93 94.285h-73.233zm-79.265-31.421-48.854-.011 73.232-125.706 36.541 62.853-24.466 42.01c-9.347 15.285-19.965 20.854-36.453 20.854" />';
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noFixedColors],
    files: Object.fromEntries([
      ["src/styles.css", theme],
      svg("AlertIcon", '<circle fill="#dc2626" /><path fill="#fff" d="M30 8v16m0 8v2" />'),
      svg("RedAlert", '<circle fill="#f00" /><path fill="#fff" d="M30 8v16m0 8v2" />'),
      svg("RecordControl", '<path fill="#f00" d="M0 0H68V48H0Z" />' + play),
      svg("TransformedPlay", plate + play.replace(" d=", ' transform="translate(0 100)" d=')),
      svg(
        "StatusDiagram",
        '<path fill="#00DC82" d="M0 200L100 0l100 200z" />' + lettering,
        ' class="h-6 w-auto"',
        "0 0 800 200",
      ),
      svg("UnusedColor", '<path fill="#f00" color="#fff" d="M45 24 27 14v20" />'),
      svg("Opacity", plate + play.replace(" d=", ' fill-opacity="0.2" d=')),
      svg("OpacityClass", plate + play, ' class="opacity-20"'),
      svg("PlayButton", plate + play),
      svg("InsetPlayButton", insetPlate + '<path fill="#fff" d="M27 34l18-10-18-10z" />'),
      svg("Wordmark", mountains + lettering, ' class="h-6 w-auto"', "0 0 800 200"),
      svg("Plain", '<path fill="#000" /><path fill="#fff" />'),
      svg("TwoBrands", '<path fill="#f00" /><path stroke="#00f" />'),
      svg("Tinted", '<path fill="#f00" /><path fill="currentColor" />'),
      svg("Styled", plate + play, ' style="opacity: 0.2"'),
      svg("Alpha", plate + play.replace("#fff", "#ffffff80")),
      [
        "src/components/DefaultBlack.vue",
        `<template><svg viewBox="0 0 68 48">${plate}${play}<path d="M0 0h8v8z" /></svg></template>`,
      ],
      svg("BoundFill", plate + play.replace('fill="#fff"', `:fill="'#fff'"`)),
      svg("Recolored", plate + play, ' class="fill-red-500"'),
    ]),
  });
  expect(new Set(sites(result.diagnostics).map((d) => d.file.split("/").pop()))).toEqual(
    new Set([
      "AlertIcon.vue",
      "RedAlert.vue",
      "RecordControl.vue",
      "TransformedPlay.vue",
      "StatusDiagram.vue",
      "UnusedColor.vue",
      "Opacity.vue",
      "OpacityClass.vue",
      "Plain.vue",
      "TwoBrands.vue",
      "Tinted.vue",
      "Styled.vue",
      "Alpha.vue",
      "DefaultBlack.vue",
      "BoundFill.vue",
      "Recolored.vue",
    ]),
  );
});

test("recognizes the compact Nuxt outline signature with four separately painted letters", async () => {
  const mountains = 'd="M 23.307 27.4454 H 38.2314 C 38.7076 27.4454 39 27 39 26 L 28 7 L 16 26 Z"';
  const wordmark = `<svg viewBox="0 0 109 28" class="h-6 w-auto" fill="none">
    <path ${mountains} fill="#00DC82" />
    <path d="M 45 27 V 3 H 49 L 60 19 V 3 H 64 V 27 H 60 L 49 11 V 27 Z" fill="white" />
    <path d="M 67 10 H 71 V 20 Q 71 24 74 24 T 77 20 V 10 H 81 V 20 Q 81 28 74 28 T 67 20 Z" fill="white" />
    <path d="M 83 27 L 89 18 L 84 10 H 88 L 91 15 L 95 10 H 99 L 94 18 L 100 27 H 95 L 91 21 L 87 27 Z" fill="white" />
    <path d="M 101 10 H 103 V 5 H 107 V 10 H 109 V 14 H 107 V 27 H 103 V 14 H 101 Z" fill="white" />
  </svg>`;
  const statusDiagram = wordmark.replace(mountains, 'd="M0 27H39L20 0Z"');
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noFixedColors],
    files: {
      "src/styles.css": theme,
      "src/components/IndexExample.vue": `<template><div>${wordmark}</div></template>`,
      "src/components/CompactStatusDiagram.vue": `<template><div>${statusDiagram}</div></template>`,
    },
  });
  expect(sites(result.diagnostics).map((site) => site.file.split("/").pop())).toEqual(
    Array.from({ length: 5 }, () => "CompactStatusDiagram.vue"),
  );
});

test("skips black and white QR fills without exempting other SVGs in QR components", async () => {
  const qr = '<svg viewBox="0 0 1 1"><rect fill="#FFFFFF" /><rect fill="#000000" /></svg>';
  const close = '<svg><path stroke="#ef4444" /></svg>';
  const monochrome = '<svg><path fill="#000000" /></svg>';
  const outlined = '<svg><rect fill="white" stroke="black" /><path fill="black" /></svg>';
  const template = (content: string) => `<template>${content}</template>`;
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/components/modal/qr-code/ModalQRCodeImage.vue": template(qr),
      "src/components/modal/qr-code/Image.vue": template(qr),
      "src/components/modal/qr-code/CloseButton.vue": template(close),
      "src/components/QrCode.vue": template(qr),
      "src/components/ProfileQRCode.vue": template(qr),
      "src/components/QrCodeModal.vue": template(
        `<div>${qr}${close}${monochrome}${outlined}</div>`,
      ),
      "src/components/Qrcodes.vue": template(qr),
      "src/components/Square.vue": template(qr),
    },
  });
  expect(sites(result.diagnostics).map((d) => [d.file.split("/").pop(), d.why])).toEqual([
    ["CloseButton.vue", expect.stringContaining("#ef4444")],
    ["QrCodeModal.vue", expect.stringContaining("#ef4444")],
    ["QrCodeModal.vue", expect.stringContaining("#000000")],
    ["QrCodeModal.vue", expect.stringContaining('fill="white"')],
    ["QrCodeModal.vue", expect.stringContaining('stroke="black"')],
    ["QrCodeModal.vue", expect.stringContaining('fill="black"')],
    ["Qrcodes.vue", expect.stringContaining("#FFFFFF")],
    ["Qrcodes.vue", expect.stringContaining("#000000")],
    ["Square.vue", expect.stringContaining("#FFFFFF")],
    ["Square.vue", expect.stringContaining("#000000")],
  ]);
});

test("skips a wordmark component whose lettering follows the text color", async () => {
  const lettering =
    '<path fill="currentColor" d="M30 2h3v10h-3z M38 2h3v10h-3z M46 2h3v10h-3z M54 2h3v10h-3z" />';
  const wordmark = `<svg viewBox="0 0 64 16"><path fill="#05BDBA" />${lettering}</svg>`;
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/components/Netlify.vue": `<template>${wordmark}</template>`,
      "src/components/Amplify.vue": `<template><svg viewBox="0 0 64 16"><defs><linearGradient id="brand"><stop stop-color="#FF9900" /><stop stop-color="#FFC300" /></linearGradient></defs><path fill="url(#brand)" />${lettering}</svg></template>`,
      "src/components/Cart.vue": `<template>\n  <svg viewBox="0 0 1 1"><path fill="#ff0000" /></svg>\n</template>\n`,
      "src/components/CartWithStatus.vue": `<template><svg viewBox="0 0 64 16" fill="none"><path stroke="currentColor" /><circle fill="#dc2626" /></svg></template>`,
      "src/components/Inbox.vue": `<template><svg viewBox="0 0 64 16"><path d="M0 0h24v16H0z" fill="currentColor" /><circle fill="#dc2626" /></svg></template>`,
      "src/components/Alert.vue": `<template>\n  <svg color="#dc2626" fill="currentColor"><path /></svg>\n</template>\n`,
      "src/components/Card.vue": `<template><div>${wordmark}</div></template>`,
      "src/components/StatusLabel.vue": `<template><svg viewBox="0 0 64 16" color="#dc2626">${lettering}</svg></template>`,
    },
  });
  expect(sites(result.diagnostics).map((d) => d.file.split("/").pop())).toEqual([
    "Alert.vue",
    "Card.vue",
    "Cart.vue",
    "CartWithStatus.vue",
    "Inbox.vue",
    "StatusLabel.vue",
  ]);
});

test("keeps a raw Tailwind palette class inside artwork", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/brand-logo.vue":
        '<template><svg class="text-gray-500"><path fill="#f00" /><path fill="#0f0" /><path fill="#00f" /></svg></template>',
    },
  });
  expect(result.diagnostics).toHaveLength(1);
});

const designDoc = `---
name: Plaza
colors:
  ink: "#1F2348"
  accent: "{colors.ink}"
---

# Design System: Plaza
`;

test.each([
  ["frontmatter", { "DESIGN.md": designDoc }, "rgba(31, 35, 72, 0.07)"],
  [
    "a DESIGN.json canonical color",
    {
      "DESIGN.md": "# Design System\n",
      "DESIGN.json": JSON.stringify({
        extensions: { colorMeta: { ink: { canonical: "oklch(54.6% 0.14 234)" } } },
      }),
    },
    "oklch(54.6% 0.14 234 / 0.2)",
  ],
])(
  "accepts a design doc color in shadows and borders at any opacity (%s)",
  async (_, doc, tint) => {
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: tailwind,
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: {
        ...doc,
        "src/styles.css": theme,
        "src/App.vue": `<template><div class="card" /></template>
<style scoped>
.card {
  box-shadow: 0 2px 8px ${tint}, 0 0 1px rgba(255, 0, 0, 0.5);
  border: 1px solid ${tint};
  outline-color: ${tint};
  background: ${tint};
}
</style>`,
      },
    });
    expect(
      sites(result.diagnostics).map((item) => item.why.match(/color (.+?) in "(.+?)"/)?.slice(1)),
    ).toEqual([
      ["rgba(255, 0, 0, 0.5)", "box-shadow"],
      [tint, "background"],
    ]);
  },
);

test.each([
  ["grouped colors", '  light:\n    surface: "#FAFDF7"', "rgb(250 253 247 / 10%)"],
  ["named tokens", "  accent: ReBeccAPurple", "rgb(102 51 153 / 10%)"],
  ["turns", '  accent: "#00FFFF"', "hsl(0.5turn 100% 50% / 10%)"],
  ["gradians", '  accent: "hsl(200grad 100% 50%)"', "#00ffff1a"],
  ["radians", '  accent: "oklch(60% 0.1 180deg)"', "oklch(60% 0.1 3.141592653589793rad / 10%)"],
])("matches design doc tints declared with %s", async (_, colors, tint) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": `---\ncolors:\n${colors}\n---\n`,
      "src/App.vue": `<template><div class="card" /></template>
<style scoped>.card { border: 1px solid ${tint}; background: ${tint}; }</style>`,
    },
  });
  expect(sites(result.diagnostics).map(({ why }) => why.match(/ in "([^"]+)"/)?.[1])).toEqual([
    "background",
  ]);
  expect(sites(result.diagnostics)[0]?.suggestion).not.toContain('"border"');
});

test("still reports the literal inputs to a static color mix", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": designDoc.replace('  accent: "{colors.ink}"', '  white: "#FFFFFF"'),
      "src/App.vue": `<template><div class="card" /></template>
<style scoped>
.card {
  border: 1px solid color-mix(in srgb, color-mix(in srgb, #1F2348, #FFFFFF), #FFFFFF);
  outline: 1px solid rgb(31 35 72 / 10%);
  box-shadow: 0 0 2px color-mix(in srgb, var(--color-ink), #FFFFFF);
}
</style>`,
    },
  });
  expect(
    sites(result.diagnostics).map(({ why }) => why.match(/color (.+?) in "(.+?)"/)?.slice(1)),
  ).toEqual([
    ["#1F2348", "border"],
    ["#FFFFFF", "border"],
    ["#FFFFFF", "border"],
  ]);
});

const daisyPlugin =
  '@plugin "daisyui" { themes: mylight --default; prefix: "d-"; --color-accent: #123456; }';
const daisyTheme = [
  '@plugin "daisyui/theme" {',
  '  name: "mylight";',
  "  --color-primary: #515271;",
  "  --color-base-100: #ffffff;",
  "  --color-primary-content: #ffffff;",
  "  --color-primary-400: #abcdef;",
  "  --radius-field: 0.5rem;",
  "}",
  "@theme { --color-brand-500: #123456; }",
  "",
].join("\n");

test("counts colors declared in a daisyUI theme @plugin block, not colors declared nowhere", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles/style.css": `@import "tailwindcss";\n${daisyPlugin}\n${daisyTheme}
@plugin "other-plugin" { --color-secondary: #123456; }`,
      "src/App.vue": `<template>
  <div class="border-primary bg-base-100/50 text-primary-content hover:bg-primary/10 text-shadow-primary drop-shadow-primary bg-primary/(--alpha) bg-primary/[var(--alpha)]" />
  <div class="bg-brand-500 bg-brand-400 bg-primary-400 text-accent text-secondary d-btn" />
</template>`,
    },
  });
  expect(
    sites(result.diagnostics)
      .map((d) => d.why.match(/^"([^"]+)" is not a declared/)?.[1])
      .toSorted((a, b) => String(a).localeCompare(String(b))),
  ).toEqual(["bg-brand-400", "bg-primary-400", "text-accent", "text-secondary"]);
});

test("requires the main daisyUI plugin to register custom theme colors", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles/style.css": `@import "tailwindcss";\n${daisyTheme}`,
      "src/App.vue": '<template><div class="border-primary" /></template>',
    },
  });
  expect(sites(result.diagnostics).map((d) => d.why.match(/^"([^"]+)"/)?.[1])).toEqual([
    "border-primary",
  ]);
});

test.each([
  [
    "tailwind.config.ts",
    'import ui from "daisyui"; export default { plugins: [ui({ themes: false })] } satisfies Config;',
    ["bg-primary-400"],
  ],
  [
    "tailwind.config.cjs",
    'const ui = require("daisyui").default; module.exports = { plugins: [ui] };',
    ["bg-primary-400"],
  ],
  [
    "tailwind.config.cjs",
    'module.exports = { plugins: [require("daisyui").default({ themes: false })] };',
    ["bg-primary-400"],
  ],
  [
    "tailwind.config.cjs",
    'const ui = require("daisyui"); module.exports = { plugins: [ui] };',
    ["bg-primary", "bg-primary-400"],
  ],
  [
    "tailwind.config.cjs",
    'module.exports = { plugins: [require("daisyui")({ themes: false })] };',
    ["bg-primary", "bg-primary-400"],
  ],
  [
    "tailwind.config.mjs",
    'import ui from "daisyui"; const unused = { plugins: [ui] }; export default { plugins: [] };',
    ["bg-primary", "bg-primary-400"],
  ],
  [
    "tailwind.config.mjs",
    'import ui from "daisyui"; export default { plugins: [ui], ...otherOptions };',
    ["bg-primary", "bg-primary-400"],
  ],
])("checks registration in the exported plugins of %s (%s)", async (file, config, expected) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, daisyui: "^5.0.0" },
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles/style.css": '@import "tailwindcss";\n@import "./themes/custom.css";',
      "src/styles/themes/custom.css": `@config '../../../${file}';\n${daisyTheme}`,
      [file]: config,
      "src/App.vue": '<template><div class="bg-primary bg-primary-400" /></template>',
    },
  });
  expect(
    sites(result.diagnostics)
      .map((d) => d.why.match(/^"([^"]+)"/)?.[1])
      .toSorted((left, right) => String(left).localeCompare(String(right))),
  ).toEqual(expected);
});

test.each([
  ["./daisy.css", "daisy.css"],
  ["./daisy", "daisy.css"],
  ["./custom theme.css", "custom theme.css"],
])("reads daisyUI theme colors from an import of %s", async (specifier, file) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles/style.css": `@import "tailwindcss";\n@import "${specifier}";\n${daisyPlugin}`,
      [`src/styles/${file}`]: daisyTheme,
      "src/App.vue": '<template><div class="border-primary text-secondary" /></template>',
    },
  });
  expect(sites(result.diagnostics).map((d) => d.why.match(/^"([^"]+)"/)?.[1])).toEqual([
    "text-secondary",
  ]);
});

test("a gradient through three or more hues is artwork, while a two-hue or gray gradient still reports", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/App.vue": `<template>
  <div class="bg-gradient-to-r from-pink-500 via-yellow-400 to-cyan-500" />
  <div class="bg-gradient-to-r from-emerald-300 via-cyan-400 to-blue-600" />
</template>
<style>
.rainbow { background: conic-gradient(from 0deg, #f06, #f90, #ff0, #3c0, #09f, #93f, #f06); }
.duo { background-image: linear-gradient(90deg, #c62be8, #671ce4); }
.gray { background: linear-gradient(#111, #333, #555); }
</style>`,
    },
  });
  expect(
    sites(result.diagnostics).map(({ why }) =>
      why
        .match(/^"([^"]+)"|color (#\w+)/)
        ?.slice(1)
        .join(""),
    ),
  ).toEqual([
    "from-emerald-300",
    "via-cyan-400",
    "to-blue-600",
    "#c62be8",
    "#671ce4",
    "#111",
    "#333",
    "#555",
  ]);
});

test.each([
  ["linear-gradient(#f00, #00f), #0f0", ["#f00", "#00f", "#0f0"]],
  ["linear-gradient(#f00, #00f, #0f0), #fff", ["#fff"]],
  ["linear-gradient(#f00, #00f, #0f0), radial-gradient(#abc, #def)", ["#abc", "#def"]],
  ["linear-gradient(#f00, #0f00, #00f)", ["#f00", "#00f"]],
  ["linear-gradient(#f00, rgb(0 255 0 / 0%), #00f)", ["#f00", "#00f"]],
  ["linear-gradient(#f00, color-mix(in srgb, #00f, #0f0))", ["#f00", "#00f", "#0f0"]],
  ["linear-gradient(hsl(25 100% 50%), #f00, hsl(45 100% 50%), #0ff)", []],
  ["linear-gradient(#f00, hsl(25 100% 50%), hsl(45 100% 50%), #0ff)", []],
  ["linear-gradient(#f00, hsl(340 100% 50%), #0ff)", ["#f00", "hsl(340 100% 50%)", "#0ff"]],
] as const)("reports only non-artwork paint in %s", async (background, expected) => {
  const result = await runProjectFixture({
    framework: "vue",
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: { "src/App.vue": `<style>.sample { background: ${background}; }</style>` },
  });
  expect(
    sites(result.diagnostics).map(({ why }) => why.match(/color (.*?) in "background"/)?.[1]),
  ).toEqual(expected);
});

test.each([
  [
    "from-pink-500 from-yellow-400 to-cyan-500",
    ["from-pink-500", "from-yellow-400", "to-cyan-500"],
  ],
  [
    "from-pink-500 via-yellow-400/0 to-cyan-500",
    ["from-pink-500", "via-yellow-400/0", "to-cyan-500"],
  ],
  [
    "from-pink-500 via-yellow-400/[0%] to-cyan-500",
    ["from-pink-500", "via-yellow-400/[0%]", "to-cyan-500"],
  ],
  [
    "from-pink-500 from-[#fff] via-yellow-400 to-cyan-500",
    ["from-pink-500", "via-yellow-400", "to-cyan-500"],
  ],
  ["from-pink-500 from-10% via-yellow-400/50 to-cyan-500", []],
  ["from-pink-500 from-20% via-yellow-400 to-cyan-500", []],
  ["from-pink-500 from-[20%] via-yellow-400 to-cyan-500", []],
  ["from-pink-500 via-yellow-400 via-[40px] to-cyan-500", []],
  ["from-pink-500 via-yellow-400 to-cyan-500 to-[calc(100%-1rem)]", []],
  ["from-pink-500 via-yellow-400 to-cyan-500 to-[length:var(--end)]", []],
  [
    "from-pink-500 from-[var(--stop)] via-yellow-400 to-cyan-500",
    ["from-pink-500", "via-yellow-400", "to-cyan-500"],
  ],
] as const)("requires one visible class per gradient stop in %s", async (stops, expected) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/App.vue": `<template><div class="bg-linear-to-r ${stops}" /></template>`,
    },
  });
  expect(sites(result.diagnostics).map(({ why }) => why.match(/^"([^"]+)"/)?.[1])).toEqual(
    expected,
  );
});

test("colorUtility matches drop-shadow only against its own tokens", () => {
  expect(colorUtility("drop-shadow-regal", new Set(["shadow-regal"]))).toBeUndefined();
  expect(colorUtility("drop-shadow-regal", new Set(["regal"]))).toEqual({
    utility: "drop-shadow",
    value: "regal",
  });
  expect(colorUtility("text-shadow-regal", new Set(["shadow-regal"]))).toBeDefined();
});

test("accepts palette classes whose name and value DESIGN.md declares, and names the drift otherwise", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": `---
colors:
  slate-600: "#475569"
  slate-900: "#1e293b"
  white: "#ffffff"
---

Console Slate is the neutral family; slate-400 is used for captions.
`,
      "src/styles.css": theme,
      "src/App.vue": `<template>
  <p class="text-slate-600 dark:text-white bg-slate-600/50 bg-slate-600/(--alpha) bg-slate-600/[var(--alpha)] text-slate-400 bg-slate-900 text-gray-600" />
</template>`,
    },
  });
  expect(sites(result.diagnostics).map(({ why }) => why)).toEqual([
    '"bg-slate-900" uses base color #0f172b, but DESIGN.md declares slate-900 as #1e293b. The utility\'s color token differs from the documented token.',
    expect.stringMatching(/^"text-slate-400" uses the raw Tailwind palette/),
    expect.stringMatching(/^"text-gray-600" uses the raw Tailwind palette/),
  ]);
  expect(result.diagnostics[0].suggestion).toContain("--color-slate-900: #1e293b");
  expect(result.diagnostics[0].fix).toBeNull();
});

test("stays quiet on the neutral family and focus ring hue DESIGN.md prose names", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": `---
colors:
  slate-900: "#1e293b"
---

### Neutral

- **Console Slate**: Dark shell and deep surface family.
- **Content Slate**: Body text, borders, and dividers.

### Components

- **Focus:** Azure/blue ring with offset.
`,
      "src/styles.css": theme,
      "src/App.vue": `<template>
  <p class="text-slate-400 border-slate-200 dark:border-slate-700 bg-slate-900" />
  <p class="focus:ring-blue-500 focus-visible:ring-blue-500/20" />
  <p class="ring-blue-500 hover:ring-blue-500 focus:ring-red-500" />
  <p class="text-blue-500" />
  <p class="text-gray-500" />
</template>`,
    },
  });
  expect(
    sites(result.diagnostics)
      .map(({ why }) => why.split('" ')[0].slice(1))
      .toSorted(),
  ).toEqual([
    "bg-slate-900",
    "focus:ring-red-500",
    "hover:ring-blue-500",
    "ring-blue-500",
    "text-blue-500",
    "text-gray-500",
  ]);
});

const documentedRoleBans = ["text-slate-400", "focus:ring-blue-500"];

test.each([
  { deny: documentedRoleBans },
  { contracts: [{ pattern: "^div$", deny: documentedRoleBans }] },
])("keeps explicit bans on documented palette roles (%j)", async (options) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    config: { rules: { "design-system/no-fixed-colors": ["warn", options] } },
    files: {
      "DESIGN.md": "## Neutral\n\nConsole Slate is the neutral family.\n\nFocus: blue ring.",
      "src/styles.css": theme,
      "src/App.vue": `<template><div class="${documentedRoleBans.join(" ")}" /></template>`,
    },
  });
  expect(
    sites(result.diagnostics)
      .map(({ why }) => why.split('" ')[0].slice(1))
      .toSorted(),
  ).toEqual(documentedRoleBans.toSorted());
});

test.each([
  ["Use a blue focus ring on red buttons.", ["focus:ring-red-500"]],
  ["Focus: keep red labels legible.", ["focus:ring-blue-500", "focus:ring-red-500"]],
  ["Use a focus outline in blue on red buttons.", ["focus:ring-red-500"]],
  ["Focus: the ring should be blue.", ["focus:ring-red-500"]],
  ["Focus — use a blue ring.", ["focus:ring-red-500"]],
  ["Focus - the ring should be blue on red buttons.", ["focus:ring-red-500"]],
  ["Focus — keep red labels legible.", ["focus:ring-blue-500", "focus:ring-red-500"]],
  ["Focus: use a blue ring on red ring-shaped buttons.", ["focus:ring-red-500"]],
  ["Focus: pair the red ring icon with a blue focus outline.", ["focus:ring-red-500"]],
  ["The focus ring is blue paint on the mockup.", ["focus:ring-blue-500", "focus:ring-red-500"]],
  ["Use a blue focus ring, not a red focus ring.", ["focus:ring-blue-500", "focus:ring-red-500"]],
  ["Use a blue/red focus ring.", []],
  ["The ring should be blue.", ["focus:ring-blue-500", "focus:ring-red-500"]],
] as const)(
  "only accepts hues assigned to a focus ring or outline (%s)",
  async (prose, reported) => {
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: tailwind,
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: {
        "DESIGN.md": prose,
        "src/styles.css": theme,
        "src/App.vue": '<template><p class="focus:ring-blue-500 focus:ring-red-500" /></template>',
      },
    });
    expect(
      sites(result.diagnostics)
        .map(({ why }) => why.split('" ')[0].slice(1))
        .toSorted(),
    ).toEqual(reported);
  },
);

test("keeps neutral headings scoped to their Markdown container", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": `## Neutral

> Content Slate.
>
> ## Notes

Use Zinc for dividers.

## Components

> ## Neutral
>
> Use Stone for text.

Use gray for captions.
`,
      "src/styles.css": theme,
      "src/App.vue":
        '<template><p class="text-slate-400 text-zinc-400 text-stone-400 text-gray-500" /></template>',
    },
  });
  expect(sites(result.diagnostics).map(({ why }) => why.split('" ')[0].slice(1))).toEqual([
    "text-gray-500",
  ]);
});

test.each([
  ["Use Tailwind's neutral family.", 0],
  ["Use the `neutral` palette.", 0],
  ["Slate is the neutral family.", 1],
] as const)(
  "recognizes neutral as a palette name only when explicit (%s)",
  async (prose, count) => {
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: tailwind,
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: {
        "DESIGN.md": `## Neutral\n\n${prose}`,
        "src/styles.css": theme,
        "src/App.vue": '<template><p class="text-neutral-400" /></template>',
      },
    });
    expect(sites(result.diagnostics)).toHaveLength(count);
  },
);

test("ignores neutral and focus sentences that forbid the color or sit outside their section", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": `# Design

## Neutral

Never use stone.

## Notes

Slate is used for captions. Don't draw a focus ring in blue.
`,
      "src/styles.css": theme,
      "src/App.vue":
        '<template><p class="text-stone-400 text-slate-400 focus:ring-blue-500" /></template>',
    },
  });
  expect(sites(result.diagnostics)).toHaveLength(3);
});

test("reports DESIGN.md drift once per declared name, with every other site related", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": '---\ncolors:\n  slate-900: "#1e293b"\n---\n',
      "src/styles.css": theme,
      "src/A.vue": '<template><p class="bg-slate-900" /></template>',
      "src/B.vue": '<template><p class="bg-slate-900 text-slate-900" /></template>',
    },
  });
  expect(result.diagnostics).toHaveLength(1);
  const [drift] = result.diagnostics;
  expect(drift.file).toMatch(/A\.vue$/);
  expect(drift.related?.map(({ file, message }) => [file.split("/").pop(), message])).toEqual([
    ["B.vue", expect.stringMatching(/^"bg-slate-900" uses base color/)],
    ["B.vue", expect.stringMatching(/^"text-slate-900" uses base color/)],
  ]);
  expect(drift.fix).toBeNull();
});

test("groups by the resolved DESIGN.md declaration when workspace apps share a theme", async () => {
  const packages = Object.fromEntries(
    ["a", "b", "c"].flatMap((name) => [
      [`apps/${name}/package.json`, JSON.stringify({ name, dependencies: tailwind })],
      [`apps/${name}/components.json`, JSON.stringify({ tailwind: { css: "../../theme.css" } })],
      [`apps/${name}/App.vue`, '<template><p class="bg-slate-900" /></template>'],
    ]),
  );
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      ...packages,
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
      "theme.css": theme,
      "DESIGN.md": '---\ncolors:\n  slate-900: "#1e293b"\n---\n',
      "apps/b/DESIGN.md": '---\ncolors:\n  slate-900: "#29354b"\n---\n',
    },
  });
  expect(result.diagnostics).toMatchObject([
    {
      file: expect.stringMatching(/apps\/a\/App.vue$/),
      suggestion: expect.stringContaining("--color-slate-900: #1e293b"),
      related: [{ file: expect.stringMatching(/apps\/c\/App.vue$/) }],
    },
    {
      file: expect.stringMatching(/apps\/b\/App.vue$/),
      suggestion: expect.stringContaining("--color-slate-900: #29354b"),
    },
  ]);
});

test.each([
  ["#1e293b", ":root { --color-slate-900: #1e293b; }", undefined],
  ["#0f172b", ":root { --color-slate-900: #1e293b; }", /base color #1e293b/],
  ["#0f172b", "@theme { --color-slate-900: initial; }", /uses the raw Tailwind palette/],
  ["#0f172b", "@theme { --color-*: initial; }", /uses the raw Tailwind palette/],
  ["#0f172b", ".dark { --color-slate-900: #1e293b; }", /uses the raw Tailwind palette/],
  ["#0f172b", ":root { --color-slate-900: var(--app-slate); }", /uses the raw Tailwind palette/],
  [
    "#1e293b80",
    ":root { --color-slate-900: rgb(30 41 59 / 50%); }",
    /base color rgb\(30 41 59 \/ 50%\), but/,
  ],
])("uses project evidence for %s with %s", async (documented, css, expected) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": `---\ncolors:\n  slate-900: "${documented}"\n---\n`,
      "src/styles.css": `${theme}@import "./palette.css";`,
      "src/palette.css": css,
      "src/App.vue": '<template><div class="bg-slate-900" /></template>',
    },
  });
  expect(sites(result.diagnostics).map(({ why }) => why)).toEqual(
    expected ? [expect.stringMatching(expected)] : [],
  );
});

test("compares base-token alpha independently of the class opacity modifier", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": '---\ncolors:\n  slate-600: "#47556980"\n---\n',
      "src/styles.css": theme,
      "src/App.vue": '<template><div class="bg-slate-600/50" /></template>',
    },
  });
  expect(sites(result.diagnostics).map(({ why }) => why)).toEqual([
    expect.stringMatching(/base color #[\da-f]{6}, but DESIGN.md declares slate-600 as #47556980/),
  ]);
});

test.each([
  ['@plugin "daisyui/index.js" { themes: light --default; }', []],
  ['@plugin "@acme/palette";', ['"bg-slate-600" uses the raw Tailwind palette']],
])("reads a source(none) entry with %s", async (plugin, expected) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": '---\ncolors:\n  slate-600: "#475569"\n---\n',
      "src/styles.css": `@import 'tailwindcss' source(none);
@source '../';
@source inline('text-blue-500');
${plugin}
@plugin "daisyui/theme" { name: "light"; default: true; --color-primary: #515271; }
`,
      "src/App.vue": '<template><div class="bg-slate-600" /></template>',
    },
  });
  expect(sites(result.diagnostics).map(({ why }) => why.slice(0, expected[0]?.length))).toEqual(
    expected,
  );
});

test("a line suppression on one drifted use leaves the other uses reported", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "DESIGN.md": '---\ncolors:\n  slate-900: "#1e293b"\n---\n',
      "src/styles.css": theme,
      "src/App.vue": `<template>
  <!-- doctor-disable-next-line design-system/no-raw-colors -- intentional -->
  <div class="bg-slate-900" />
  <p class="text-slate-900" />
</template>`,
    },
  });
  expect(sites(result.diagnostics).map(({ why }) => why.match(/^"([^"]+)"/)?.[1])).toEqual([
    "text-slate-900",
  ]);
});

test("a fixed background with its own fixed text is not reported, and its other paints are", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/App.vue": `<template>
  <div class="bg-slate-800 text-slate-200 hover:text-white" />
  <div class="bg-slate-900 dark:bg-slate-100 text-gray-50" />
  <div class="bg-gray-950/50 text-gray-100" />
  <div class="hover:bg-gray-900 text-gray-300" />
  <div class="bg-gray-900 border border-gray-700" />
  <div class="hover:bg-slate-800 hover:text-gray-100" />
  <div class="bg-white text-red-500" />
  <div class="bg-[#123456] text-red-500" />
  <div class="text-blue-500" />
</template>`,
    },
  });
  expect(sites(result.diagnostics).map(({ why }) => why.match(/^"([^"]+)"/)?.[1])).toEqual([
    "text-gray-50",
    "bg-slate-900",
    "dark:bg-slate-100",
    "text-gray-100",
    "bg-gray-950/50",
    "text-gray-300",
    "bg-gray-900",
    "text-blue-500",
  ]);
});

test.each(["bg-cover", "dark:bg-center", "hover:bg-no-repeat!"])(
  "keeps reporting a fixed fill that carries the background layout utility %s",
  async (layout) => {
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: tailwind,
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: {
        "src/styles.css": theme,
        "src/App.vue": `<template><div class="bg-slate-800 ${layout}" /></template>`,
      },
    });
    expect(sites(result.diagnostics).map(({ why }) => why.match(/^"([^"]+)"/)?.[1])).toEqual([
      "bg-slate-800",
    ]);
  },
);

test.each([
  ["@nuxt/ui", "^2.18.2"],
  ["@nuxt/ui-pro", "^1.4.0"],
])(
  "reads gray-* as Nuxt UI 2's theme alias (%s)",
  async (name, version) => {
    const result = await runProjectFixture({
      framework: "nuxt",
      dependencies: { tailwindcss: "^3.4.0", [name]: version },
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: {
        "nuxt.config.ts": `export default defineNuxtConfig({ modules: [${name === "@nuxt/ui" ? '"@nuxt/ui"' : '["@nuxt/ui-pro", {}]'}] })`,
        "tailwind.config.ts":
          "export default { darkMode: 'class', content: ['./components/**/*.vue'] }\n",
        "assets/css/tailwind.css": "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n",
        "components/Quote.vue": `<template>
  <p class="text-gray-900 dark:text-white" />
  <div class="bg-gray-50 dark:bg-gray-800" />
  <span class="dark:text-gray-100" />
  <header class="bg-gray-800" />
  <i class="text-red-500" />
  <div :class="['bg-gray-50', 'dark:bg-gray-800']" />
  <div :class="enabled ? 'bg-gray-50' : 'dark:bg-gray-800'" />
</template>`,
      },
    });
    expect(
      sites(result.diagnostics).map((d) => [d.range!.line, d.why.match(/^"([^"]+)"/)?.[1]]),
    ).toEqual([
      [5, "bg-gray-800"],
      [6, "text-red-500"],
      [8, "bg-gray-50"],
    ]);
    const fixed = result.diagnostics[0]!;
    expect(fixed.why).toContain("By default, each shade stays the same in dark mode");
    expect(fixed.why).not.toContain("no theme change reaches it");
    expect(fixed.suggestion).toContain('If "bg-gray-800" has no dark-mode counterpart');
  },
  30_000,
);

test.each([
  ["^3.0.0", '["@nuxt/ui"]'],
  ["^2.18.2", '["@nuxtjs/tailwindcss"]'],
])(
  "keeps gray-* raw with Nuxt UI %s and modules %s",
  async (version, modules) => {
    const result = await runProjectFixture({
      framework: "nuxt",
      dependencies: { tailwindcss: "^3.4.0", "@nuxt/ui": version },
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: {
        "nuxt.config.ts": `export default defineNuxtConfig({ modules: ${modules} })`,
        "tailwind.config.ts":
          "export default { darkMode: 'class', content: ['./components/**/*.vue'] }\n",
        "assets/css/tailwind.css": "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n",
        "components/Quote.vue": `<template>
  <div class="bg-gray-50 dark:bg-gray-800" />
  <span class="text-gray-500" />
</template>`,
      },
    });
    expect(sites(result.diagnostics).map((d) => d.why.match(/^"([^"]+)"/)?.[1])).toEqual([
      "bg-gray-50",
      "dark:bg-gray-800",
      "text-gray-500",
    ]);
    expect(sites(result.diagnostics)[2]!.why).toContain(fixedColorConsequence);
  },
  30_000,
);

const grayLayerFixture = {
  "nuxt.config.ts": 'export default defineNuxtConfig({ extends: ["./base"] })',
  "unrelated/nuxt.config.ts": 'export default defineNuxtConfig({ modules: ["@nuxt/ui"] })',
  "tailwind.config.ts":
    "export default { darkMode: 'class', content: ['./components/**/*.vue'] }\n",
  "assets/css/tailwind.css": "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n",
  "components/Quote.vue": `<template>
  <div class="bg-gray-50 dark:bg-gray-800" />
  <span class="text-gray-500" />
</template>`,
};

const grayLayerDependencies = { nuxt: "^3.15.4", tailwindcss: "^3.4.0", "@nuxt/ui": "^2.18.2" };

test.each([
  [
    "direct",
    { "base/nuxt.config.ts": 'export default defineNuxtConfig({ modules: ["@nuxt/ui"] })' },
    true,
  ],
  [
    "nested",
    {
      "base/nuxt.config.ts": 'export default defineNuxtConfig({ extends: [["./theme", {}]] })',
      "base/theme/nuxt.config.ts":
        'export default defineNuxtConfig({ modules: [["@nuxt/ui", {}]] })',
    },
    true,
  ],
  [
    "not auto-registered before Nuxt 3.12",
    {
      "nuxt.config.ts": "export default defineNuxtConfig({})",
      "layers/base/nuxt.config.ts": 'export default defineNuxtConfig({ modules: ["@nuxt/ui"] })',
    },
    false,
    "3.11.2",
  ],
  [
    "unreadable",
    { "base/nuxt.config.ts": 'export default loadConfig({ modules: ["@nuxt/ui"] })' },
    false,
  ],
  [
    "auto-registered",
    {
      "nuxt.config.ts": "export default defineNuxtConfig({})",
      "layers/base/nuxt.config.ts": 'export default defineNuxtConfig({ modules: ["@nuxt/ui"] })',
    },
    true,
  ],
  [
    "unresolved explicit file",
    {
      "nuxt.config.ts": 'export default defineNuxtConfig({ extends: ["./base/nuxt.config.ts"] })',
      "base/nuxt.config.ts": 'export default defineNuxtConfig({ modules: ["@nuxt/ui"] })',
    },
    false,
  ],
] as const)(
  "checks registration in a %s Nuxt layer",
  async (_scenario, layers, registered, nuxt: string = grayLayerDependencies.nuxt) => {
    const result = await runProjectFixture({
      framework: "nuxt",
      dependencies: { ...grayLayerDependencies, nuxt },
      rules: [noRawColors, noFixedColors, noHandPairedColors],
      files: { ...grayLayerFixture, ...layers },
    });
    expect(sites(result.diagnostics).map((d) => d.why.match(/^"([^"]+)"/)?.[1])).toEqual(
      registered ? ["text-gray-500"] : ["bg-gray-50", "dark:bg-gray-800", "text-gray-500"],
    );
    expect(findingFor(result.diagnostics, "text-gray-500")?.why).toContain(
      registered ? "Nuxt UI's gray alias" : fixedColorConsequence,
    );
  },
  30_000,
);

test.skipIf(process.platform === "win32").each(["base", "shared"])(
  "resolves nested layers from the layer directory, with registration under %s",
  async (owner) => {
    await withFixture(
      {
        ...grayLayerFixture,
        "base/placeholder": "",
        "shared/config.ts": 'export default defineNuxtConfig({ extends: ["./next"] })',
        [`${owner}/next/nuxt.config.ts`]:
          'export default defineNuxtConfig({ modules: ["@nuxt/ui"] })',
      },
      grayLayerDependencies,
      async (root) => {
        await symlink("../shared/config.ts", join(root, "base/nuxt.config.ts"));
        const { diagnostics } = await runDoctor({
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
                  rules: [noRawColors, noFixedColors, noHandPairedColors],
                  presets: {
                    recommended: [
                      noRawColors.meta.id,
                      noFixedColors.meta.id,
                      noHandPairedColors.meta.id,
                    ],
                  },
                }),
              ],
            }),
          ],
        });
        expect(
          sites(diagnostics)
            .filter(({ code }) => code === "DS0002" || code === "DS0012" || code === "DS0013")
            .map((d) => d.why.match(/^"([^"]+)"/)?.[1]),
        ).toEqual(
          owner === "base"
            ? ["text-gray-500"]
            : ["bg-gray-50", "dark:bg-gray-800", "text-gray-500"],
        );
      },
    );
  },
);

async function flaggedClasses(template: string, css = "") {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: { "src/styles.css": theme + css, "src/App.vue": `<template>${template}</template>` },
  });
  return sites(result.diagnostics).map(({ why }) => why.match(/^"([^"]+)"/)?.[1]);
}

test.each([
  '<span class="bg-emerald-500 text-white" />',
  '<span :class="`bg-emerald-500 text-white`" />',
  `<span :class="done ? 'bg-emerald-500 text-white' : 'dark:text-slate-400'" />`,
  '<span class="inline-flex h-6 w-6 text-xs font-bold text-white bg-red-500 rounded-full border-2 border-white dark:border-gray-900" />',
  '<button class="bg-black px-5 text-sm text-white hover:bg-neutral-800" />',
])("does not report a fill that carries its own fixed text (%s)", async (template) => {
  expect(await flaggedClasses(template)).not.toContainEqual(
    expect.stringMatching(/^(?:hover:)?bg-(?:emerald|red|neutral)/),
  );
});

test.each([
  ["bg-emerald-500", "bg-emerald-500 text-sm"],
  ["bg-emerald-500", "bg-emerald-500 text-white dark:text-slate-900"],
  ["bg-emerald-500", "bg-emerald-500 text-primary"],
  ["bg-emerald-500/20", "bg-emerald-500/20 text-white"],
])("keeps a fill whose contrast can change (%s in %s)", async (flagged, classes) => {
  expect(await flaggedClasses(`<span class="${classes}" />`)).toContain(flagged);
});

test.each([
  ['<div class="bg-slate-950"><p class="text-sky-200" /></div>', "text-sky-200"],
  [
    '<div class="bg-slate-950 text-white"><div><i class="bg-emerald-400/15" /></div></div>',
    "bg-emerald-400/15",
  ],
  [
    '<div class="bg-slate-950"><p class="border border-red-400/30 bg-red-500/10" /></div>',
    "border-red-400/30",
  ],
  ['<div class="bg-gray-900 dark:bg-gray-700"><p class="text-blue-300" /></div>', "text-blue-300"],
  [
    '<summary class="border border-gray-700 text-white bg-[#1a1d24] hover:bg-gray-700" />',
    "border-gray-700",
  ],
])(
  "does not report a color inside a panel that is dark in every mode (%s)",
  async (template, flagged) => {
    expect(await flaggedClasses(template)).not.toContain(flagged);
  },
);

test.each([
  [
    `<span class="bg-emerald-500 text-white" :class="{ 'dark:text-black': enabled }" />`,
    "bg-emerald-500",
  ],
  [`<span :class="['bg-emerald-500 text-white', extra]" />`, "bg-emerald-500"],
  [
    `<span class="dark:text-black" :class="done ? 'bg-emerald-500 text-white' : ''" />`,
    "bg-emerald-500",
  ],
  ['<div class="bg-slate-950"><p class="text-sky-600" :style="paint" /></div>', "text-sky-600"],
  ['<div class="bg-slate-950"><p class="text-sky-600" v-bind="attrs" /></div>', "text-sky-600"],
  [
    '<div class="bg-slate-950"><button class="bg-emerald-500 text-primary" /></div>',
    "bg-emerald-500",
  ],
  ['<span class="bg-emerald-500 text-white dark:hover:bg-white" />', "bg-emerald-500"],
  [
    '<div class="bg-slate-950"><p class="text-sky-600 dark:hover:text-white" /></div>',
    "text-sky-600",
  ],
  ['<div class="bg-slate-950 hover:bg-white"><p class="text-sky-600" /></div>', "text-sky-600"],
  [
    '<div class="bg-slate-950"><div class="bg-white/95"><p class="text-sky-600" /></div></div>',
    "text-sky-600",
  ],
  [
    '<div class="bg-slate-950"><teleport to="body"><p class="text-sky-600" /></teleport></div>',
    "text-sky-600",
  ],
  ['<div class="bg-white"><p class="text-sky-600" /></div>', "text-sky-600"],
  ['<div class="bg-slate-950 dark:bg-white"><p class="text-sky-600" /></div>', "text-sky-600"],
  ['<div class="bg-slate-950 md:bg-white"><p class="text-sky-600" /></div>', "text-sky-600"],
  ['<div class="bg-slate-950/50"><p class="text-sky-600" /></div>', "text-sky-600"],
  [
    '<div class="bg-slate-950"><section :class="surface"><p class="text-sky-600" /></section></div>',
    "text-sky-600",
  ],
  ['<div class="bg-slate-950"><Card><p class="text-sky-600" /></Card></div>', "text-sky-600"],
  ['<div class="bg-slate-950"><IconSmartphone class="text-sky-600" /></div>', "text-sky-600"],
  ['<div class="bg-slate-950"><p class="text-sky-600 dark:text-sky-400" /></div>', "text-sky-600"],
  ['<div><p class="text-sky-600" /></div>', "text-sky-600"],
])("keeps a color on a surface that can change (%s)", async (template, flagged) => {
  expect(await flaggedClasses(template)).toContain(flagged);
});

test.each([
  [":root { --color-slate-950: white } .dark { --color-slate-950: black }", true],
  [":root { --color-slate-950: white }", true],
  [":root { --color-slate-950: #101010 }", false],
  ["@theme { --color-slate-950: #101010 }", false],
  ["@theme { --color-slate-950: #101010 } .dark { --color-slate-950: white }", true],
])("reads project panel paint (%s)", async (css, flagged) => {
  const classes = await flaggedClasses(
    '<div class="bg-slate-950"><p class="text-sky-600" /></div>',
    css,
  );
  expect(classes.includes("text-sky-600")).toBe(flagged);
});

test.each([
  ["@theme { --color-white: #ffffff }", false],
  ["@theme static { --color-white: #ffffff }", false],
  ["@theme inline { --color-white: #ffffff }", false],
  ["@theme inline { --color-white: var(--app-white) }", true],
  ["@theme { --color-white: #ffffff } .dark { --color-white: black }", true],
  ["@media (prefers-color-scheme: dark) { @theme { --color-white: #ffffff } }", true],
])("requires unconditional literal project text paint (%s)", async (css, flagged) => {
  const classes = await flaggedClasses('<div class="bg-blue-600 text-white" />', css);
  expect(classes.includes("bg-blue-600")).toBe(flagged);
});

test.each(["emerald-500", "white"])(
  "keeps a fixed pair when %s changes with the theme",
  async (name) => {
    expect(
      await flaggedClasses(
        '<p class="bg-emerald-500 text-white" />',
        `.dark { --color-${name}: black }`,
      ),
    ).toContain("bg-emerald-500");
  },
);

test("keeps JSX fills when their paint can be overridden", async () => {
  const result = await runProjectFixture({
    framework: "vite",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": theme,
      "src/App.tsx": `export const App = ({ props, style }) => <>
        <button className="bg-emerald-500 text-white" />
        <button className="bg-red-500 text-white" style={style} />
        <button className="bg-blue-500 text-white" {...props} />
      </>`,
    },
  });
  expect(sites(result.diagnostics).map(({ why }) => why.match(/^"([^"]+)"/)?.[1])).toEqual([
    "bg-red-500",
    "bg-blue-500",
  ]);
});

test.each([
  ["bg-gray-200", "dark:bg-base-200"],
  ["text-slate-700", "dark:text-primary"],
])("counts a dark: daisyUI token as the dark counterpart of %s", async (flagged, dark) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { tailwindcss: "^4.0.0", daisyui: "^5.0.0" },
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": `@import "tailwindcss";
@plugin "daisyui/index.js" { themes: light --default; prefix: "d-"; }
@plugin "daisyui/theme" { name: "light"; default: true; --color-primary: #515271; --color-base-200: #f8fafc; }
`,
      "src/App.vue": `<template><div class="${flagged} ${dark}" /><div class="${flagged}" /></template>`,
    },
  });
  const [alone, paired] = result.diagnostics
    .flatMap(({ why, related }) => [why, ...(related ?? []).map(({ message }) => message)])
    .filter((why) => why.startsWith(`"${flagged}"`));
  expect(paired).toContain("only through its hand-written dark: pair");
  expect(alone).toContain("stays the same");
});

test("counts the dark: class of a template literal binding as a dark-mode override", async () => {
  const result = await runProjectFixture({
    framework: "nuxt",
    dependencies: grayLayerDependencies,
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      ...grayLayerFixture,
      "nuxt.config.ts": 'export default defineNuxtConfig({ modules: ["@nuxt/ui"] })',
      "components/Quote.vue":
        '<template><NuxtLink :class="`block border dark:border-gray-700`" /><span class="text-gray-500" /></template>',
    },
  });
  expect(sites(result.diagnostics).map((d) => d.why.match(/^"([^"]+)"/)?.[1])).toEqual([
    "text-gray-500",
  ]);
});

const daisyCustomTheme = `@import "tailwindcss";
@plugin "daisyui" { themes: custom --default; }
@plugin "daisyui/theme" { name: "custom"; default: true; --color-primary: #515271; }
`;

test("keeps daisyUI text overrides on otherwise fixed paint", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, daisyui: "^5.0.0" },
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": daisyCustomTheme,
      "src/App.vue": `<template>
  <button class="bg-emerald-500 text-white dark:text-primary" />
  <section class="bg-slate-950"><p class="text-sky-600 dark:text-primary" /></section>
</template>`,
    },
  });
  expect(findingFor(result.diagnostics, "bg-emerald-500")).toBeDefined();
  expect(findingFor(result.diagnostics, "text-sky-600")).toMatchObject({
    code: "DS0013",
    why: expect.stringContaining("only through its hand-written dark: pair"),
  });
});

test("keeps a raw foreground with a daisyUI dark counterpart on a fixed background", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, daisyui: "^5.0.0" },
    rules: [noRawColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": daisyCustomTheme,
      "src/App.vue": `<template>
  <div :class="\`bg-white text-gray-500 dark:text-primary\`" />
  <div :class="\`bg-white text-slate-500\`" />
</template>`,
    },
  });
  expect(findingFor(result.diagnostics, "text-gray-500")).toMatchObject({
    code: "DS0013",
    why: expect.stringContaining("only through its hand-written dark: pair"),
  });
  expect(findingFor(result.diagnostics, "text-slate-500")).toBeUndefined();
});

test("routes a static template entry with a daisyUI dark counterpart in a Vue class array", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, daisyui: "^5.0.0" },
    rules: [noRawColors, noRawStatusColors, noFixedColors, noHandPairedColors],
    files: {
      "src/styles.css": daisyCustomTheme,
      "src/App.vue":
        "<template><div :class=\"[`text-red-500`, 'dark:text-primary']\" /></template>",
    },
  });
  expect(findingFor(result.diagnostics, "text-red-500")).toMatchObject({
    code: "DS0011",
    why: expect.stringContaining("only through its hand-written dark: pair"),
  });
});
