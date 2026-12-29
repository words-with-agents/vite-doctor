import { Linter } from "eslint";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tsParser from "@typescript-eslint/parser";
import vueParser from "vue-eslint-parser";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { parseSfcFile } from "../../../src/core/internal/sfc.ts";
import {
  ShadcnLinter,
  type LintMessage,
  type RuleEntry,
  type ShadcnPlugin,
} from "../../../src/rule-packs/design-system/rules/shadcn-runner.ts";

// The runner replaces `eslint.Linter` for the six @shadcn/lint Rules, so every message must match
// what ESLint, @typescript-eslint/parser and vue-eslint-parser produce for the same file.

const { plugin: eslintPlugin } = await import("@shadcn/lint");
// Boundary: the plugin's Rules are typed by the ESLint contexts they were written against.
const plugin = eslintPlugin as unknown as ShadcnPlugin;
const ruleNames = Object.keys(plugin.rules).map((name) => `shadcn/${name}`);
const cwd = mkdtempSync(join(tmpdir(), "shadcn-parity-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

type Entries = Record<string, RuleEntry>;
const allRules: Entries = Object.fromEntries(ruleNames.map((name) => [name, "error"]));

// ESLint's Ajv caches schemas that differ only in key order, so which Rule's property order it
// lists after an unknown option depends on which Rule it validated first. Sorting removes that.
const sortedProperties = (message: string) =>
  message.replace(
    /(Expected properties: )(.*)\./,
    (_, label: string, list: string) => `${label}${list.split(", ").sort().join(", ")}.`,
  );

function pick(message: LintMessage | Linter.LintMessage) {
  // typescript-eslint and oxc word syntax errors and place their columns differently.
  if (message.fatal && message.message.startsWith("Parsing error:"))
    return { ruleId: message.ruleId, fatal: true, line: message.line, message: "Parsing error" };
  return {
    ruleId: message.ruleId,
    messageId: message.messageId,
    message: sortedProperties(message.message),
    line: message.line,
    column: message.column,
    endLine: message.endLine,
    endColumn: message.endColumn,
    fix: message.fix,
    suggestions: message.suggestions?.map((suggestion) => ({
      messageId: suggestion.messageId,
      desc: suggestion.desc,
      fix: suggestion.fix,
    })),
  };
}

function viaEslint(file: string, text: string, rules: Entries, settings: unknown) {
  const vueLang = /<script[^>]*lang="(tsx?|jsx)"/.exec(text)?.[1];
  const shared = {
    plugins: { shadcn: eslintPlugin },
    settings: { shadcn: settings },
    rules,
  };
  const languageOptions = { ecmaVersion: "latest", sourceType: "module" } as const;
  const options = { filename: file, physicalFilename: join(cwd, file) };
  return new Linter({ configType: "flat", cwd }).verify(
    text,
    [
      {
        files: ["**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}"],
        languageOptions: { ...languageOptions, parser: tsParser },
        ...shared,
      },
      {
        files: ["**/*.vue"],
        languageOptions: {
          ...languageOptions,
          parser: vueParser,
          parserOptions: {
            parser: tsParser,
            ecmaFeatures: { jsx: vueLang === "jsx" || vueLang === "tsx" },
          },
        },
        ...shared,
      },
    ],
    // ESLint reads the physical path from its options, which its public type leaves out.
    options,
  );
}

async function viaRunner(file: string, text: string, rules: Entries, settings: unknown) {
  const descriptor = file.endsWith(".vue")
    ? (await parseSfcFile(join(cwd, file), text)).descriptor
    : undefined;
  return new ShadcnLinter().verify(
    text,
    { plugin, settings: { shadcn: settings }, rules },
    { filename: file, physicalFilename: join(cwd, file), cwd, descriptor },
  );
}

async function expectParity(
  file: string,
  text: string,
  rules: Entries = allRules,
  settings?: unknown,
) {
  const expected = viaEslint(file, text, rules, settings).map(pick);
  const actual = (await viaRunner(file, text, rules, settings)).map(pick);
  expect(actual).toEqual(expected);
  return expected;
}

const corpus: Record<string, string> = {
  "src/Card.tsx": [
    'import { Button } from "@/components/ui/button";',
    'import { cn } from "@/lib/utils";',
    "export function Card({ active, tone }: { active: boolean; tone: string }) {",
    '  return <div className="bg-red-500 p-[13px] text-[#ff0000] made-up-class" style={{ color: "red" }}>',
    '    <Button className={cn("rounded-none bg-blue-500", active ? "font-bold" : "")} />',
    "    <Button className={`px-${active ? 2 : 4}`} />",
    '    <Button className={cn({ "bg-green-500": active, [tone]: true }, ["w-[3px]", tone])} />',
    '    <Button className={"text-" + tone} style={{ "--x": tone, width: 3 }} {...props} />',
    '    <div className={active ? "bg-[#123456]" : undefined} style={tone} />',
    "  </div>",
    "}",
  ].join("\n"),
  "src/variants.ts": [
    'import { cva } from "class-variance-authority";',
    'import { tv } from "tailwind-variants";',
    'import { twMerge } from "tailwind-merge";',
    'export const button = cva("inline-flex bg-red-500 rounded-[5px]", {',
    "  variants: {",
    '    tone: { solid: "text-white bg-blue-600", ghost: "border-[1px] hover:bg-[#fff]" },',
    '    size: { sm: "h-[20px] text-xs", md: "unknown-utility h-9" },',
    "  },",
    '  compoundVariants: [{ tone: "solid", size: "sm", class: "p-[2px]" }],',
    "});",
    'export const card = tv({ base: "bg-white shadow-[0_0_3px_red]", variants: { a: { b: "m-[1px]" } } });',
    'export const merged = twMerge("bg-red-500", "text-[11px]", props.className);',
  ].join("\n"),
  "src/Legacy.jsx": [
    'import cx from "clsx";',
    "export const Legacy = ({ on }) => (",
    '  <section className={cx("bg-orange-300 w-[1px]", { "text-black": on })} style={{ margin: 3 }}>',
    '    <p style={{ color: "#fff" }} className="mystery">hi</p>',
    "  </section>",
    ");",
  ].join("\n"),
  "src/Svg.tsx": [
    "export const Svg = () => (",
    '  <svg viewBox="0 0 10 10" fill="#ff0000" className="text-[#00f]">',
    '    <path d="M0 0" stroke="red" fill="currentColor" />',
    '    <circle fill="url(#gradient)" stopColor="#abc" className="fill-red-500" />',
    '    <linearGradient><stop stopColor="#fff" /><stop style={{ stopColor: "blue" }} /></linearGradient>',
    "  </svg>",
    ");",
  ].join("\n"),
  "src/Style.tsx": [
    "export const Style = () => (",
    "  <>",
    "    <style>{`.a { color: red; background: #fff }`}</style>",
    '    <div style="color:red" className={"bg-red-500"} />',
    "  </>",
    ");",
  ].join("\n"),
  "src/Disabled.tsx": [
    "/* eslint-disable shadcn/no-raw-colors */",
    "export const A = () => <i className=\"bg-red-500 p-[1px]\" style={{ color: 'red' }} />;",
    "/* eslint-enable shadcn/no-raw-colors */",
    'export const B = () => <i className="bg-red-500 p-[2px]" />;',
    "// eslint-disable-next-line shadcn/no-arbitrary-values -- reason: demo",
    'export const C = () => <i className="bg-red-500 p-[3px]" />;',
    'export const D = () => <i className="bg-red-500 p-[4px]" />; // eslint-disable-line',
    "/* eslint-disable-next-line shadcn/no-raw-colors, shadcn/no-inline-styles */",
    "export const E = () => <i className=\"bg-red-500\" style={{ color: 'red' }} />;",
    "/* eslint-disable-next-line",
    "   shadcn/no-raw-colors */",
    'export const F = () => <i className="bg-red-500" />;',
    "/* eslint-disable */",
    'export const G = () => <i className="bg-red-500" />;',
    "/* eslint-enable shadcn/no-raw-colors */",
    'export const H = () => <i className="bg-red-500 w-[9px]" />;',
    "/* eslint-enable */",
    'export const I = () => <i className="bg-red-500 w-[10px]" />; /* eslint-disable-line shadcn/no-raw-colors */',
  ].join("\n"),
  "src/NestedDirectives.tsx": [
    "/* eslint-disable shadcn/no-raw-colors */",
    "// eslint-disable-next-line",
    'const a = <i className="w-[1px]" />;',
    'const b = <i className="bg-red-500" />;',
    'const c = <i className="w-[1px]" />; // eslint-disable-line',
    'const d = <i className="bg-red-500" />;',
    "/* eslint-enable */",
    'const e = <i className="bg-red-500" />;',
  ].join("\n"),
  "src/QuotedConfig.tsx": [
    "/* eslint shadcn/no-raw-colors: 'off' */",
    '/* eslint shadcn/no-arbitrary-values: ["error", {"message":"Color: not allowed"}] */',
    'const a = <i className="bg-red-500 w-[1px]" />;',
  ].join("\n"),
  "src/InlineConfig.tsx": [
    '/* eslint shadcn/no-arbitrary-values: ["error", {"deny": ["text-*"], "message": "Project text utility ban"}] */',
    '/* eslint shadcn/no-raw-colors: ["off"] */',
    '/* eslint shadcn/no-unknown-classes: "off" */',
    'export const A = () => <i className="text-xs bg-red-500 w-[1px] strange" />;',
  ].join("\n"),
  "src/BadConfig.tsx": [
    "/* eslint shadcn/no-raw-colors: [ */",
    '/* eslint shadcn/no-arbitrary-values: ["error", {"nope": 1}] */',
    "/* eslint shadcn/not-a-rule: 2 */",
    "/* eslint shadcn/no-inline-styles: 0 */",
    'export const A = () => <i className="bg-red-500 w-[1px]" style={{ color: "red" }} />;',
  ].join("\n"),
  "src/Broken.tsx": 'export const = <div className="bg-red-500" />;\n',
  // Files outside the config's globs: ESLint reports no match and the runner must stay silent too.
  "docs/guide.md": '# Guide\n\n`cn("bg-red-500")` is not code: a = = b;\n',
  "src/styles.css": ".a { color: #fff; }\n",
  "src/Plain.ts": 'export const noJsx = cn("bg-red-500 p-[2px]", cond && "weird-class");\n',
  "src/Empty.tsx": "",
  "src/Bom.tsx": '﻿export const A = () => <i className="bg-red-500" />;\n',
  "src/Crlf.tsx":
    'export const A = () => (\r\n  <i\r\n    className="bg-red-500"\r\n    style={{ color: "red" }}\r\n  />\r\n);\r\n',
  "src/Card.vue": [
    '<script setup lang="ts">',
    'import { cn } from "@/lib/utils";',
    "const props = defineProps<{ tone: string }>();",
    'const dyn = cn("bg-red-500", props.tone);',
    'const classes = ["text-[#fff]", props.tone];',
    "</script>",
    "",
    "<template>",
    '  <div class="bg-red-500 p-[13px] made-up-class" style="color: red" :class="[\'w-[2px]\', { \'bg-blue-500\': tone }]">',
    '    <Button class="rounded-none" :class="dyn" :style="{ color: \'red\', width }" />',
    '    <p v-for="(item, index) in items" :key="index" :class="item.cls" :style="item.style">{{ item.label }}</p>',
    '    <li v-for="color in colors" :class="color" v-bind:style="{ background: color }" />',
    '    <template #default="{ row }"><span :class="row.cls" class="text-[1px]" /></template>',
    '    <Comp v-slot:item="slot"><b :class="slot.c" /></Comp>',
    '    <input v-model="value" :class="classes" @click="onClick($event); other = 2" />',
    '    <svg fill="#ff0000" viewBox="0 0 1 1"><path stroke="red" :fill="paint" /><circle fill="url(#x)" /></svg>',
    '    <div class="a&quot;b bg-red-500" :class=\'"w-[3px]"\' />',
    "  </div>",
    "</template>",
    "",
    "<style scoped>",
    ".a { color: red }",
    "</style>",
  ].join("\n"),
  "src/Dual.vue": [
    "<script>",
    'export default { name: "Dual" };',
    'export const cls = "bg-red-500";',
    "</script>",
    "<script setup>",
    "const local = 'p-[2px]';",
    "</script>",
    "<template>",
    '  <div :class="local" class="bg-blue-500 m-[1px]">',
    '    <span :class="`w-[${local}]`" :style="[{ color: \'red\' }, extra]" />',
    "  </div>",
    "</template>",
  ].join("\n"),
  "src/Tsx.vue": [
    '<script setup lang="tsx">',
    'const view = <i className="bg-red-500 w-[1px]" style={{ color: "red" }} />;',
    "</script>",
    '<template><div class="bg-red-500">{{ view }}</div></template>',
  ].join("\n"),
  "src/Disabled.vue": [
    '<script setup lang="ts">',
    "// eslint-disable-next-line shadcn/no-raw-colors",
    'const a = cn("bg-red-500");',
    'const b = cn("bg-red-500");',
    "</script>",
    '<template><div class="bg-red-500" /></template>',
  ].join("\n"),
  "src/Configured.vue": [
    '<script setup lang="ts">',
    '/* eslint shadcn/no-arbitrary-values: ["error", {"deny": ["w-*"]}] */',
    "</script>",
    '<template><div class="w-[1px] w-4 bg-red-500" /></template>',
  ].join("\n"),
  "src/Broken.vue":
    '<script setup lang="ts">\nconst = ;\n</script>\n<template><div class="bg-red-500" /></template>\n',
  "src/NoTemplate.vue": '<script setup lang="ts">\nconst a = cn("bg-red-500");\n</script>\n',
  "src/OnlyTemplate.vue":
    '<template>\n  <div class="bg-red-500 w-[2px]" style="color: red">\n    <a :class="x" />\n  </div>\n</template>\n',
  "src/Bom.vue": '﻿<template><div class="bg-red-500" /></template>\n',
};

describe("runner matches ESLint for the @shadcn/lint Rules", () => {
  const found: Record<string, number> = {};
  for (const [file, text] of Object.entries(corpus)) {
    test(file, async () => {
      const messages = await expectParity(file, text);
      found[file] = messages.length;
    });
  }

  test("the corpus reports findings, so parity is not vacuous", () => {
    const withFindings = Object.entries(found).filter(([, count]) => count > 0);
    expect(withFindings.length).toBeGreaterThan(14);
    const total = Object.values(found).reduce((sum, count) => sum + count, 0);
    expect(total).toBeGreaterThan(80);
  });

  test("settings add class helpers and variant functions", async () => {
    const settings = { mergeFunctions: ["cx2", "utils.join"], variantFunctions: ["recipe"] };
    const text = [
      'export const a = cx2("bg-red-500 p-[3px]");',
      'export const b = utils.join("bg-red-500", "text-[#fff]");',
      'export const c = recipe({ base: "w-[3px]" });',
    ].join("\n");
    expect(await expectParity("src/helpers.ts", text, allRules, settings)).not.toHaveLength(0);
  });

  test("Rule options reach every Rule", async () => {
    const rules: Entries = {
      "shadcn/no-arbitrary-values": ["error", { allow: ["w-*"], message: "No arbitrary values" }],
      "shadcn/no-restyle": ["error", { deny: ["rounded-*"] }],
      "shadcn/no-raw-colors": ["error", { allow: ["bg-red-500"] }],
    };
    const text =
      'import { Button } from "@/components/ui/button";\nexport const A = () => <Button className="w-[1px] h-[2px] rounded-lg bg-red-500 text-red-600" />;\n';
    await expectParity("src/Options.tsx", text, rules);
  });

  test("each Rule alone reports what it does in a batch", async () => {
    for (const name of ruleNames) {
      for (const file of ["src/Card.tsx", "src/Card.vue"]) {
        await expectParity(file, corpus[file]!, { [name]: "error" });
      }
    }
  });

  test("a Rule with invalid options fails as ESLint does", async () => {
    const rules: Entries = { "shadcn/no-raw-colors": ["error", { nope: true }] };
    const thrown = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return sortedProperties(String(error instanceof Error ? error.message : error));
      }
      throw new Error("expected the options to be rejected");
    };
    const eslintMessage = thrown(() => viaEslint("src/x.ts", "export {};", rules, undefined));
    expect(eslintMessage).toContain("should NOT have additional properties");
    const runnerMessage = await viaRunner("src/x.ts", "export {};", rules, undefined).then(
      () => "",
      (error: unknown) => sortedProperties(String(error instanceof Error ? error.message : error)),
    );
    expect(runnerMessage).toBe(eslintMessage);
  });
});

