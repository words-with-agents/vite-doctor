import { relative } from "pathe";
import { expect, test } from "vite-plus/test";
import { createRule, type RuleContext } from "../../../src/core/index.ts";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import {
  runNativeDesignSystemRule,
  type NativeDesignSystemRule,
  type NativeFinding,
  type NativeHost,
} from "../../../src/rule-packs/design-system/rules/native-host.ts";
import {
  nativeSitesFor,
  type NativeSite,
  type SiteString,
  type StyleEntry,
} from "../../../src/rule-packs/design-system/rules/native-sites.ts";
import { nativeThemeFor } from "../../../src/rule-packs/design-system/rules/native-theme.ts";

async function probe<T>(
  files: Record<string, string>,
  read: (ctx: RuleContext) => T,
  options: { framework?: "vue" | "vite"; config?: unknown } = {},
): Promise<Record<string, T>> {
  const seen: Record<string, T> = {};
  const rule = createRule({
    meta: {
      id: "fixture/native-probe",
      title: "Native host probe",
      description: "Reads the native host for the parity tests.",
      category: "ui",
      severity: "warn",
      confidence: "heuristic-medium",
      sourceKinds: ["app", "layer"],
      execution: "file",
      cost: "medium",
      cacheScope: "none",
    },
    create(ctx: RuleContext) {
      seen[ctx.file.relativePath] = read(ctx);
    },
  });
  await runProjectFixture({
    framework: options.framework ?? "vite",
    dependencies: { tailwindcss: "^4.0.0" },
    rules: [rule],
    files,
  });
  return seen;
}

const themes: Record<string, Record<string, string>> = {
  "v4 @theme": {
    "src/styles.css":
      '@import "tailwindcss";\n@theme { --color-primary: #3b82f6; --color-muted: #f4f4f5; --radius-lg: 8px; }\n',
    "src/a.tsx": "export const a = 1\n",
  },
  "v4 @theme inline with root variables and dark scope": {
    "src/styles.css":
      '@import "tailwindcss";\n:root { --background: #fff; }\n.dark { --background: #000; --color-dark-only: red; }\n@theme inline { --color-background: var(--background); --color-ring: oklch(0.7 0.1 200); }\n',
    "src/a.tsx": "export const a = 1\n",
  },
  "reset and removal": {
    "src/styles.css":
      '@import "tailwindcss";\n@theme { --color-*: initial; --color-brand: #123456; --color-gone: red; --color-gone: initial; }\n',
    "src/a.tsx": "export const a = 1\n",
  },
  "imported theme file": {
    "src/styles.css": '@import "tailwindcss";\n@import "./tokens.css";\n',
    "src/tokens.css": "@theme { --color-brand: #123456; }\n",
    "src/a.tsx": "export const a = 1\n",
  },
  "components.json css path": {
    "components.json": JSON.stringify({ tailwind: { css: "app/globals.css" } }),
    "app/globals.css": '@import "tailwindcss";\n@theme { --color-primary: red; }\n',
    "src/styles.css":
      '@import "tailwindcss";\n@theme { --color-a: red; --color-b: red; --color-c: red; }\n',
    "src/a.tsx": "export const a = 1\n",
  },
  "components.json css path that is missing": {
    "components.json": JSON.stringify({ tailwind: { css: "app/missing.css" } }),
    "src/styles.css": '@import "tailwindcss";\n@theme { --color-a: red; }\n',
    "src/a.tsx": "export const a = 1\n",
  },
  "package without a Tailwind stylesheet": {
    "src/plain.css": ".card { color: red; }\n",
    "src/a.tsx": "export const a = 1\n",
  },
  "no stylesheet": { "src/a.tsx": "export const a = 1\n" },
  "monorepo packages with their own themes": {
    "packages/a/package.json": '{"name":"a"}',
    "packages/a/src/styles.css": '@import "tailwindcss";\n@theme { --color-from-a: red; }\n',
    "packages/a/src/a.tsx": "export const a = 1\n",
    "packages/b/package.json": '{"name":"b"}',
    "packages/b/src/styles.css": '@import "tailwindcss";\n@theme { --color-from-b: red; }\n',
    "packages/b/src/b.tsx": "export const b = 1\n",
    "src/root.css": '@import "tailwindcss";\n@theme { --color-from-root: red; }\n',
    "src/root.tsx": "export const root = 1\n",
  },
};

test.each(Object.entries(themes))(
  "reads the same theme file and color tokens as @shadcn/lint: %s",
  async (_name, files) => {
    const { project } = await import("@shadcn/lint");
    const results = await probe(files, (ctx) => {
      const theme = nativeThemeFor(ctx, ctx.file.path);
      const upstreamFile = project.themeFileFor(ctx.file.path);
      const upstreamTokens = project.colorTokensFor(ctx.file.path);
      const rel = (file: string | null) => (file ? relative(ctx.project.root, file) : null);
      return {
        native: {
          file: rel(theme.themeFile),
          tokens: theme.colorTokens && [...theme.colorTokens].toSorted(),
        },
        upstream: {
          file: rel(upstreamFile),
          tokens: upstreamTokens && [...upstreamTokens].toSorted(),
        },
      };
    });
    const sources = Object.entries(results).filter(([path]) => path.endsWith(".tsx"));
    expect(sources.length).toBeGreaterThan(0);
    for (const [, { native, upstream }] of sources) expect(native).toEqual(upstream);
  },
);

