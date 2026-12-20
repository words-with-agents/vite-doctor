import {
  ShadcnLinter,
  type LintMessage,
} from "../../../src/rule-packs/design-system/rules/shadcn-runner.ts";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  designSystemRules,
  noArbitraryValues,
  noDynamicInlineStyles,
  noFixedColors,
  noInlineStyles,
  noRawColors,
} from "../../../src/rule-packs/design-system/index.ts";
import { createProjectFixture, runProjectFixture } from "../../../src/core/testkit.ts";
import { sites } from "./sites.ts";
import type { Diagnostic } from "../../../src/core/index.ts";
import type { NuxtDoctorManifest } from "../../../src/core/primitives.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const tailwind = { tailwindcss: "^4.0.0" };
const theme =
  '@import "tailwindcss";\n@theme { --color-primary: #3b82f6; --color-muted: #f4f4f5; }\n';

/** Each Diagnostic as [code, line, column, source text its range covers], in source order. */
function located(diagnostics: Diagnostic[], files: Record<string, string>) {
  return diagnostics
    .map((d) => {
      const path = Object.keys(files).find((file) => d.file.endsWith(file))!;
      return [
        d.code,
        d.range!.line,
        d.range!.column,
        files[path]!.slice(d.range!.start, d.range!.end),
      ] as const;
    })
    .toSorted((a, b) => a[1] - b[1] || a[2] - b[2] || a[0].localeCompare(b[0]));
}

const byText = (a: readonly string[], b: readonly string[]) =>
  a.join(" ").localeCompare(b.join(" "));

/** The 1-based line and column where `needle` starts in `source`. */
function at(source: string, needle: string, from = 0): [number, number] {
  const offset = source.indexOf(needle, from);
  if (offset === -1) throw new Error(`${needle} is not in the source`);
  const before = source.slice(0, offset).split("\n");
  return [before.length, before.at(-1)!.length + 1];
}

const card = [
  '<script setup lang="ts">',
  "const active = defineModel<boolean>();",
  "</script>",
  "",
  "<template>",
  '  <div class="bg-[#21201c] p-[13px]" style="color:#21201c">',
  "    <span :class=\"['text-red-500', active && 'm-[7px]']\" />",
  "    <span :class=\"{ 'bg-[#123456]': active }\" />",
  "    <p :style=\"{ color: '#ff0000' }\">x</p>",
  "  </div>",
  "</template>",
  "",
].join("\n");

test("reports template classes and styles of a Vue SFC at their template positions", async () => {
  const files = { "src/styles.css": theme, "src/Card.vue": card };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: designSystemRules,
    files,
  });
  const classes = '"bg-[#21201c] p-[13px]"';
  expect(located(sites(result.diagnostics), files)).toEqual([
    ["DS0003", ...at(card, classes), classes],
    ["DS0003", ...at(card, classes), classes],
    ["DS0004", ...at(card, '"color:#21201c"'), '"color:#21201c"'],
    ["DS0012", ...at(card, "'text-red-500'"), "'text-red-500'"],
    ["DS0003", ...at(card, "'m-[7px]'"), "'m-[7px]'"],
    ["DS0003", ...at(card, "'bg-[#123456]'"), "'bg-[#123456]'"],
    ["DS0004", ...at(card, "'#ff0000'"), "'#ff0000'"],
  ]);
});

test("reports a class that :class resolves from <script setup> where the script declares it", async () => {
  const source = [
    '<script setup lang="ts">',
    'const tone = "bg-[#00ff00]";',
    "</script>",
    '<template><div :class="tone" /></template>',
    "",
  ].join("\n");
  const files = { "src/styles.css": theme, "src/Tone.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: designSystemRules,
    files,
  });
  expect(located(sites(result.diagnostics), files)).toEqual([
    ["DS0003", ...at(source, '"bg-[#00ff00]"'), '"bg-[#00ff00]"'],
  ]);
});

test("reports a template-only Vue SFC", async () => {
  const source = '<template>\n  <div class="text-red-500 p-[13px]" />\n</template>\n';
  const files = { "src/styles.css": theme, "src/Badge.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: designSystemRules,
    files,
  });
  const classes = '"text-red-500 p-[13px]"';
  expect(located(sites(result.diagnostics), files)).toEqual([
    ["DS0003", ...at(source, classes), classes],
    ["DS0012", ...at(source, classes), classes],
  ]);
});

const nuxtUiClasses = [
  "<template>",
  '  <div class="text-muted bg-elevated text-primary bg-default border-accented border-default">',
  '    <span class="text-highlighted text-dimmed text-toned text-inverted bg-muted bg-accented" />',
  '    <span class="bg-inverted ring-default divide-default outline-default text-error bg-success/10" />',
  '    <span class="text-secondary text-info text-warning bg-neutral text-default bg-primary/10" />',
  "  </div>",
  "</template>",
  "",
].join("\n");
const nuxtUiCss = [
  '@import "tailwindcss";',
  '@import "@nuxt/ui";',
  "",
  "@theme static {",
  '  --font-sans: "Public Sans", sans-serif;',
  "  --color-green-50: #effdf5;",
  "  --color-brand: #00c16a;",
  "}",
  "",
].join("\n");

test("Nuxt UI semantic color classes produce no Diagnostics in a Nuxt UI project", async () => {
  const files = { "src/assets/main.css": nuxtUiCss, "src/components/Panel.vue": nuxtUiClasses };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
    rules: designSystemRules,
    files,
  });
  expect(located(sites(result.diagnostics), files)).toEqual([]);
});

test("the same classes are undeclared tokens in a project without Nuxt UI", async () => {
  const files = { "src/assets/main.css": nuxtUiCss, "src/components/Panel.vue": nuxtUiClasses };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files,
  });
  expect(sites(result.diagnostics).length).toBeGreaterThan(0);
  expect(new Set(sites(result.diagnostics).map((d) => d.code))).toEqual(new Set(["DS0002"]));
});

test("Nuxt UI projects accept the custom colors their config adds", async () => {
  const source = '<template>\n  <div class="text-tertiary bg-tertiary-100" />\n</template>\n';
  const files = {
    "nuxt.config.ts":
      "export default defineNuxtConfig({ modules: ['@nuxt/ui'], ui: { theme: { colors: ['primary', 'tertiary'] } } })\n",
    "src/assets/main.css": nuxtUiCss,
    "src/components/Tertiary.vue": source,
  };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
    rules: designSystemRules,
    files,
  });
  expect(located(sites(result.diagnostics), files)).toEqual([]);
});

test("Nuxt UI projects still report raw palette classes, arbitrary colors, and unknown tokens", async () => {
  const source =
    '<template>\n  <div class="text-red-500 text-elevated" />\n  <div class="bg-[#123456]" />\n</template>\n';
  const files = { "src/assets/main.css": nuxtUiCss, "src/components/Raw.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
    rules: designSystemRules,
    files,
  });
  expect(
    sites(result.diagnostics)
      .map((d) => [d.code, d.why.split(" ")[0]])
      .toSorted(byText),
  ).toEqual([
    ["DS0002", '"text-elevated"'],
    ["DS0003", '"bg-[#123456]"'],
    ["DS0012", '"text-red-500"'],
  ]);
});

test("Nuxt UI gradient stops read the background color tokens, and still report undeclared stops", async () => {
  const source = [
    "<template>",
    '  <div class="bg-gradient-to-r from-default/30 via-elevated to-default" />',
    '  <div class="from-dimmed to-bg" />',
    "</template>",
    "",
  ].join("\n");
  const files = { "src/assets/main.css": nuxtUiCss, "src/components/Fade.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
    rules: [noRawColors, noFixedColors],
    files,
  });
  // `dimmed` is a --text-color token and `bg` a --border-color one, so neither feeds a gradient.
  expect(
    sites(result.diagnostics)
      .map((d) => [d.code, d.why.split(" ")[0]])
      .toSorted(byText),
  ).toEqual([
    ["DS0002", '"from-dimmed"'],
    ["DS0002", '"to-bg"'],
  ]);
});