describe("runner honors template comment directives", () => {
  // vue-eslint-parser leaves template comments out of `ast.comments`, so ESLint ignores them
  // without eslint-plugin-vue. The runner applies them, so there is no ESLint result to compare.
  const run = async (template: string) =>
    (await viaRunner("src/T.vue", `<template>\n${template}\n</template>\n`, allRules, undefined))
      .filter((message) => message.ruleId === "shadcn/no-raw-colors")
      .map((message) => message.line);

  test("eslint-disable-next-line and eslint-disable-line", async () => {
    expect(
      await run(
        [
          '  <div class="bg-red-500" />',
          "  <!-- eslint-disable-next-line shadcn/no-raw-colors -->",
          '  <div class="bg-red-500" />',
          '  <div class="bg-red-500" /> <!-- eslint-disable-line shadcn/no-raw-colors -->',
          '  <div class="bg-red-500" />',
        ].join("\n"),
      ),
    ).toEqual([2, 6]);
  });

  test("eslint-disable and eslint-enable", async () => {
    expect(
      await run(
        [
          "  <!-- eslint-disable shadcn/no-raw-colors -->",
          '  <div class="bg-red-500" />',
          "  <!-- eslint-enable shadcn/no-raw-colors -->",
          '  <div class="bg-red-500" />',
        ].join("\n"),
      ),
    ).toEqual([5]);
  });
});