test("keeps each workspace package's own theme", async () => {
  const results = await probe(themes["monorepo packages with their own themes"]!, (ctx) => {
    const tokens = nativeThemeFor(ctx, ctx.file.path).colorTokens;
    return tokens && [...tokens];
  });
  expect(results["packages/a/src/a.tsx"]).toEqual(["from-a"]);
  expect(results["packages/b/src/b.tsx"]).toEqual(["from-b"]);
  expect(results["src/root.tsx"]).toEqual(["from-root"]);
});

function projection(ctx: RuleContext, settings = {}) {
  return nativeSitesFor(ctx, settings).sites.map((site: NativeSite) => ({
    kind: site.kind,
    attribute: site.attribute,
    element: site.element,
    helper: site.helper,
    strings: site.strings.map((string: SiteString) => string.value),
    unresolved: site.unresolved.length,
    style: site.style?.map((entry: StyleEntry) => [entry.property, entry.value]),
    paint: site.paint?.value,
  }));
}

test("reads class, style, and paint sites in TSX and JSX", async () => {
  const results = await probe(
    {
      "src/Card.tsx": [
        "export const Card = ({ active, tone }: { active: boolean; tone: string }) => (",
        '  <div className="bg-red-500 p-[13px]" style={{ color: "red", margin: 4, width: tone }}>',
        '    <Button className={cn("rounded-none", active && "font-bold", { "px-2": active }, tone)} />',
        "    <Box className={`px-${active ? 2 : 4} flex`} />",
        '    <svg fill="#ff0000" stroke={"blue"}><stop stopColor="red" stop-color="green" /></svg>',
        "  </div>",
        ")",
      ].join("\n"),
      "src/button.jsx":
        'export const b = () => <a class="x y" className={clsx("a", ["b", "c"])} />\n',
    },
    (ctx) => projection(ctx),
  );
  expect(results["src/Card.tsx"]).toEqual([
    {
      kind: "class",
      attribute: "className",
      element: "div",
      helper: null,
      strings: ["bg-red-500 p-[13px]"],
      unresolved: 0,
    },
    {
      kind: "style",
      attribute: "style",
      element: "div",
      helper: null,
      strings: [],
      unresolved: 0,
      style: [
        ["color", "red"],
        ["margin", "4"],
        ["width", null],
      ],
    },
    {
      kind: "class",
      attribute: "className",
      element: "Button",
      helper: null,
      strings: ["rounded-none", "font-bold", "px-2"],
      unresolved: 1,
    },
    {
      kind: "class",
      attribute: "className",
      element: "Box",
      helper: null,
      strings: [" flex"],
      unresolved: 1,
    },
    expect.objectContaining({ kind: "paint", attribute: "fill", element: "svg", paint: "#ff0000" }),
    expect.objectContaining({ kind: "paint", attribute: "stroke", element: "svg", paint: "blue" }),
    expect.objectContaining({
      kind: "paint",
      attribute: "stopColor",
      element: "stop",
      paint: "red",
    }),
    expect.objectContaining({
      kind: "paint",
      attribute: "stop-color",
      element: "stop",
      paint: "green",
    }),
  ]);
  expect(results["src/button.jsx"]).toEqual([
    expect.objectContaining({ attribute: "class", strings: ["x y"] }),
    expect.objectContaining({ attribute: "className", strings: ["a", "b", "c"] }),
  ]);
});

test("reads helper calls outside attributes, with configured helpers and variants", async () => {
  const source = [
    'const base = cva("rounded", { variants: { size: { sm: "text-sm", lg: "text-lg" } }, compoundVariants: [{ size: "sm", class: "px-1" }] })',
    'const merged = twMerge("a", utils.cn("b"), custom("c"), fancy({ base: "d" }))',
    'export const el = <div className={cn("e", cn("f"))} />',
  ].join("\n");
  const results = await probe({ "src/ui.tsx": source }, (ctx) =>
    projection(ctx, { mergeFunctions: ["custom", "utils.cn"], variantFunctions: ["fancy"] }),
  );
  const helpers = results["src/ui.tsx"]!.filter((site) => site.kind === "helper");
  expect(helpers.map((site) => [site.helper, site.strings])).toEqual([
    ["cva", ["rounded", "text-sm", "text-lg", "px-1"]],
    ["twMerge", ["a", "b", "c", "d"]],
  ]);
  expect(results["src/ui.tsx"]!.filter((site) => site.kind === "class")).toHaveLength(1);
});