const styled = [
  '<template><div class="card" /></template>',
  "",
  "<style scoped>",
  ".card {",
  "  color: #21201c;",
  "  background: linear-gradient(rgb(0 0 0 / 50%), OKLCH(0.7 0.1 200));",
  "  border-color: var(--color-border);",
  "  box-shadow: 0 0 0 1px rgb(var(--ring) / 0.5);",
  "  --accent: #ff0000;",
  "  outline-color: v-bind(\"theme.color ?? '#00ff00'\");",
  "  fill: url(#abc);",
  '  content: "#fff";',
  "  border: 1px solid red;",
  "  /* color: #c0ffee; */",
  "  mask-image: linear-gradient(rgba(0, 0, 0, 0), #d9d9d9);",
  "  -webkit-mask-image: linear-gradient(rgba(0, 0, 0, 0), #d9d9d9);",
  "}",
  "@theme {",
  "  --color-brand: #00c16a;",
  "}",
  "@media (prefers-color-scheme: dark) {",
  "  .card { color: hsl(0 0% 100%); }",
  "}",
  "</style>",
  "",
  '<style lang="scss">',
  "$brand: #ff0000;",
  "// a comment with #00ff00",
  ".a {",
  "  color: darken($brand, 10%);",
  "  &:hover { background: #abc; }",
  "}",
  "</style>",
  "",
  '<style lang="stylus">',
  ".b",
  "  color #123456",
  "</style>",
  "",
].join("\n");

test("reports color literals in <style> blocks under DS0012 at their SFC positions", async () => {
  const files = { "src/Styled.vue": styled };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files,
  });
  expect(located(sites(result.diagnostics), files)).toEqual([
    ["DS0012", ...at(styled, "#21201c"), "#21201c"],
    ["DS0012", ...at(styled, "rgb(0 0 0 / 50%)"), "rgb(0 0 0 / 50%)"],
    ["DS0012", ...at(styled, "OKLCH(0.7 0.1 200)"), "OKLCH(0.7 0.1 200)"],
    ["DS0012", ...at(styled, "#abc;"), "#abc"],
  ]);
  const [first] = sites(result.diagnostics);
  expect(first?.ruleId).toBe("design-system/no-fixed-colors");
  expect(first?.why).toBe(
    'The <style> block hardcodes the color #21201c in "color". The color stays the same when the theme or dark mode changes, so it can clash with the rest of the interface or lose contrast.',
  );
  expect(first?.suggestion).toBe(
    "Replace #21201c with var(--color-<name>), where --color-<name> is a theme variable with the same color, declared in the theme stylesheet if none exists.",
  );
  expect(first?.fix ?? null).toBeNull();
  expect(first?.confidence).toBe("heuristic-medium");
});

const themed = [
  '<template><div class="card" /></template>',
  "",
  "<style scoped>",
  ".card { color: light-dark(#21201c, #fafaf9); }",
  ".dark .card { color: #fafaf9; }",
  "html.dark-mode .card { color: #fafaf9; }",
  ":global(.light) .card { color: #21201c; }",
  '[data-theme="dark"] .card { color: #fafaf9; }',
  ":root[data-color-scheme='dark'] .card { color: #fafaf9; }",
  ".theme-midnight .card { color: #0b1020; }",
  ".theme-toggle { color: #0b1021; }",
  ".dark .card, .badge { color: #0b1022; }",
  ":is(.dark .card, .badge) { color: #0b1023; }",
  ":not(.dark) .card, .badge { color: #0b1024; }",
  '[data-mode="compact"] .card { color: #0b1025; }',
  '[title=".dark"] .card { color: #0b1026; }',
  "@media (prefers-color-scheme: dark) { .card { color: hsl(0 0% 100%); } }",
  "@media (prefers-color-scheme: dark), (min-width: 768px) { .card { color: #0b1027; } }",
  "@media (prefers-color-scheme: dark) or (min-width: 768px) { .card { color: #0b1028; } }",
  "@media not (prefers-color-scheme: dark) { .card { color: #0b1029; } }",
  "@variant light-hover { .card { color: #0b102a; } }",
  ".dark .card:not(.disabled) { color: #fff; }",
  '[data-theme="dark"] .card:nth-child(2) { color: #fff; }',
  ".dark :is(.card, .badge) { color: #fff; }",
  ".dark :is(.card, .badge), .outside { color: #0b102b; }",
  "@media (prefers-color-scheme: dark) and (min-width: 768px) { .card { color: #fff; } }",
  "@media screen and (prefers-color-scheme: dark) { .card { color: #fff; } }",
  "@media not screen and (prefers-color-scheme: dark) { .card { color: #0b102c; } }",
  "@media ((prefers-color-scheme: dark) or (min-width: 768px)) and (color) { .card { color: #0b102d; } }",
  "@variant dark { .card { color: #fafaf9; } }",
  ".vc-light .vc-pane-container { background: #f6f8fa; color: #010101; }",
  ".vc-dark .vc-pane-container { background: #131316; color: #fefefe; }",
  ".vc-lightbox .card { color: #0b102e; }",
  ".dark-gray { color: #111111; }",
  ".darkness .card { color: #222222; }",
  "</style>",
  "",
  '<style lang="scss">',
  ".card {",
  "  .dark & { background: #18181b; }",
  "  &.dark { background: #18181b; }",
  "  background: #ffffff;",
  "}",
  "</style>",
  "",
].join("\n");

test("skips <style> colors that define a color scheme or theme variant", async () => {
  const files = { "src/Themed.vue": themed };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files,
  });
  const reported = [...themed.matchAll(/#0b102[0-9a-f]/g)].map(([text]) => text);
  expect(located(sites(result.diagnostics), files)).toEqual(
    [...reported, "#111111", "#222222", "#ffffff"].map((text) => [
      "DS0012",
      ...at(themed, text),
      text,
    ]),
  );
});

test("uses the theme condition that survives Vue's scoped global selector rewrite", async () => {
  const source = [
    '<template><div class="card" /></template>',
    "<style scoped>",
    ".dark :global(.card:hover) { color: #123456; }",
    '[data-theme="dark"] ::v-global(.card:focus) { color: #234567; }',
    ":global(.dark) { color: #345678; }",
    ".dark .card:hover { color: #456789; }",
    ":global(.card).dark { color: #567890; }",
    ":global(.dark), .card { color: #678901; }",
    '::v-global([data-theme="dark"] .card) { color: #789012; }',
    "</style>",
  ].join("\n");
  const files = { "src/Card.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files,
  });
  expect(located(sites(result.diagnostics), files)).toEqual(
    ["#123456", "#234567", "#567890", "#678901"].map((text) => [
      "DS0012",
      ...at(source, text),
      text,
    ]),
  );
});

test.each(["module", 'module="theme"'])(
  "preserves the theme condition in Vue CSS Modules (%s)",
  async (attribute) => {
    const source = [
      "<template><div /></template>",
      `<style ${attribute}>`,
      ":global(.dark) .card { color: #123456; }",
      ".card:global(.light) { color: #345678; }",
      ".card { background-color: #234567; }",
      ":global(.dark) .card, .badge { color: #456789; }",
      ":not(:global(.dark)) .card { color: #567890; }",
      "</style>",
    ].join("\n");
    const files = { "src/Card.vue": source };
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: tailwind,
      rules: [noRawColors, noFixedColors],
      files,
    });
    expect(located(sites(result.diagnostics), files)).toEqual(
      ["#234567", "#456789", "#567890"].map((text) => ["DS0012", ...at(source, text), text]),
    );
  },
);