describe("listeners the runner does not call", () => {
  type Create = ShadcnPlugin["rules"][string]["create"];

  async function lint(rules: Record<string, Create>) {
    const text = "<script setup>\nconst a = 1\n</script>\n<template>\n  <p />\n</template>\n";
    const { descriptor } = await parseSfcFile(join(cwd, "App.vue"), text);
    return new ShadcnLinter().verify(
      text,
      {
        plugin: {
          rules: Object.fromEntries(
            Object.entries(rules).map(([name, create]) => [
              name,
              { meta: { messages: {} }, create },
            ]),
          ),
        },
        settings: undefined,
        rules: Object.fromEntries(Object.keys(rules).map((name) => [`shadcn/${name}`, "error"])),
      },
      { filename: "App.vue", physicalFilename: join(cwd, "App.vue"), cwd, descriptor },
    );
  }

  const script =
    (selector: string): Create =>
    (context) => ({ [selector]: (node: never) => context.report({ node, message: selector }) });
  const template =
    (selector: string): Create =>
    (context) =>
      context.sourceCode.parserServices.defineTemplateBodyVisitor!(script(selector)(context));

  test("reports from script and template listeners by node type", async () => {
    const messages = await lint({ a: script("VariableDeclaration"), b: template("VElement") });
    expect(messages.map(({ ruleId, line }) => [ruleId, line])).toEqual([
      ["shadcn/a", 2],
      ["shadcn/b", 4],
      ["shadcn/b", 5],
    ]);
  });

  test.each([
    ["script", "Program:exit", script],
    ["template", "VElement:exit", template],
    ["template", "VElement[name='p']", template],
  ])("rejects the %s selector %s and names its Rule", async (_, selector, listener) => {
    await expect(lint({ good: template("VElement"), bad: listener(selector) })).rejects.toThrow(
      `Selector ${selector} of shadcn/bad is not supported by the Doctor runner`,
    );
  });
});
