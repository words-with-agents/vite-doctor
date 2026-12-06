import { expect, test } from "vite-plus/test";
import { runRuleFixture } from "../../../src/core/testkit.ts";
import { noUndefinedPropDefault } from "../../../src/rule-packs/vue/rules/vue/no-undefined-prop-default.ts";
import { preferDeclaredPropDefault } from "../../../src/rule-packs/vue/rules/vue/prefer-declared-prop-default.ts";

const sfc = (script: string, template = "<template><div /></template>") =>
  `<script setup lang="ts">\n${script}\n</script>\n${template}`;

async function codes(rule: Parameters<typeof runRuleFixture>[0]["rule"], script: string) {
  const { diagnostics } = await runRuleFixture({
    rule,
    files: { "components/Panel.vue": sfc(script) },
  });
  return diagnostics.map(({ code }) => code);
}

test("vitehub console-media-browser.vue:71 reports a script fallback for an optional string prop", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: preferDeclaredPropDefault,
    files: {
      "components/MediaBrowser.vue": sfc(
        `const props = defineProps<{ viewKey?: string; limit?: number }>()
const storageKey = computed(() => props.viewKey ?? "vitehub:console:media-view")`,
      ),
    },
  });
  expect(diagnostics.map(({ code, why }) => [code, why])).toEqual([
    ["VUE0054", expect.stringContaining('"viewKey"')],
  ]);
});

test.each([
  [
    "a destructured prop",
    `const { size } = defineProps<{ size?: number }>()\nconst n = size ?? 10`,
  ],
  [
    "a props alias declared in a local type",
    `type Props = { label?: string }\nconst props = defineProps<Props>()\nconst l = props.label ?? \`none\``,
  ],
  [
    "a type alias that spells optionality as undefined",
    `type Label = string | undefined\nconst props = defineProps<{ label?: Label }>()\nconst l = props["label"] ?? "none"`,
  ],
  [
    "a matching numeric literal in a local union",
    `type Size = (-1 | 2)\nconst { size } = defineProps<{ size?: Size }>()\nconst n = size ?? -1`,
  ],
  [
    "a matching string literal in a local union",
    `type Label = 'pending' | 'done'\nconst { label } = defineProps<{ label?: Label }>()\nconst l = label ?? \`pending\``,
  ],
])("VUE0054 reports %s", async (_, script) => {
  expect(await codes(preferDeclaredPropDefault, script)).toEqual(["VUE0054"]);
});

test("VUE0054 reports repeated fallbacks with the same value", async () => {
  const script = `const props = defineProps<{ label?: string }>()
const title = props.label ?? 'Details'
const ariaLabel = props['label'] ?? \`Details\``;
  expect(await codes(preferDeclaredPropDefault, script)).toEqual(["VUE0054", "VUE0054"]);
});

test("VUE0054 quotes non-identifier prop names in its recommendation", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: preferDeclaredPropDefault,
    files: {
      "components/Panel.vue": sfc(`const props = defineProps<{ 'aria-label'?: string }>()
const label = props['aria-label'] ?? 'Details'`),
    },
  });
  expect(diagnostics.map(({ diagnostic }) => diagnostic.fix)).toEqual([
    expect.stringContaining(`"aria-label": 'Details'`),
  ]);
  expect(diagnostics[0]?.diagnostic.fix).not.toContain("{ aria-label");
});