test("does not inherit a CSS Module theme from an enclosing selector alone", async () => {
  const source = [
    "<template><div /></template>",
    "<style module>",
    ":global(.dark) {",
    "  :is(&, .card) { color: #123456; }",
    "  @supports (display: grid) { color: #223456; }",
    "}",
    "@media (prefers-color-scheme: dark) {",
    "  .card { :is(&, .badge) { color: #323456; } }",
    "  @scope (.panel) { .card { color: #423456; } }",
    "  @keyframes flash { to { color: #523456; } }",
    "}",
    "</style>",
    '<style module="theme" lang="scss">',
    ":global(.dark) {",
    "  @at-root .card { color: #234567; }",
    "  @keyframes flash { to { color: #345678; } }",
    "}",
    "@media (prefers-color-scheme: dark) {",
    "  @at-root (without: media) { .card { color: #623456; } }",
    "  @keyframes flash { to { color: #723456; } }",
    "}",
    ".card { :global(.dark) & { color: #456789; } }",
    "</style>",
  ].join("\n");
  const files = { "src/Card.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files,
  });
  expect(located(sites(result.diagnostics), files)).toEqual(
    ["#123456", "#234567", "#345678", "#623456"].map((text) => [
      "DS0012",
      ...at(source, text),
      text,
    ]),
  );
});

test("does not name a Nuxt UI color variable of another color in a <style> fix", async () => {
  const source = "<template><div /></template>\n<style>\ndiv { color: #21201c; }\n</style>\n";
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
    rules: [noRawColors, noFixedColors],
    files: { "src/Box.vue": source },
  });
  expect(sites(result.diagnostics).map((d) => d.suggestion)).toEqual([
    "Replace #21201c with var(--color-<name>), where --color-<name> is a theme variable with the same color, declared in the theme stylesheet if none exists.",
  ]);
});

test("skips <style> blocks of the design system's own components", async () => {
  const source = "<template><button /></template>\n<style>\nbutton { color: #21201c; }\n</style>\n";
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files: { "src/components/ui/button/Button.vue": source },
  });
  expect(result.diagnostics).toEqual([]);
});

test("skips colors inside an SVG mask, which set luminance rather than paint", async () => {
  const source = [
    "<template>",
    '  <svg fill="none">',
    '    <mask id="m" fill="white"><path fill="#ffffff" d="M0 0H1V1H0Z" /></mask>',
    '    <path fill="#21201c" d="M0 0H1V1H0Z" />',
    "  </svg>",
    "</template>",
    "",
  ].join("\n");
  const files = { "src/styles.css": theme, "src/Hero.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files,
  });
  expect(located(sites(result.diagnostics), files).map(([code, line]) => [code, line])).toEqual([
    ["DS0012", 4],
  ]);
});

test("accepts arbitrary grid track lists and transition properties, which have no scale", async () => {
  const source = [
    "<template>",
    '  <div class="grid md:grid-cols-[14rem_minmax(0,1fr)] grid-rows-[auto_1fr]" />',
    '  <div class="transition-[width,color] h-[13px]" />',
    '  <div class="transition-[opacity,transform] transition-[--progress,opacity] grid-cols-[minmax(0,clamp(10rem,20vw,20rem))_1fr]" />',
    '  <div class="transition-[opacity] transition-[transform,translate,scale,rotate] grid-rows-[subgrid] grid-cols-[repeat(2,minmax(0,1fr))]" />',
    "</template>",
    "",
  ].join("\n");
  const files = { "src/styles.css": theme, "src/Layout.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noArbitraryValues],
    files,
  });
  expect(
    sites(result.diagnostics)
      .map((d) => [d.code, d.why.split(" ")[0]])
      .toSorted(byText),
  ).toEqual(
    ["h-[13px]", "transition-[opacity]", "transition-[transform,translate,scale,rotate]"]
      .map((token) => ["DS0003", `"${token}"`])
      .toSorted(byText),
  );
});

test("treats a reordered transition list as custom, since durations pair with it by index", async () => {
  const colors =
    "color,background-color,border-color,outline-color,text-decoration-color,fill,stroke," +
    "--tw-gradient-from,--tw-gradient-via,--tw-gradient-to";
  const swapped = colors.replace("color,background-color", "background-color,color");
  const source = [
    "<template>",
    `  <button class="transition-[${colors}]" />`,
    `  <a class="transition-[${swapped}]" />`,
    "</template>",
    "<style scoped>",
    "a { transition-duration: 1s, 200ms; }",
    "</style>",
    "",
  ].join("\n");
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noArbitraryValues],
    files: { "src/styles.css": theme, "src/Link.vue": source },
  });
  expect(sites(result.diagnostics).map((d) => [d.code, d.why.split(" ")[0]])).toEqual([
    ["DS0003", `"transition-[${colors}]"`],
  ]);
});

test.each([
  { deny: ["transition-*", "grid-cols-*"] },
  { options: { deny: ["transition-*", "grid-cols-*"] }, settings: { note: "See DESIGN.md." } },
])("honors the project's arbitrary-value policy (%j)", async (options) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noArbitraryValues],
    config: { rules: { "design-system/no-arbitrary-values": ["warn", options] } },
    files: {
      "src/styles.css": theme,
      "src/Layout.vue":
        '<template><div class="transition-[width,color] grid-cols-[14rem_1fr]" /></template>',
    },
  });
  expect(sites(result.diagnostics).map((d) => d.code)).toEqual(["DS0003", "DS0003"]);
});

test("skips gradient stops that only an SVG mask references", async () => {
  const source = [
    "<template>",
    "  <svg>",
    "    <defs>",
    '      <linearGradient :id="`${id}-fade`"><stop stop-color="#fff" /></linearGradient>',
    '      <linearGradient id="paint"><stop stop-color="#21201c" /></linearGradient>',
    '      <mask :id="`${id}-window`"><rect :fill="`url(#${id}-fade)`" /></mask>',
    "    </defs>",
    '    <rect fill="url(#paint)" :mask="`url(#${id}-window)`" />',
    "  </svg>",
    "</template>",
    "",
  ].join("\n");
  const files = { "src/styles.css": theme, "src/Motion.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files,
  });
  expect(located(sites(result.diagnostics), files).map(([code, line]) => [code, line])).toEqual([
    ["DS0012", 5],
  ]);
});

test.each([
  ['<rect fill="url( &apos;#fade&apos; )" />', '<rect fill="url(#fade)" />'],
  [
    '<linearGradient id="paint" href="#fade" /><rect fill="url(#paint)" />',
    '<rect fill="url(#fade)" />',
  ],
  ["", '<!-- <rect fill="url(#fade)" /> -->'],
  ['<rect :fill="paint" />', '<rect fill="url(#fade)" />'],
])("reports gradient colors unless use is provably mask-only (%s / %s)", async (paint, mask) => {
  const source = `<template><svg><defs>
    <linearGradient id="fade"><stop stop-color="#123456" /></linearGradient>
    <mask>${mask}</mask>
  </defs>${paint}</svg></template>`;
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files: { "src/styles.css": theme, "src/Motion.vue": source },
  });
  expect(sites(result.diagnostics).map((d) => d.code)).toEqual(["DS0012"]);
});

test("accepts arbitrary content values, which Tailwind has no scale for", async () => {
  const source =
    "<template>\n  <span class=\"after:content-['']\" />\n  <span class=\"before:content-['a:b'] p-[13px]\" />\n</template>\n";
  const files = { "src/styles.css": theme, "src/Pseudo.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: designSystemRules,
    files,
  });
  expect(sites(result.diagnostics).map((d) => [d.code, d.why.split(" ")[0]])).toEqual([
    ["DS0003", '"p-[13px]"'],
  ]);
});

const ogDependencies = { ...tailwind, "nuxt-og-image": "^6.0.0" };
const ogConfig = `export default defineNuxtConfig({ modules: ['nuxt-og-image'] })`;
const componentTemplate = (tag: string, path: string) =>
  `<script setup>\nimport ${tag} from "${path}";\n</script>\n<template>\n  <${tag} />\n</template>\n`;