test("reads plain TypeScript helper calls only", async () => {
  const results = await probe(
    {
      "src/variants.ts":
        'export const v = tv({ base: "flex", variants: { on: { true: "bg-primary" } } })\n',
    },
    (ctx) => projection(ctx),
  );
  expect(results["src/variants.ts"]).toEqual([
    expect.objectContaining({ kind: "helper", helper: "tv", strings: ["flex", "bg-primary"] }),
  ]);
});

test("reads class, style, and paint sites in Vue templates", async () => {
  const results = await probe(
    {
      "src/Card.vue": [
        '<script setup lang="ts">',
        'const a = cn("from-script")',
        "</script>",
        "<template>",
        "  <section class=\"bg-red-500 p-[13px]\" :class=\"[active ? 'a' : 'b', { c: on }]\" v-bind:class=\"cn('d', e)\">",
        '    <Button :style="{ color: \'red\', top: 0 }" style="margin: 1px; color: red" />',
        '    <svg fill="#fff" :stroke="\'blue\'" />',
        "    <p class=\"caf&eacute; &amp; x\">{{ clsx('in-text') }}</p>",
        "  </section>",
        "</template>",
      ].join("\n"),
    },
    (ctx) => projection(ctx),
    { framework: "vue" },
  );
  expect(results["src/Card.vue"]).toEqual([
    expect.objectContaining({ kind: "helper", helper: "cn", strings: ["from-script"] }),
    expect.objectContaining({
      kind: "class",
      attribute: "class",
      element: "section",
      strings: ["bg-red-500 p-[13px]"],
    }),
    expect.objectContaining({
      kind: "class",
      attribute: "class",
      element: "section",
      strings: ["a", "b", "c"],
    }),
    expect.objectContaining({
      kind: "class",
      attribute: "class",
      element: "section",
      strings: ["d"],
      unresolved: 1,
    }),
    expect.objectContaining({
      kind: "style",
      element: "Button",
      style: [
        ["color", "red"],
        ["top", "0"],
      ],
    }),
    expect.objectContaining({
      kind: "style",
      element: "Button",
      style: [
        ["margin", "1px"],
        ["color", "red"],
      ],
    }),
    expect.objectContaining({ kind: "paint", attribute: "fill", paint: "#fff" }),
    expect.objectContaining({ kind: "paint", attribute: "stroke", paint: "blue" }),
    expect.objectContaining({ kind: "class", element: "p", strings: ["café & x"] }),
    expect.objectContaining({ kind: "helper", helper: "clsx", strings: ["in-text"] }),
  ]);
});

test("gives each string the offsets it has in the source", async () => {
  const source = '<template>\n  <p class="caf&eacute; x" :class="cn(\'b\')" />\n</template>\n';
  const results = await probe(
    { "src/P.vue": source },
    (ctx) =>
      nativeSitesFor(ctx).sites.flatMap((site) =>
        site.strings.map((string) => ({
          value: string.value,
          text: ctx.file.text.slice(string.start, string.end),
          decoded: string.decoded,
        })),
      ),
    { framework: "vue" },
  );
  expect(results["src/P.vue"]).toEqual([
    { value: "café x", text: "caf&eacute; x", decoded: true },
    { value: "b", text: "'b'", decoded: false },
  ]);
});

const flagRed: NativeDesignSystemRule = {
  name: "no-raw-colors",
  messages: { raw: 'Replace "{{className}}" with a token.' },
  check(host: NativeHost): NativeFinding[] {
    return host.sites.sites.flatMap((site) =>
      site.strings
        .filter((string) => string.value.includes("bg-red-500"))
        .map((string): NativeFinding => ({
          messageId: "raw",
          data: { className: "bg-red-500" },
          start: string.start,
          end: string.end,
        })),
    );
  },
};

test("runs a native Rule and honors eslint-disable comments", async () => {
  const results = await probe(
    {
      "src/Rule.tsx": [
        'export const a = <i className="bg-red-500" />',
        "// eslint-disable-next-line shadcn/no-raw-colors",
        'export const b = <i className="bg-red-500" />',
        'export const c = <i className="bg-red-500" /> // eslint-disable-line no-raw-colors',
        "/* eslint-disable shadcn/no-raw-colors */",
        'export const d = <i className="bg-red-500" />',
        "/* eslint-enable shadcn/no-raw-colors */",
        "/* eslint-disable shadcn/no-inline-styles */",
        'export const e = <i className="bg-red-500" />',
      ].join("\n"),
    },
    (ctx) =>
      runNativeDesignSystemRule(ctx, flagRed).map(
        ({ ruleId, messageId, message, line, column, endColumn }) => ({
          ruleId,
          messageId,
          message,
          line,
          column,
          endColumn,
        }),
      ),
  );
  expect(results["src/Rule.tsx"]).toEqual([
    {
      ruleId: "no-raw-colors",
      messageId: "raw",
      message: 'Replace "bg-red-500" with a token.',
      line: 1,
      column: 31,
      endColumn: 43,
    },
    expect.objectContaining({ line: 9 }),
  ]);
});