test.each([
  [
    "a fallback of the wrong primitive type",
    `const props = defineProps<{ size?: number }>()\nconst n = props.size ?? 'auto'`,
  ],
  [
    "a fallback outside the prop's literal union",
    `type Status = 'pending' | 'done'\nconst props = defineProps<{ status?: Status }>()\nconst s = props.status ?? 'idle'`,
  ],
  [
    "different literals for the same prop",
    `const props = defineProps<{ label?: string }>()\nconst title = props.label ?? 'Untitled'\nconst ariaLabel = props['label'] ?? 'Open details'`,
  ],
  [
    "a literal that would override a computed fallback on another read",
    `const { label } = defineProps<{ label?: string }>()\nconst title = label ?? 'Untitled'\nconst ariaLabel = label ?? fallback()`,
  ],
  [
    "a prop whose type admits null",
    `const props = defineProps<{ label?: string | null }>()\nconst l = props.label ?? "none"`,
  ],
  [
    "a null admitted through a local alias",
    `type Label = string | null\nconst props = defineProps<{ label?: Label }>()\nconst l = props.label ?? "none"`,
  ],
  [
    "a Boolean prop, which Vue casts to false and never leaves undefined",
    `const props = defineProps<{ open?: boolean }>()\nconst o = props.open ?? true`,
  ],
  [
    "an imported props type",
    `import type { Props } from "./types"\nconst props = defineProps<Props>()\nconst l = props.label ?? "none"`,
  ],
  [
    "an imported member type",
    `import type { Label } from "./types"\nconst props = defineProps<{ label?: Label }>()\nconst l = props.label ?? "none"`,
  ],
  [
    "a prop that already has a default",
    `const props = withDefaults(defineProps<{ label?: string }>(), { label: "x" })\nconst l = props.label ?? "none"`,
  ],
  [
    "a destructured prop that already has a default",
    `const { label = "x" } = defineProps<{ label?: string }>()\nconst l = label ?? "none"`,
  ],
  [
    "a required prop",
    `const props = defineProps<{ label: string }>()\nconst l = props.label ?? "none"`,
  ],
  [
    "a fallback that is not a literal",
    `const props = defineProps<{ label?: string }>()\nconst l = props.label ?? fallback()`,
  ],
  [
    "an object fallback, which a default needs a factory for",
    `const props = defineProps<{ items?: string[] }>()\nconst l = props.items ?? []`,
  ],
  [
    "a defaults object Doctor cannot read",
    `const props = withDefaults(defineProps<{ label?: string }>(), computeDefaults())\nconst l = props.label ?? "none"`,
  ],
  [
    "a shadowed props name",
    `const props = defineProps<{ label?: string }>()\nfunction f(props: { label?: string }) { return props.label ?? "none" }`,
  ],
  [
    "a reader other than the declared prop",
    `const props = defineProps<{ label?: string }>()\nconst other = props.title ?? "none"`,
  ],
  [
    "a prop declared with runtime options",
    `const props = defineProps({ label: String })\nconst l = props.label ?? "none"`,
  ],
])("VUE0054 leaves %s alone", async (_, script) => {
  expect(await codes(preferDeclaredPropDefault, script)).toEqual([]);
});

test("vitehub console-state.vue:29 reports withDefaults entries set to undefined", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUndefinedPropDefault,
    files: {
      "components/ConsoleState.vue": sfc(
        `withDefaults(defineProps<{ title?: string; hint?: string; items?: string[] }>(), {
  title: undefined,
  hint: "ready",
  items: () => [],
})`,
      ),
    },
  });
  expect(diagnostics.map(({ code, why }) => [code, why])).toEqual([
    ["VUE0055", expect.stringContaining('"title"')],
  ]);
});

test.each([
  [
    "a Boolean prop, whose Boolean casting the entry turns off",
    `withDefaults(defineProps<{ open?: boolean }>(), { open: undefined })`,
  ],
  [
    "a boolean-or-string prop",
    `withDefaults(defineProps<{ open?: boolean | string }>(), { open: undefined })`,
  ],
  [
    "a Boolean behind a local alias",
    `type Flag = boolean\nwithDefaults(defineProps<{ open?: Flag }>(), { open: undefined })`,
  ],
  [
    "an imported props type",
    `import type { Props } from "./types"\nwithDefaults(defineProps<Props>(), { open: undefined })`,
  ],
  [
    "an imported member type",
    `import type { Flag } from "./types"\nwithDefaults(defineProps<{ open?: Flag }>(), { open: undefined })`,
  ],
  [
    "a shadowed undefined",
    `const undefined = 1\nwithDefaults(defineProps<{ title?: string }>(), { title: undefined })`,
  ],
  [
    "a void expression whose operand can have side effects",
    `withDefaults(defineProps<{ title?: string }>(), { title: void console.log('register') })`,
  ],
  ["a default that is a value", `withDefaults(defineProps<{ title?: string }>(), { title: "x" })`],
])("VUE0055 leaves %s alone", async (_, script) => {
  expect(await codes(noUndefinedPropDefault, script)).toEqual([]);
});