const componentManifest = (
  resolvedComponents: NuxtDoctorManifest["resolvedComponents"],
  layers?: NuxtDoctorManifest["layers"],
) =>
  JSON.stringify({
    generatedAt: new Date(Date.now() + 10_000).toISOString(),
    appDir: "app",
    layers,
    appRegistrationIgnore: {
      patterns: [],
      layerRoots: layers?.map(({ root }) => root) ?? ["."],
      fileHash: null,
    },
    appRegistration: { components: { directories: [], files: [] } },
    resolvedComponents,
  });

test("skips OG image templates, which render to an image through Satori or Takumi", async () => {
  const source =
    '<template>\n  <div class="bg-[#00dc82]" style="color:#21201c"><svg><path fill="#00DC82" /></svg></div>\n</template>\n';
  const result = await runProjectFixture({
    framework: "nuxt",
    dependencies: ogDependencies,
    rules: designSystemRules,
    files: {
      "nuxt.config.ts": ogConfig,
      "app/styles.css": theme,
      "app/components/OgImage/Saas.takumi.vue": source,
    },
  });
  expect(result.diagnostics).toEqual([]);
});

test("skips components that only OG image templates render, and reports them once a page does", async () => {
  const files = {
    "nuxt.config.ts": ogConfig,
    ".nuxt/doctor.manifest.json": componentManifest([
      { name: "OgImageDocs", file: "app/components/OgImage/Docs.takumi.vue", mode: "server" },
      { name: "OgCard", file: "app/components/og/Card.vue", mode: "all" },
    ]),
    "app/styles.css": theme,
    "app/components/OgImage/Docs.takumi.vue": "<template><OgCard /></template>",
    "app/components/og/Card.vue": componentTemplate("OgMark", "./Mark.vue").replace(
      "<OgMark />",
      '<div class="w-[1200px]" style="color:#21201c"><OgMark /></div>',
    ),
    "app/components/og/Mark.vue": '<template>\n  <span class="text-[#00dc82]" />\n</template>\n',
  };
  const quiet = await runProjectFixture({
    framework: "nuxt",
    dependencies: ogDependencies,
    rules: designSystemRules,
    files,
  });
  expect(quiet.diagnostics).toEqual([]);

  const page = await runProjectFixture({
    framework: "nuxt",
    dependencies: ogDependencies,
    rules: designSystemRules,
    files: {
      ...files,
      "app/pages/index.vue": componentTemplate("OgMark", "../components/og/Mark.vue"),
    },
  });
  expect(page.diagnostics.map((d) => [d.code, d.file.split("/").pop()])).toEqual([
    ["DS0003", "Mark.vue"],
  ]);
});

test.each([
  { registered: true, page: false },
  { registered: true, page: true },
  { registered: false, page: false },
])(
  "checks OG-only rendering in a Nuxt layer ($registered, $page)",
  async ({ registered, page }) => {
    const layer = "layers/base";
    const template = `${layer}/app/components/OgImage/Docs.takumi.vue`;
    const helper = `${layer}/app/components/Card.vue`;
    const result = await runProjectFixture({
      framework: "nuxt",
      dependencies: ogDependencies,
      rules: [noArbitraryValues],
      files: {
        "nuxt.config.ts": `export default defineNuxtConfig({ modules: ['nuxt-og-image'], extends: ['./${layer}'] })`,
        [`${layer}/nuxt.config.ts`]: "export default defineNuxtConfig({})",
        ".nuxt/doctor.manifest.json": componentManifest(
          registered ? [{ name: "OgImageDocs", file: template, mode: "server" }] : [],
          [
            { root: ".", srcDir: "app", priority: 0 },
            { root: layer, srcDir: "app", priority: 1 },
          ],
        ),
        "app/styles.css": theme,
        [template]: componentTemplate("Card", "../Card.vue").replace(
          "<Card />",
          '<div class="w-[1200px]"><Card /></div>',
        ),
        [helper]: '<template><div class="w-[1200px]" /></template>',
        ...(page ? { "app/pages/index.vue": componentTemplate("Docs", `../../${template}`) } : {}),
      },
    });
    expect(
      sites(result.diagnostics).map(({ code, file }) => [code, file.split("/").pop()]),
    ).toEqual(
      registered && !page
        ? []
        : [
            ["DS0003", "Card.vue"],
            ["DS0003", "Docs.takumi.vue"],
          ],
    );
  },
);

test.each([
  ["registered and rendered by a page", ogConfig, true, undefined],
  [
    "disabled and rendered by a page",
    `export default defineNuxtConfig({ modules: ['nuxt-og-image'], ogImage: { enabled: false } })`,
    true,
    undefined,
  ],
  ["installed but unregistered", `export default defineNuxtConfig({})`, false, undefined],
  ["absent from the resolved registry", ogConfig, false, componentManifest([])],
] as const)(
  "reports a template and its helper when OG Image is %s",
  async (_, config, page, manifest) => {
    const result = await runProjectFixture({
      framework: "nuxt",
      dependencies: ogDependencies,
      rules: [noArbitraryValues],
      files: {
        "nuxt.config.ts": config,
        ...(manifest ? { ".nuxt/doctor.manifest.json": manifest } : {}),
        "app/styles.css": theme,
        "app/components/OgImage/Preview.vue": componentTemplate("Card", "../Card.vue").replace(
          "<Card />",
          '<div class="w-[1200px]"><Card /></div>',
        ),
        "app/components/Card.vue": '<template><div class="w-[1200px]" /></template>',
        ...(page
          ? {
              "app/pages/index.vue": componentTemplate(
                "Preview",
                "../components/OgImage/Preview.vue",
              ),
            }
          : {}),
      },
    });
    expect(
      sites(result.diagnostics).map(({ code, file }) => [code, file.split("/").pop()]),
    ).toEqual([
      ["DS0003", "Card.vue"],
      ["DS0003", "Preview.vue"],
    ]);
  },
);

test("keeps design-system findings with warm File Facts and a #components import", async () => {
  const fixture = createProjectFixture({
    framework: "nuxt",
    dependencies: ogDependencies,
    files: {
      ".vite-doctor/.keep": "",
      ".nuxt/doctor.manifest.json": componentManifest([
        { name: "Card", file: "app/components/Card.vue", mode: "all" },
      ]),
      "nuxt.config.ts": ogConfig,
      "app/styles.css": theme,
      "app/components/Card.vue": '<template><div class="w-[1200px]" /></template>',
      "app/pages/index.vue":
        '<script setup>import { Card } from "#components"</script><template><Card /></template>',
      "app/pages/lookup.vue":
        '<script setup>const Card = resolveComponent("Card")</script><template><Card /></template>',
    },
  });
  try {
    const cold = await fixture.run({ rule: noArbitraryValues, run: { cache: true } });
    const warm = await fixture.run({ rule: noArbitraryValues, run: { cache: true } });
    const uncached = await fixture.run({ rule: noArbitraryValues, run: { cache: false } });
    expect(uncached.diagnostics.map(({ code, file }) => [code, file.split("/").pop()])).toEqual([
      ["DS0003", "Card.vue"],
    ]);
    expect(cold.diagnostics).toEqual(uncached.diagnostics);
    expect(warm.diagnostics).toEqual(uncached.diagnostics);
  } finally {
    await fixture.dispose();
  }
});

function applied(source: string, diagnostic: Diagnostic | undefined): string {
  const edit = diagnostic?.fix?.edits?.[0];
  if (!edit) throw new Error("the Diagnostic has no edit");
  return source.slice(0, edit.range.start) + edit.text + source.slice(edit.range.end);
}

test.each(["tsx", "jsx"])(
  "reports template classes of an SFC whose script uses %s",
  async (lang) => {
    const source = `<script setup lang="${lang}">\nconst render = () => <div />;\n</script>\n<template>\n  <div class="text-red-500" />\n</template>\n`;
    const files = { "src/styles.css": theme, "src/Render.vue": source };
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: tailwind,
      rules: [noRawColors, noFixedColors],
      files,
    });
    expect(located(sites(result.diagnostics), files)).toEqual([
      ["DS0012", ...at(source, '"text-red-500"'), '"text-red-500"'],
    ]);
    expect(result.project.evidenceGaps ?? []).toEqual([]);
  },
);

test("reports an evidence gap when ESLint cannot parse an SFC that Doctor parsed", async () => {
  const fatal = {
    ruleId: null,
    fatal: true,
    severity: 2,
    message: "Parsing error",
    line: 1,
    column: 1,
  };
  vi.spyOn(ShadcnLinter.prototype, "verify").mockReturnValue([fatal] as LintMessage[]);
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files: {
      "src/styles.css": theme,
      "src/Parsed.vue": '<template>\n  <div class="text-red-500" />\n</template>\n',
    },
  });
  expect(result.project.evidenceGaps).toEqual([
    expect.objectContaining({ source: "vite-doctor/design-system", files: ["src/Parsed.vue"] }),
  ]);
});

test("adds no second evidence gap for an SFC script Doctor could not parse either", async () => {
  const source =
    '<script setup lang="ts">\nconst = ;\n</script>\n<template>\n  <div class="text-red-500" />\n</template>\n';
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files: { "src/styles.css": theme, "src/Broken.vue": source },
  });
  expect(result.project.evidenceGaps?.map((gap) => gap.source)).toEqual(["script-parser"]);
});

test("an edit for a Vue template class applies and compiles, including in a BOM-prefixed SFC", async () => {
  const { parse, compileTemplate } = await import("@vue/compiler-sfc");
  for (const source of [
    "<template>\n  <div :class=\"'bg-blue-500'\" />\n</template>\n",
    '﻿<template>\n  <div class="bg-blue-500" />\n</template>\n',
  ]) {
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: tailwind,
      rules: [noRawColors, noFixedColors],
      files: { "src/styles.css": theme, "src/Box.vue": source },
    });
    const fixed = applied(source, sites(result.diagnostics)[0]);
    expect(fixed).toBe(source.replace("bg-blue-500", "bg-primary"));
    const { descriptor, errors } = parse(fixed);
    expect(errors).toEqual([]);
    const compiled = compileTemplate({
      source: descriptor.template!.content,
      filename: "Box.vue",
      id: "box",
    });
    expect(compiled.errors).toEqual([]);
  }
});

test("offers no edit when the template attribute encodes characters the edit would decode", async () => {
  const source =
    "<template>\n  <div :class=\"'bg-blue-500 before:content-[&quot;hi&quot;]'\" />\n</template>\n";
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files: { "src/styles.css": theme, "src/Quote.vue": source },
  });
  expect(sites(result.diagnostics).map((d) => [d.code, d.fix ?? null])).toEqual([["DS0012", null]]);
  expect(sites(result.diagnostics)[0]?.suggestion).toContain("bg-primary");
});

test("Nuxt UI tokens stay exempt when a custom message or settings note rewrites the finding", async () => {
  const source =
    "<template>\n  <div class=\"text-muted bg-primary/10 after:content-['']\" />\n</template>\n";
  for (const options of [
    { message: "Use approved colors" },
    { settings: { note: "See DESIGN.md." } },
  ]) {
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
      rules: [noRawColors, noFixedColors, noArbitraryValues],
      config: {
        rules: {
          "design-system/no-raw-colors": ["warn", options],
          "design-system/no-fixed-colors": ["warn", options],
          "design-system/no-arbitrary-values": ["warn", options],
        },
      },
      files: { "src/assets/main.css": nuxtUiCss, "src/Muted.vue": source },
    });
    expect(result.diagnostics).toEqual([]);
  }
});

test.each([
  ["plain array", "colors: ['tertiary']", true],
  ["type assertions", "colors: (['tertiary'] as const) satisfies readonly string[]", true],
  ["template literal", "colors: [`terti\\u0061ry`]", true],
  ["static computed keys", "[`colors`]: ['tertiary'], ['transitions']: false, [1]: true", true],
  ["unknown computed key", "colors: ['tertiary'], [key]: ['warning']", false],
  ["unknown spread", "colors: ['tertiary'], ...other", false],
  ["overridden spread", "...other, colors: ['tertiary']", true],
])(
  "Nuxt UI reads the effective ui.theme.colors (%s) and ignores comments",
  async (_, properties, custom) => {
    const source =
      '<template>\n  <div class="text-tertiary text-primary text-neutral text-warning text-red-500" />\n</template>\n';
    const files = {
      "nuxt.config.ts": [
        "// ui: { theme: { colors: ['red'] } }",
        "const sample = { ui: { theme: { colors: ['red'] } } }",
        "const example = `ui: { theme: { colors: ['red'] } }`",
        "const key = 'colors'",
        "const other = { colors: ['warning'] }",
        "export default defineNuxtConfig({",
        "  modules: ['@nuxt/ui'],",
        `  ui: { theme: { ${properties} } },`,
        "})",
        "",
      ].join("\n"),
      "src/assets/main.css": nuxtUiCss,
      "src/components/Colors.vue": source,
    };
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
      rules: [noRawColors, noFixedColors],
      files,
    });
    expect(
      sites(result.diagnostics)
        .map((d) => d.why.split(" ")[0])
        .toSorted(),
    ).toEqual(['"text-red-500"', custom ? '"text-warning"' : '"text-tertiary"']);
  },
);

test("reads the theme of the imported Nuxt UI Vite plugin, not an unrelated ui call", async () => {
  const result = await runProjectFixture({
    framework: "vite",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.0.0" },
    rules: [noRawColors, noFixedColors],
    files: {
      "vite.config.ts": [
        "import { defineConfig } from 'vite'",
        "import uiPlugin from '@nuxt/ui/vite'",
        "const ui = (value: unknown) => value",
        "export default defineConfig({ plugins: [ui({theme: {colors: ['red']}}), uiPlugin({theme: {colors: [`tertiary`] as const, ['transitions']: false}} satisfies unknown)] })",
      ].join("\n"),
      "src/assets/main.css": nuxtUiCss,
      "src/Colors.vue":
        '<template><div class="text-tertiary text-warning text-red-500" /></template>',
    },
  });
  expect(
    sites(result.diagnostics)
      .map((d) => d.why.split(" ")[0])
      .toSorted(),
  ).toEqual(['"text-red-500"', '"text-warning"']);
});

test("reports colors after a self-closing or commented-out SVG mask", async () => {
  const source = [
    "<template>",
    "  <svg>",
    '    <mask id="a" />',
    '    <path fill="#123456" />',
    '    <!-- <mask id="b"> -->',
    '    <path fill="#654321" />',
    "  </svg>",
    "</template>",
    "",
  ].join("\n");
  const files = { "src/styles.css": theme, "src/Masked.vue": source };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files,
  });
  expect(located(sites(result.diagnostics), files).map(([code, line]) => [code, line])).toEqual([
    ["DS0012", 4],
    ["DS0012", 6],
  ]);
});

test("reports an OgImage directory without Nuxt OG Image", async () => {
  const source = '<template>\n  <div class="bg-[#00dc82]" />\n</template>\n';
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: designSystemRules,
    files: { "src/styles.css": theme, "src/components/OgImage/Preview.vue": source },
  });
  expect(sites(result.diagnostics).map((d) => d.code)).toEqual(["DS0003"]);
});

const scanned = [
  "<template><div /></template>",
  "",
  "<style>",
  ".a { color: rgb(from currentColor r g b / 50%); }",
  ".b { color: color-mix(in srgb, var(--color-primary), #000000 10%); }",
  ".c { color: rgb(/** ) */255 0 0); }",
  ".d { color: rgb(255 0 0 /* currentColor */); }",
  ".e { color: color-mix(in srgb, #123456, #fedcba /* var(--unused) */); }",
  ".f { color: rgb(/* comment */ from /* another */ #999 r g b); }",
  ".g { color: color-mix(in srgb, currentColor, #aaa); }",
  "</style>",
  "",
  '<style lang="scss">',
  ".card-#{$name} { color: var(--x); }",
  "$channel: var(--theme-r);",
  ".dynamic { color: rgb(#{$channel} 0 0); }",
  ".dynamic-mix { color: color-mix(in srgb, #{$channel}, #ff0); }",
  ".fixed { color: rgb(1 // var(--unused)",
  "  2 3); }",
  ".other { color: #00ff00; }",
  "</style>",
  "",
  '<style lang="less">',
  ".card-@{name} { color: var(--x); }",
  "@channel: var(--theme-r);",
  ".dynamic { color: rgb(@{channel} 0 0); }",
  ".more { color: #0000ff; }",
  "</style>",
  "",
].join("\n");

test("reads relative colors, color-mix, comments, and preprocessor interpolation in <style>", async () => {
  const files = { "src/Scanned.vue": scanned };
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noRawColors, noFixedColors],
    files,
  });
  expect(located(sites(result.diagnostics), files)).toEqual([
    ["DS0012", ...at(scanned, "rgb(/**"), "rgb(/** ) */255 0 0)"],
    ["DS0012", ...at(scanned, "rgb(255"), "rgb(255 0 0 /* currentColor */)"],
    ["DS0012", ...at(scanned, "#123456"), "#123456"],
    ["DS0012", ...at(scanned, "#fedcba"), "#fedcba"],
    ["DS0012", ...at(scanned, "rgb(1 //"), "rgb(1 // var(--unused)\n  2 3)"],
    ["DS0012", ...at(scanned, "#00ff00"), "#00ff00"],
    ["DS0012", ...at(scanned, "#0000ff"), "#0000ff"],
  ]);
});

test("does not count an arbitrary value whose only content is a theme variable", async () => {
  const source = [
    "<template>",
    '  <p class="text-[var(--ui-text-muted)] hover:bg-[var(--ink-surface)]/50 p-[var(--gap)]" />',
    '  <p class="text-[color:var(--ui-text-muted)]" />',
    '  <p class="text-[var(--x,#ff0000)] w-[calc(100%-var(--gap))] p-[13px]" />',
    '  <p class="data-[state=open]:text-[var(--color-muted)] [&>span]:p-[var(--gap)]" />',
    '  <p class="data-[state=open]:text-[var(--color-muted)]/[.43]" />',
    "</template>",
    "",
  ].join("\n");
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noArbitraryValues],
    files: { "src/styles.css": theme, "src/Stats.vue": source },
  });
  expect(
    sites(result.diagnostics).map((d) => [d.code, d.range!.line, d.why.split(" ")[0]]),
  ).toEqual([
    ["DS0003", 4, '"text-[var(--x,#ff0000)]"'],
    ["DS0003", 4, '"p-[13px]"'],
    ["DS0003", 6, '"data-[state=open]:text-[var(--color-muted)]/[.43]"'],
  ]);
});

test("DS0004 uses neutral wording when a declaration cannot be identified", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: {
      "src/styles.css": theme,
      "src/Story.vue": [
        '<script setup>const themeStyle = "color: var(--color-muted)"</script>',
        "<template>",
        '  <b style="color: var(--color-muted); color: #ff0000" />',
        '  <b :style="themeStyle" />',
        '  <b style="--label: &quot;;color: var(--color-muted);&quot;; color: #ff0000" />',
        "  <b :style=\"{ color: 'var(${activeCssVar})' }\" />",
        "  <b :style=\"{ color: 'color: var(--color-muted)' }\" />",
        "</template>",
      ].join("\n"),
    },
  });
  expect(sites(result.diagnostics).map((diagnostic) => diagnostic.range!.line)).toEqual([
    3, 5, 6, 7,
  ]);
  for (const diagnostic of result.diagnostics) {
    expect(diagnostic.why).toContain("overrides the element's classes");
    expect(diagnostic.why).not.toMatch(/comes from a theme variable|keeps the same look/);
  }
});

test("DS0004 skips theme-variable and runtime inline styles and keeps constant ones", async () => {
  const source = [
    "<script setup>",
    "const props = defineProps(['top', 'color'])",
    "const frame = { top: props.top }",
    "</script>",
    "<template>",
    '  <h2 style="color: var(--ink-muted)" />',
    '  <b style="color: var(--ink-muted); margin: 4px" />',
    '  <i style="--background: var(--radial-gradient-blue)" />',
    '  <i style="--background: #ff0000" />',
    "  <i :style=\"{ background: 'var(--radial-gradient-blue)' }\" />",
    '  <b style="color: #ff0000" />',
    '  <b :style="{ zIndex: 50 }" />',
    '  <b :style="{ top: `${props.top}px` }" />',
    '  <b :style="{ color: props.color }" />',
    '  <b :style="{ opacity: ready ? 1 : 0 }" />',
    '  <b :style="`width: ${props.top}px; margin: 4px`" />',
    '  <b :style="frame" />',
    "</template>",
    "",
  ].join("\n");
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: { "src/styles.css": theme, "src/Story.vue": source },
  });
  expect(
    sites(result.diagnostics).map((d) => [d.range!.line, d.why.split(" ").slice(0, 4).join(" ")]),
  ).toEqual([
    [7, "Inline style sets margin."],
    [9, "Custom property --background hardcodes"],
    [11, "Inline style sets color."],
    [12, "Inline style sets zIndex."],
  ]);
});

test("DS0004 skips static keys that sit beside a runtime key and keeps all-static bindings", async () => {
  const source = [
    "<script setup>",
    "const props = defineProps(['top', 'width'])",
    "</script>",
    "<template>",
    "  <b :style=\"{ width: `${props.width}px`, height: '100%' }\" />",
    "  <b :style=\"{ height: ready ? '100%' : 'auto', width: props.width }\" />",
    '  <b :style="`top: ${props.top}px; z-index: 100;`" />',
    "  <b :style=\"{ height: '100%', width: '100%' }\" />",
    '  <b :style="`z-index: 100; margin: 4px`" />',
    '  <b :style="{ marginLeft: 0 }" />',
    "</template>",
    "",
  ].join("\n");
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: { "src/styles.css": theme, "src/Story.vue": source },
  });
  expect(sites(result.diagnostics).map((d) => d.range!.line)).toEqual([8, 8, 9, 9, 10]);
});

test("DS0004 classifies effective entries of spread style objects", async () => {
  const source = [
    '<script setup lang="ts">',
    "const props = defineProps(['width', 'property'])",
    "const base = { height: '100%' }",
    "const mixed = { ...base, width: props.width }",
    "</script>",
    "<template>",
    "  <b :style=\"{ ...{ width: '100%' }, height: '100%' }\" />",
    "  <b :style=\"{ ...{ height: '100%' }, width: props.width }\" />",
    '  <b :style="mixed" />',
    "  <b :style=\"{ [props.property]: 1, height: '100%' }\" />",
    "  <b :style=\"{ ...{ width: props.width }, width: '100%', height: '100%' }\" />",
    "  <b :style=\"{ ...base, ['width']: '100%' }\" />",
    '  <b v-bind="{ style: { ...base, width: props.width } }" />',
    "  <b :style=\"{ ...props, height: '100%' }\" />",
    "</template>",
  ].join("\n");
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: { "src/styles.css": theme, "src/Story.vue": source },
  });
  expect(sites(result.diagnostics).map((d) => d.range!.line)).toEqual([3, 7, 7, 11, 11, 12]);
});

test("DS0004 ignores CSS comments when looking for runtime declarations", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: {
      "src/styles.css": theme,
      "src/Story.vue": [
        "<template>",
        '  <b :style="`height: 100%; /* ${id} */`" />',
        "  <b :style=\"`height: 100%; content: '/* ${id} */'`\" />",
        "</template>",
      ].join("\n"),
    },
  });
  expect(sites(result.diagnostics).map((d) => d.range!.line)).toEqual([2]);
});

test("DS0004 skips arithmetic over a theme variable or the element's own box", async () => {
  const source = [
    "<template>",
    '  <i style="top: calc(var(--sticky-fold) + 1rem)" />',
    "  <i :style=\"{ width: 'calc(100% * (3 / 24))' }\" />",
    "  <i :style=\"{ top: 'min(var(--a), 2rem)' }\" />",
    '  <i style="width: calc(100% - 13px)" />',
    '  <i style="margin: calc(2rem + 13px)" />',
    '  <i style="top: calc(\n    var(--sticky-fold) + 1rem\n  )" />',
    "  <i :style=\"{ margin: 'calc(2rem /* var(--unused) */ + 13px)' }\" />",
    "</template>",
    "",
  ].join("\n");
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: { "src/styles.css": theme, "src/Story.vue": source },
  });
  expect(
    sites(result.diagnostics).map((d) => [d.range!.line, d.why.split(" ").slice(0, 4).join(" ")]),
  ).toEqual([
    [5, "Inline style sets width."],
    [6, "Inline style sets margin."],
    [10, "Inline style sets margin."],
  ]);
});

test("DS0004 skips inline styles on svg elements and keeps them on the HTML around them", async () => {
  const source = [
    "<script setup>",
    "const paint = { fill: '#f00' }",
    "const shared = { fill: '#00f' }",
    "</script>",
    "<template>",
    '  <svg viewBox="0 0 10 10"><polygon style="fill:#CA2C31" /><g><path :style="{ stroke: \'#fff\' }" /></g><path :style="paint" /><path :style="shared" /></svg>',
    '  <svg><foreignObject><div style="color: #f00" /></foreignObject></svg>',
    '  <b style="fill:#CA2C31" />',
    '  <i :style="shared" />',
    "</template>",
    "",
  ].join("\n");
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: { "src/styles.css": theme, "src/Logo.vue": source },
  });
  expect(
    sites(result.diagnostics).map((d) => [d.range!.line, d.why.split(" ").slice(0, 4).join(" ")]),
  ).toEqual([
    [3, "Inline style sets fill."],
    [7, "Inline style sets color."],
    [8, "Inline style sets fill."],
  ]);
});

test("DS0004 keeps inline values backed by constants", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: {
      "src/styles.css": theme,
      "src/Box.vue": [
        "<script setup lang='ts'>",
        "const props = defineProps<{ color: string }>()",
        "const fixedColor = '#f00' as const",
        "const alias = fixedColor",
        "const fixedCss = 'color: #f00'",
        "const runtimeColor = props.color",
        "const palette = { red: '#f00', css: 'color: #f00', live: props.color, themed: 'var(--color-primary)' } as const",
        "const mutable = { red: '#f00' }",
        "mutable.red = props.color",
        "</script>",
        "<template>",
        '<b :style="{ color: alias }" />',
        '<b :style="fixedCss" />',
        "<b :style=\"{ color: `#${'f00'}` }\" />",
        '<b :style="{ color: runtimeColor }" />',
        '<b v-for="alias in [runtimeColor]" :style="{ color: alias }" />',
        '<b :style="{ color: palette.red }" />',
        '<b :style="palette.css" />',
        "<b :style=\"{ color: `#${palette['red']}` }\" />",
        '<b :style="{ color: palette.live }" />',
        '<b :style="{ color: palette.themed }" />',
        '<b :style="{ color: mutable.red }" />',
        "</template>",
      ].join("\n"),
    },
  });
  expect(sites(result.diagnostics).map(({ range }) => range?.line)).toEqual([
    12, 13, 14, 17, 18, 19,
  ]);
});

test("DS0004 skips object members that Vue templates can change", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: {
      "src/styles.css": theme,
      "src/Box.vue": [
        "<script setup>",
        "import { ref } from 'vue'",
        "const props = defineProps(['color'])",
        "const visible = ref(false)",
        "const palette = { red: '#f00' }",
        "const escaped = { red: '#f00' }",
        "const nested = { colors: { red: '#f00' } }",
        "const model = { red: '#f00' }",
        "const fixed = { red: '#f00' }",
        "</script>",
        "<template>",
        '<button @click="palette.red = props.color; visible = true" />',
        '<b v-if="visible" :style="{ color: palette.red }" />',
        '<Other :palette="escaped" />',
        '<b :style="{ color: escaped.red }" />',
        '<Other :palette="nested.colors" />',
        '<b :style="{ color: nested.colors.red }" />',
        '<input v-model="model.red" />',
        '<b :style="{ color: model.red }" />',
        '<b v-for="fixed in [escaped]" @click="fixed.red = props.color" />',
        '<b :style="{ color: fixed.red }">{{ fixed.red }}</b>',
        "</template>",
      ].join("\n"),
    },
  });
  expect(sites(result.diagnostics).map(({ range }) => range?.line)).toEqual([21]);
});

test.each([
  ["<span>{{ palette[props.variant] }}</span>", [7, 8]],
  ['<button @click="palette.blue = props.color" />', [7]],
  ['<button @click="palette[props.variant] = props.color" />', []],
])("DS0004 checks which style member can change (%s)", async (use, lines) => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: {
      "src/styles.css": theme,
      "src/Box.vue": [
        "<script setup>",
        "const props = defineProps(['variant', 'color'])",
        "const palette = { red: '#f00', blue: '#00f' }",
        "</script>",
        "<template>",
        use,
        '<b :style="{ color: palette.red }" />',
        '<b :style="{ color: palette.blue }" />',
        "</template>",
      ].join("\n"),
    },
  });
  expect(sites(result.diagnostics).map(({ range }) => range?.line)).toEqual(lines);
});

test("DS0004 honors effective property denies before default exemptions", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    config: {
      rules: {
        "design-system/no-inline-styles": [
          "warn",
          {
            deny: ["color"],
            contracts: [
              { pattern: "^Card$", message: "Keep the inherited policy." },
              { pattern: "^Panel$", deny: ["background-*"], message: "Use the panel theme." },
            ],
          },
        ],
      },
    },
    files: {
      "src/styles.css": theme,
      "src/Box.vue": [
        "<template>",
        '<b :style="{ color: props.color }" />',
        '<b style="color: var(--color-primary)" />',
        '<Card :style="{ color: props.color }" />',
        '<Panel :style="{ color: props.color, backgroundColor: props.color }" />',
        "<Panel :style=\"{ backgroundColor: 'var(--color-primary)' }\" />",
        "</template>",
      ].join("\n"),
    },
  });
  expect(sites(result.diagnostics).map(({ range }) => range?.line)).toEqual([2, 3, 4, 5, 6]);
  expect(sites(result.diagnostics).at(-1)?.why).toContain("Use the panel theme.");
});

test.each([
  [{ settings: { note: "See DESIGN.md." } }, "See DESIGN.md."],
  [{ message: "Use the design system." }, "Use the design system."],
])(
  "wording does not change DS0003, DS0004 and DS0012 exemptions (%j)",
  async (options, wording) => {
    const result = await runProjectFixture({
      framework: "vue",
      dependencies: tailwind,
      rules: [noRawColors, noFixedColors, noArbitraryValues, noInlineStyles],
      config: {
        rules: {
          "design-system/no-fixed-colors": ["warn", options],
          "design-system/no-arbitrary-values": ["warn", options],
          "design-system/no-inline-styles": ["warn", options],
        },
      },
      files: {
        "src/styles.css": theme,
        "src/BrandLogo.vue": [
          "<template>",
          '<svg><path fill="#ff0000" /></svg>',
          '<b class="bg-red-500" />',
          '<b class="w-[calc(100%_-_2rem)]" />',
          '<b class="top-[50%]" />',
          '<b :style="{ color: props.color }" />',
          '<b style="color: var(--color-primary)" />',
          '<b style="color: #ff0000" />',
          "<b :style=\"{ '--probe': '#0000' }\" />",
          "</template>",
        ].join("\n"),
      },
    });
    expect(sites(result.diagnostics).map(({ code, range }) => [code, range?.line])).toEqual([
      ["DS0012", 3],
      ["DS0003", 5],
      ["DS0004", 8],
    ]);
    for (const diagnostic of result.diagnostics) expect(diagnostic.why).toContain(wording);
  },
);

test("directus/docs app/components/DocsSearchPalette.vue:759 binds the scroll mask Nuxt UI computes", async () => {
  const source = [
    '<script setup lang="ts">',
    "import { useScrollShadow as useShadow } from '@nuxt/ui/composables'",
    "const filterChipsEl = useTemplateRef<HTMLElement>('filterChipsEl')",
    "const { style: filterChipsShadowStyle } = useScrollShadow(filterChipsEl, {",
    "  orientation: 'horizontal',",
    "  size: 24,",
    "})",
    "const shadow = useScrollShadow(filterChipsEl)",
    "const imported = useShadow(filterChipsEl)",
    "const { isOverflowing } = useScrollShadow(filterChipsEl)",
    "const { style: own } = useOwnShadow(filterChipsEl)",
    "</script>",
    "<template>",
    '  <div ref="filterChipsEl" :style="filterChipsShadowStyle" />',
    '  <div :style="shadow.style" />',
    '  <div :style="imported.style" />',
    '  <div :style="isOverflowing" />',
    '  <div :style="own" />',
    "</template>",
  ].join("\n");
  const run = (dependencies: Record<string, string>) =>
    runProjectFixture({
      framework: "nuxt",
      dependencies,
      rules: [noDynamicInlineStyles],
      files: {
        ".nuxt/doctor.manifest.json": scrollShadowManifest(
          "/project/node_modules/.pnpm/@nuxt+ui@4.13.1/node_modules/@nuxt/ui/dist/runtime/composables/useScrollShadow.js",
        ),
        "app/assets/main.css": nuxtUiCss,
        "app/components/DocsSearchPalette.vue": source,
      },
    });
  const lines = (result: Awaited<ReturnType<typeof run>>) =>
    sites(result.diagnostics).map((diagnostic) => diagnostic.range!.line);
  expect(lines(await run({ ...tailwind, "@nuxt/ui": "^4.12.0" }))).toEqual([17, 18]);
  expect(lines(await run(tailwind))).toEqual([14, 15, 16, 17, 18]);
});

function scrollShadowManifest(from: string, autoImportEnabled = true) {
  return JSON.stringify({
    generatedAt: new Date().toISOString(),
    appDir: "app",
    autoImportEnabled,
    runtimeAutoImports: [{ name: "useScrollShadow", from }],
  });
}

test.each([undefined, { settings: { note: "See DESIGN.md." } }])(
  "DS0010 retains styles from template locals that shadow Nuxt UI bindings (%j)",
  async (options) => {
    const file = "app/components/Panel.vue";
    const source = `<script setup lang="ts">
import { useScrollShadow } from '@nuxt/ui/composables'
const { style } = useScrollShadow()
const item = useScrollShadow()
const styles = getStyles()
</script>
<template>
  <div :style="style" />
  <div :style="item.style" />
  <div v-for="style in styles" :style="style" />
  <List v-slot="{ item }"><div :style="item.style" /></List>
</template>`;
    const result = await runProjectFixture({
      framework: "nuxt",
      dependencies: { ...tailwind, "@nuxt/ui": "^4.13.1" },
      rules: [noDynamicInlineStyles],
      config: options && { rules: { [noDynamicInlineStyles.meta.id]: ["warn", options] } },
      files: { "app/assets/main.css": nuxtUiCss, [file]: source },
    });
    expect(sites(result.diagnostics).map(({ range }) => range!.line)).toEqual([10, 11]);
  },
);

test.each([
  ["project winner", "./app/composables/useScrollShadow.ts", true, [2, 3]],
  ["missing registry", undefined, true, [2, 3]],
  ["package winner", "@nuxt/ui/dist/runtime/composables/useScrollShadow", true, []],
  ["implicit imports disabled", "@nuxt/ui/dist/runtime/composables/useScrollShadow", false, [2]],
] as const)("DS0010 uses the Nuxt import registry: %s", async (_, from, enabled, expected) => {
  const sfc = (importStatement: string, call: string) => `<script setup lang="ts">
${importStatement}
const { style } = ${call}()
</script>
<template><div :style="style" /></template>`;
  const result = await runProjectFixture({
    framework: "nuxt",
    dependencies: { ...tailwind, "@nuxt/ui": "^4.13.1" },
    rules: [noDynamicInlineStyles],
    files: {
      ...(from && { ".nuxt/doctor.manifest.json": scrollShadowManifest(from, enabled) }),
      "app/assets/main.css": nuxtUiCss,
      "app/composables/useScrollShadow.ts": "export const useScrollShadow = () => ({ style: {} })",
      "app/components/1.vue": sfc(
        "import { useScrollShadow } from '@nuxt/ui/composables'",
        "useScrollShadow",
      ),
      "app/components/2.vue": sfc("", "useScrollShadow"),
      "app/components/3.vue": sfc(
        "import { useScrollShadow as useShadow } from '#imports'",
        "useShadow",
      ),
    },
  });
  expect(sites(result.diagnostics).map(({ file }) => Number(/(\d)\.vue$/.exec(file)?.[1]))).toEqual(
    expected,
  );
});

test("DS0004 skips custom properties set to a transparent color and keeps painted ones", async () => {
  const source = [
    "<template>",
    "  <i :style=\"{ '--vis-crosshair': '#0000', '--vis-edge': 'transparent', '--vis-tint': '#00000000' }\" />",
    "  <i :style=\"{ '--vis-fill': '#ff0000' }\" />",
    "  <i :style=\"{ '--vis-mix': 'color-mix(in srgb, #0000 50%, #ff0000)' }\" />",
    '  <i style="--vis-line: #0000" />',
    '  <i style="--vis-line: #0000; --vis-fill: #ff0000" />',
    "  <i :style=\"{ '--vis-mix': '/* ) */ color-mix(in srgb, #0000, currentColor)' }\" />",
    '  <i style="--vis-repeated: #0000; --vis-repeated: #ff0000" />',
    "  <i :style=\"{ '--vis-line': 'rgb(255 0 0 / 0%)' }\" />",
    "</template>",
    "",
  ].join("\n");
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    files: { "src/styles.css": theme, "src/Story.vue": source },
  });
  expect(
    sites(result.diagnostics).map((d) => [d.range!.line, d.why.split(" ").slice(0, 3).join(" ")]),
  ).toEqual([
    [3, "Custom property --vis-fill"],
    [4, "Custom property --vis-mix"],
    [6, "Custom property --vis-fill"],
    [7, "Custom property --vis-mix"],
    [8, "Custom property --vis-repeated"],
  ]);
});

test("DS0004 honors effective denies for transparent custom properties", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: tailwind,
    rules: [noInlineStyles],
    config: {
      rules: {
        "design-system/no-inline-styles": [
          "warn",
          {
            deny: ["--global"],
            contracts: [
              { pattern: "^Panel$", deny: ["--panel-*"] },
              { pattern: "^Card$", message: "Use the card theme." },
            ],
          },
        ],
      },
    },
    files: {
      "src/styles.css": theme,
      "src/Box.vue": [
        "<template>",
        "<i :style=\"{ '--global': '#0000' }\" />",
        "<Panel :style=\"{ '--panel-color': '#0000' }\" />",
        "<Panel :style=\"{ '--global': '#0000' }\" />",
        "<Card :style=\"{ '--probe': '#0000' }\" />",
        "<Card :style=\"{ '--global': '#0000' }\" />",
        "</template>",
      ].join("\n"),
    },
  });
  expect(sites(result.diagnostics).map(({ range }) => range?.line)).toEqual([2, 3, 6]);
  expect(sites(result.diagnostics).at(-1)?.why).toContain("Use the card theme.");
});
