import { mkdir, symlink } from "node:fs/promises";
import { join } from "pathe";
import { expect, test } from "vite-plus/test";
import { noArbitraryValues } from "../../../src/rule-packs/design-system/index.ts";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { runViteDoctor } from "../../../src/doctor.ts";
import { withFixture } from "../nuxt/nuxt-modern-rules-fixture.ts";

const v4Theme = '@import "tailwindcss";\n@theme { --color-primary: #3b82f6; }\n';

async function findings(
  files: Record<string, string>,
  dependencies: Record<string, string> = { tailwindcss: "^4.0.0" },
) {
  const { diagnostics } = await runProjectFixture({
    framework: "vue",
    dependencies,
    rules: [noArbitraryValues],
    files,
  });
  return diagnostics.map(({ why, suggestion, fix }) => ({
    className: /^"([^"]+)"/.exec(why)?.[1],
    why,
    fix: suggestion,
    edit: fix?.edits[0]?.text ?? null,
  }));
}

// Sun Panel's own config extends animation and keyframes only.
const sunPanelConfig = `module.exports = {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{vue,js,ts,jsx,tsx}'],
  theme: { extend: { animation: { blink: 'blink 1.2s infinite steps(1, start)' } } },
  plugins: [],
}
`;

const generic = "Use a theme token or scale value instead.";

test.each(["catalog:", ">=3.2.7", "^3.2.7 || ^4.0.0"])(
  "does not assume v4 utilities for %s",
  async (tailwindcss) => {
    const result = await findings(
      { "src/Card.vue": '<template><div class="h-[70px] scale-[0.98]" /></template>' },
      { tailwindcss },
    );
    expect(result.map(({ fix, edit }) => [fix, edit])).toEqual([
      [generic, null],
      [generic, null],
    ]);
  },
);

test.each([
  ["^3.2.7", []],
  ["^3.3.0", ["ms-px", "ps-px"]],
  ["^3.4.0", ["ms-px", "ps-px", "size-px", "min-w-px", "min-h-px", "max-w-px"]],
] as const)("gates spacing utilities on Tailwind %s", async (tailwindcss, names) => {
  const result = await findings(
    {
      "src/Card.vue":
        '<template><div class="ms-[1px] ps-[1px] size-[1px] min-w-[1px] min-h-[1px] max-w-[1px]" /></template>',
    },
    { tailwindcss },
  );
  expect(result).toHaveLength(6);
  expect(
    result
      .filter(({ fix }) => fix !== generic)
      .map(({ fix }) => /^Consider "([^"]+)"/.exec(fix ?? "")?.[1]),
  ).toEqual(names);
});

test("does not name v3 scale and fraction defaults when the config overrides them", async () => {
  const result = await findings(
    {
      "tailwind.config.js":
        "module.exports = { theme: { extend: { scale: { 105: '1.2' }, translate: { '1/2': '60%' } } } }",
      "src/Card.vue":
        '<template><div class="scale-[1.05] translate-x-[-50%] top-[50%]" /></template>',
    },
    { tailwindcss: "^3.4.0" },
  );
  expect(result[0]?.fix).toBe(generic);
  expect(result[1]?.fix).toContain('"top-1/2"');
  expect(result).toHaveLength(2);
});

test("does not treat a rounded third or a v4 whole-element scale as equivalent", async () => {
  const result = await findings({
    "src/Card.vue":
      '<template><div class="scale-[1.05] hover:scale-y-75 w-[33.333%]" /></template>',
  });
  expect(result.map(({ fix }) => fix)).toEqual([]);
});

test.each([
  ["^3.4.0", ["transition-[none]", "transition-[transform]"]],
  ["^4.0.0", []],
] as const)("only reports named transition lists on %s", async (tailwindcss, expected) => {
  const result = await findings(
    {
      "src/Card.vue":
        '<template><div class="transition-[none] transition-[transform] transition-[margin]" /></template>',
    },
    { tailwindcss },
  );
  expect(result.map(({ className }) => className)).toEqual(expected);
});

test("hslr-s/sun-panel src/views/home/components/AppIcon/index.vue:73", async () => {
  const result = await findings(
    {
      "tailwind.config.js": sunPanelConfig,
      "src/AppIcon.vue":
        '<template>\n  <div class="w-[70px] h-[70px] mx-auto mt-[2px] p-[5px]" />\n</template>\n',
    },
    { tailwindcss: "^3.2.7" },
  );
  expect(result.map(({ className, fix, edit }) => ({ className, fix, edit }))).toEqual([
    {
      className: "w-[70px]",
      fix: 'Replace "w-[70px]" with one of the nearest scale values: "w-16" (64px), "w-20" (80px) (assuming a 16px root font size).',
      edit: null,
    },
    {
      className: "h-[70px]",
      fix: 'Replace "h-[70px]" with one of the nearest scale values: "h-16" (64px), "h-20" (80px) (assuming a 16px root font size).',
      edit: null,
    },
    {
      className: "mt-[2px]",
      fix: 'Consider "mt-0.5" (assuming a 16px root font size); check the generated styles before replacing "mt-[2px]".',
      edit: null,
    },
    {
      className: "p-[5px]",
      fix: 'Replace "p-[5px]" with one of the nearest scale values: "p-1" (4px), "p-1.5" (6px) (assuming a 16px root font size).',
      edit: null,
    },
  ]);
});

test("names no v3 step when the Tailwind config changes the spacing scale", async () => {
  const result = await findings(
    {
      "tailwind.config.js":
        "module.exports = { theme: { extend: { spacing: { 17.5: '70px' } } } }\n",
      "src/AppIcon.vue": '<template>\n  <div class="h-[70px] w-[1px]" />\n</template>\n',
    },
    { tailwindcss: "^3.4.0" },
  );
  expect(result.map(({ className, fix, edit }) => ({ className, fix, edit }))).toEqual([
    { className: "h-[70px]", fix: "Use a theme token or scale value instead.", edit: null },
    { className: "w-[1px]", fix: "Use a theme token or scale value instead.", edit: null },
  ]);
});

test("keeps Tailwind v4 quarter steps, which exist on its scale", async () => {
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/AppIcon.vue": '<template>\n  <div class="h-[70px]" />\n</template>\n',
  });
  expect(result).toEqual([
    {
      className: "h-[70px]",
      why: '"h-[70px]" hardcodes an off-token value. A named utility is a candidate for this value, but it can use different units or set additional properties.',
      fix: 'Consider "h-17.5"; check the generated styles before replacing "h-[70px]".',
      edit: null,
    },
  ]);
});

test("linkcraftstudio/feedlog app/components/ui/alert-dialog/AlertDialogContent.vue:36", async () => {
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/AlertDialogContent.vue": [
      "<template>",
      '  <div class="fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4" />',
      "</template>",
      "",
    ].join("\n"),
  });
  expect(result.map(({ className, fix }) => [className, fix])).toEqual([
    ["top-[50%]", 'Consider "top-1/2"; check the generated styles before replacing "top-[50%]".'],
    [
      "left-[50%]",
      'Consider "left-1/2"; check the generated styles before replacing "left-[50%]".',
    ],
    [
      "translate-x-[-50%]",
      'Consider "-translate-x-1/2"; check the generated styles before replacing "translate-x-[-50%]".',
    ],
    [
      "translate-y-[-50%]",
      'Consider "-translate-y-1/2"; check the generated styles before replacing "translate-y-[-50%]".',
    ],
  ]);
  expect(result.map(({ why }) => why).join("\n")).not.toContain("renders the same");
});

test("nurRiyad/nuxt-blog app/components/category/card.vue:26", async () => {
  const card = [
    "<template>",
    '  <div class="px-5 py-3 hover:scale-[1.05] active:scale-[0.98] w-[33.33%] w-[40%] h-[-50%]" />',
    "</template>",
    "",
  ].join("\n");
  const v4 = await findings({ "src/styles.css": v4Theme, "src/card.vue": card });
  expect(v4).toEqual([]);
  // Tailwind v3 has no scale-98.
  const v3 = await findings({ "src/card.vue": card }, { tailwindcss: "^3.4.0" });
  expect(v3.slice(0, 2).map(({ fix }) => fix)).toEqual([
    'Consider "hover:scale-105"; check the generated styles before replacing "hover:scale-[1.05]".',
    "Use a theme token or scale value instead.",
  ]);
});

test("wolfstar-project/wolfstar.rocks app/components/guild/automod/WordPreview.vue:63", async () => {
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/WordPreview.vue":
      '<template>\n  <span class="shrink-0 text-[0.75rem] font-medium" />\n  <span class="text-[0.8125rem]" />\n</template>\n',
  });
  expect(result.map(({ why }) => why)).toEqual([
    '"text-[0.75rem]" hardcodes an off-token value. A named utility is a candidate for this value, but it can use different units or set additional properties.',
    '"text-[0.8125rem]" hardcodes an off-token value. The value differs from the compared scale steps, so adopting one of them can change the appearance.',
  ]);
  expect(result[0]?.fix).toContain('Consider "text-xs"');
  expect(result[0]?.edit).toBeNull();
});

test("vercel-labs/knowledge-agent-template apps/app/app/layouts/default.vue:364", async () => {
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/default.vue": [
      "<template>",
      '  <div class="flex-1 m-2 transition-[margin] duration-300 ease-out" />',
      '  <div class="transition-[opacity] transition-[box-shadow] transition-[all]" />',
      "</template>",
      "",
    ].join("\n"),
  });
  expect(result.map(({ className }) => className)).toEqual([
    "transition-[opacity]",
    "transition-[box-shadow]",
    "transition-[all]",
  ]);
});

test("skips values no token scale can express and keeps colors and plain lengths", async () => {
  const classes = [
    "w-[calc(100vw-2rem)] mb-[max(env(safe-area-inset-bottom),1rem)] mt-[30%] max-h-[90vh] max-w-[26ch]",
    "aspect-[9/16] grid-cols-[auto,1fr] ease-[cubic-bezier(0.5,0,0.15,1.4)] will-change-[width]",
    "z-[999998] duration-[350ms] delay-[50ms] shadow-[0_0_0_100vh_currentColor]",
    "w-[calc(var(--layout_white)_*_1px)] shadow-[0_0_1vh_var(--shadow_white,var(--theme_black))]",
    "shadow-[0_0_1vh_var(--shadow_white,var(--theme_black,white))]",
    "shadow-[0_0_1vh_#ff0000] shadow-[0_0_1vh_white] shadow-[0_4px_12px_var(--shadow-color,rgba(0,0,0,0.2))] shadow-[0_0_1vh_var(--shadow-color,rebeccapurple)]",
    "bg-[#DADADA] h-[74px] shadow-[0_4px_12px_rgba(31,35,72,0.2)] text-[0.625rem]",
  ].join(" ");
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/Card.vue": `<template><div class="${classes}" /></template>`,
  });
  expect(result.map(({ className }) => className)).toEqual([
    "shadow-[0_0_1vh_var(--shadow_white,var(--theme_black,white))]",
    "shadow-[0_0_1vh_#ff0000]",
    "shadow-[0_0_1vh_white]",
    "shadow-[0_4px_12px_var(--shadow-color,rgba(0,0,0,0.2))]",
    "shadow-[0_0_1vh_var(--shadow-color,rebeccapurple)]",
    "bg-[#DADADA]",
    "h-[74px]",
    "shadow-[0_4px_12px_rgba(31,35,72,0.2)]",
    "text-[0.625rem]",
  ]);
});

test("allows shadow and border tints of a design doc color, at any opacity", async () => {
  const result = await findings({
    "DESIGN.md": '---\ncolors:\n  ink: "#1F2348"\n  paper: "#FFFFFF"\n---\n',
    "src/styles.css": v4Theme,
    "src/Card.vue": `<template>
  <div class="shadow-[0_4px_12px_rgba(31,35,72,0.2)] hover:shadow-[0_0_0_100vh_white] border-[rgb(31_35_72/10%)] border-bs-[#1f2348] outline-[2px_solid_#1f2348]" />
  <div class="shadow-[0_4px_12px_rgba(31,35,72,0.2),0_1px_2px_rgba(0,0,0,0.1)] shadow-[0_0_8px_color-mix(in_srgb,#1F2348_40%,white)] bg-[rgba(31,35,72,0.2)] shadow-[0_2px_4px_var(--ink,#1f2348)] border-[3.5px]" />
</template>`,
  });
  expect(result.map(({ className }) => className)).toEqual([
    "shadow-[0_4px_12px_rgba(31,35,72,0.2),0_1px_2px_rgba(0,0,0,0.1)]",
    "shadow-[0_0_8px_color-mix(in_srgb,#1F2348_40%,white)]",
    "bg-[rgba(31,35,72,0.2)]",
    "shadow-[0_2px_4px_var(--ink,#1f2348)]",
    "border-[3.5px]",
  ]);
});

test("allows an arbitrary value the design doc prescribes, and only that one", async () => {
  const designDoc = `---
colors:
  void: "#0D102C"
---

# Design System

| Name | Hex | Tailwind token | Class |
|---|---|---|---|
| Void | \`#0D102C\` | *(no token, use an arbitrary value)* | \`bg-[#0D102C]\` |

- **Glow**: write the arbitrary value \`shadow-[0_0_8px_#fff]\` on lamps. Never put \`h-[3px]\` here.
- Never use the arbitrary value \`w-[13px]\`.

\`\`\`html
<p class="text-[#123456]">An arbitrary value in an example</p>
\`\`\`

## Don'ts

- An arbitrary value such as \`p-[7px]\` drifts.
`;
  const result = await findings({
    "DESIGN.md": designDoc,
    "src/styles.css": v4Theme,
    "src/Card.vue": `<template>
  <div class="bg-[#0D102C]/40 hover:bg-[#0d102c] shadow-[0_0_8px_#fff] text-[#0D102C]" />
  <div class="h-[3px] w-[13px] text-[#123456] p-[7px]" />
</template>`,
  });
  expect(result.map(({ className }) => className)).toEqual([
    "text-[#0D102C]",
    "h-[3px]",
    "w-[13px]",
    "text-[#123456]",
    "p-[7px]",
  ]);
});

test("reads a prescription by Markdown block and section, and matches its exact value", async () => {
  const designDoc = `# Design System

Surfaces use the arbitrary value
\`bg-[var(--Brand,#0D102C)]\` until the token lands.

Name | Class
--- | ---
Gap | e.g. \`gap-[5px]\`, an arbitrary value

~~~md
\`\`\`
Use the arbitrary value \`m-[9px]\`.
~~~

Don’t use the arbitrary value \`m-[6px]\`.

> ~~~md
> Use the arbitrary value \`m-[8px]\`.
> ~~~

Use the arbitrary value <!-- \`m-[11px]\` --> \`m-[10px]\`.

Avoid
-----

### Sizing

The arbitrary value \`h-[11px]\` is a bad example.

## Don'ts

### Spacing

- An arbitrary value such as \`p-[7px]\` drifts.

## Layout

Use the arbitrary value \`top-[3px]\` for badges.
`;
  const result = await findings({
    "DESIGN.md": designDoc,
    "src/styles.css": v4Theme,
    "src/Card.vue": `<template>
  <div class="bg-[var(--Brand,#0d102c)]/[var(--alpha)] bg-[var(--Brand,#0D102C)]/(--alpha) gap-[5px] m-[10px] top-[3px]" />
  <div class="bg-[var(--brand,#0D102C)] m-[9px] m-[6px] m-[8px] m-[11px] h-[11px] p-[7px]" />
</template>`,
  });
  expect(result.map(({ className }) => className)).toEqual([
    "bg-[var(--brand,#0D102C)]",
    "m-[9px]",
    "m-[6px]",
    "m-[8px]",
    "m-[11px]",
    "h-[11px]",
    "p-[7px]",
  ]);
});

test.each(["bg", "text"])(
  "matches hex case in prescribed %s colors with a type hint",
  async (utility) => {
    const result = await findings({
      "DESIGN.md": `Use the arbitrary value \`${utility}-[color:#0D102C]\`.`,
      "src/Card.vue": `<template><div class="${utility}-[color:#0d102c] ${utility}-[color:#0d102d] ${utility}-[#0d102c]" /></template>`,
    });
    expect(result.map(({ className }) => className)).toEqual([
      `${utility}-[color:#0d102d]`,
      `${utility}-[#0d102c]`,
    ]);
  },
);

test("keeps URL fragments case-sensitive in arbitrary values", async () => {
  const result = await findings({
    "DESIGN.md": "Use the arbitrary value `fill-[url(#ABC)]` for the icon.",
    "src/Card.vue": '<template><svg class="fill-[url(#ABC)] fill-[url(#abc)]" /></template>',
  });
  expect(result.map(({ className }) => className)).toEqual(["fill-[url(#abc)]"]);
});

const hairlines =
  '<template><div class="border-[1.5px] hover:border-b-[0.5px] h-[1.5px] w-[1.5px] ring-[1.5px] outline-[1.5px]"><svg class="stroke-[1.5]" /></div></template>';

test.each([
  ["v3", "^3.4.0", {}],
  ["v4", "^4.0.0", { "src/styles.css": v4Theme }],
] as const)(
  "allows a hairline between 0, 1px, and 2px on the %s scale",
  async (_, tailwindcss, files) => {
    const result = await findings(
      {
        ...files,
        "tailwind.config.js":
          "export default { plugins: [({ addComponents }) => addComponents({ '.bar': { height: '0' } })] };\n",
        "src/Card.vue": hairlines,
        "src/Other.vue":
          '<template><div class="border-[3px] h-[2.5px] p-[1.5px] -mt-[1.5px] border-[1px] stroke-[1]" /></template>',
      },
      { tailwindcss },
    );
    expect(result.map(({ className }) => className)).toEqual([
      ...(tailwindcss === "^3.4.0" ? ["border-[3px]"] : []),
      "h-[2.5px]",
      "p-[1.5px]",
      "-mt-[1.5px]",
      ...(tailwindcss === "^3.4.0" ? ["border-[1px]", "stroke-[1]"] : []),
    ]);
  },
);

test.each([
  [
    "a v3 config",
    "^3.4.0",
    {
      "tailwind.config.js":
        "export default { theme: { extend: { borderWidth: { hair: '1.5px' } } } };\n",
    },
  ],
  [
    "a v3 config with a trailing line comment",
    "^3.4.0",
    {
      "tailwind.config.js":
        "export default { theme: { extend: { borderWidth: { hair: '1.5px' // Fine border for cards.\n } } } };\n",
    },
  ],
  [
    "a v3 config with a trailing block comment",
    "^3.4.0",
    {
      "tailwind.config.ts":
        "export default { theme: { extend: { borderWidth: { hair: '1.5px' /* { Fine border } */, } } } };\n",
    },
  ],
  [
    "a v4 theme",
    "^4.0.0",
    { "src/styles.css": `${v4Theme}@theme { --border-width-hair: 1.50px; }\n` },
  ],
] as const)("reports a hairline that %s declares as a step", async (_, tailwindcss, files) => {
  const result = await findings(
    { ...files, "src/Card.vue": '<template><div class="border-[1.5px]" /></template>' },
    { tailwindcss },
  );
  expect(result.map(({ className }) => className)).toEqual(["border-[1.5px]"]);
});

test("reads v3 scale objects and entries through TypeScript assertions", async () => {
  const result = await findings(
    {
      "tailwind.config.ts": `export default { theme: { extend: {
        borderWidth: ({ hair: '1.5px' } as const),
        height: { hair: ('1.5px' as const) satisfies string },
        strokeWidth: { hair: <number>1.5 },
      } } };`,
      "src/Card.vue": '<template><div class="border-[1.5px] h-[1.5px] stroke-[1.5]" /></template>',
    },
    { tailwindcss: "^3.4.0" },
  );
  expect(result.map(({ className }) => className)).toEqual([
    "border-[1.5px]",
    "h-[1.5px]",
    "stroke-[1.5]",
  ]);
});

test("does not treat comments or partial config values as v3 steps", async () => {
  const result = await findings(
    {
      "tailwind.config.ts": `export default { theme: { extend: { borderWidth: {
        // disabled: '1.5px',
        different: ('1.5px' /* not the full value */ + '0') as string,
      } } } };`,
      "src/Card.vue": '<template><div class="border-[1.5px]" /></template>',
    },
    { tailwindcss: "^3.4.0" },
  );
  expect(result).toEqual([]);
});

test.each([
  [
    "a v3 config",
    "^3.4.0",
    {
      "tailwind.config.js":
        "export default { theme: { extend: { spacing: { hair: '0.09375rem' }, borderWidth: { hair: '1.5%' } } } };\n",
    },
  ],
  [
    "a v4 theme",
    "^4.0.0",
    {
      "src/styles.css": `${v4Theme}:root { --border-width-hair: 1.5px; }
        /* @theme { --stroke-width-hair: 1.5px; } */
        @theme { --spacing-hair: 1.5px; --border-width-invalid: 1.5; }`,
    },
  ],
] as const)(
  "reports a hairline only on the scale where %s declares it",
  async (_, tailwindcss, files) => {
    const result = await findings(
      {
        ...files,
        "src/Card.vue":
          '<template><div class="h-[1.5px] border-[1.5px] stroke-[1.5]" /></template>',
      },
      { tailwindcss },
    );
    expect(result.map(({ className }) => className)).toEqual(["h-[1.5px]"]);
  },
);

test.each([
  ["a plain custom property", ":root", []],
  ["a theme variable", "@theme", ["h-[1.5px]"]],
] as const)("uses a spacing base declared as %s only in @theme", async (_, selector, expected) => {
  const result = await findings({
    "src/styles.css": `${v4Theme}${selector} { --spacing: 2px; }`,
    "src/Card.vue": '<template><div class="h-[1.5px] border-[1.5px]" /></template>',
  });
  expect(result.map(({ className }) => className)).toEqual(expected);
});

test("skips CSS-wide keywords, system colors, and viewport-like units, and keeps plain lengths", async () => {
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/Card.vue": [
      "<template>",
      '  <div class="rounded-[inherit] leading-[inherit] h-[unset]! bg-[Canvas] text-[CanvasText]" />',
      '  <div class="text-[color:CanvasText] hover:!rounded-[inherit] bg-[Canvas]/50! text-[length:inherit]" />',
      '  <div class="shadow-[inherit]" />',
      '  <div class="text-[5vmin] w-[16vmax] max-h-[3lh] min-h-[2rlh] w-[10cqw] h-[20vi]" />',
      '  <div class="rounded-[7px] h-[13px] bg-[Highlighted] font-[body2lh] bg-[url(foo1lh.png)]" />',
      "</template>",
      "",
    ].join("\n"),
  });
  expect(result.map(({ className }) => className)).toEqual([
    "rounded-[7px]",
    "h-[13px]",
    "bg-[Highlighted]",
    "font-[body2lh]",
    "bg-[url(foo1lh.png)]",
  ]);
});

test("keeps variants, important markers, and opacity on named color equivalents", async () => {
  const result = await findings({
    "src/Card.vue":
      '<template><div class="hover:!text-[color:currentColor]/50 bg-[inherit]!" /></template>',
  });
  expect(result.map(({ fix }) => fix)).toEqual([
    expect.stringContaining("hover:!text-current/50"),
    expect.stringContaining("bg-inherit!"),
  ]);
});

test.each([
  ["^4.0.0", ["bg-inherit", "text-current"]],
  ["^4.1.5", ["bg-inherit", "text-current", "h-lh", "min-h-lh", "max-h-lh"]],
] as const)(
  "keeps exact keyword and line-height equivalents on Tailwind %s",
  async (tailwindcss, names) => {
    const classes =
      "bg-[inherit] text-[currentColor] h-[1lh] min-h-[1.0lh] max-h-[1LH] max-h-[3lh]";
    const result = await findings(
      { "src/Card.vue": `<template><div class="${classes}" /></template>` },
      { tailwindcss },
    );
    expect(result).toHaveLength(names.length);
    for (const [index, name] of names.entries()) expect(result[index].fix).toContain(name);
  },
);

test.each([
  ["no config", undefined, "bg-[inherit] hover:!text-[color:currentColor]/50"],
  [
    "theme.extend.fontSize.current",
    "module.exports = { theme: { extend: { fontSize: { current: '2rem' } } } };",
    "text-[color:currentColor]",
  ],
  ["blocklist", "module.exports = { blocklist: ['bg-inherit'] };", "bg-[inherit]"],
  [
    "theme.extend.backgroundImage.inherit",
    "module.exports = { theme: { extend: { backgroundImage: { inherit: 'linear-gradient(red, blue)' } } } };",
    "bg-[inherit]",
  ],
])("skips arbitrary keywords on Tailwind v3 with %s", async (_, config, classes) => {
  const result = await findings(
    {
      ...(config === undefined ? {} : { "tailwind.config.js": config }),
      "src/Card.vue": `<template><div class="${classes}" /></template>`,
    },
    { tailwindcss: "3.4.17" },
  );
  expect(result).toEqual([]);
});

test("skips arbitrary properties no theme namespace holds and keeps themed ones", async () => {
  const result = await findings({
    "src/styles.css": `${v4Theme}
@theme {
  --spacing-panel: 13px;
  --animate-pulse: pulse 2s infinite;
  --ease-snappy: cubic-bezier(.2,0,0,1);
}
`,
    "src/Card.vue": [
      "<template>",
      '  <div class="[mask-type:luminance] [content-visibility:auto] sm:[--modal-panel-cap:90vh] [view-transition-name:chat-prompt]" />',
      '  <div class="[contain-intrinsic-size:auto_10rem] [overflow-wrap:anywhere] [clip-path:inset(0_50%_0_0)] [scrollbar-width:none]" />',
      '  <div class="[transform-box:fill-box]" />',
      '  <div class="[margin-top:13px] hover:[border-radius:7px] [color:#ff0000] [box-shadow:0_4px_12px_rgba(0,0,0,0.2)]" />',
      '  <div class="[flex-basis:13px] [text-indent:13px] [animation:pulse_2s_infinite] [transition-timing-function:cubic-bezier(.2,0,0,1)]" />',
      "</template>",
      "",
    ].join("\n"),
  });
  expect(result.map(({ className }) => className)).toEqual([
    "[margin-top:13px]",
    "hover:[border-radius:7px]",
    "[color:#ff0000]",
    "[box-shadow:0_4px_12px_rgba(0,0,0,0.2)]",
    "[flex-basis:13px]",
    "[text-indent:13px]",
    "[animation:pulse_2s_infinite]",
    "[transition-timing-function:cubic-bezier(.2,0,0,1)]",
  ]);
});

test("skips the colors of a theme picker thumbnail and keeps the rest of the form", async () => {
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/Appearance.vue": `<template>
  <RadioGroup>
    <Label>
      <RadioGroupItem value="light" class="sr-only" />
      <div class="rounded-sm bg-[#ecedef] p-2"><div class="h-2 w-[100px] bg-[#ecedef]" /></div>
    </Label>
    <Label>
      <input type="radio" value="dark" />
      <div class="bg-[#0f172a]" />
    </Label>
    <Label>
      <RadioGroupItem value="compact" />
      <div class="bg-[#abcdef]" />
    </Label>
  </RadioGroup>
  <div class="bg-[#ecedef]" />
</template>`,
  });
  expect(result.map(({ className }) => className)).toEqual([
    "w-[100px]",
    "bg-[#abcdef]",
    "bg-[#ecedef]",
  ]);
});

test("keeps colors that do not belong to a theme option", async () => {
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/Appearance.vue": `<template>
  <form>
    <label>
      <input name="username" value="light" />
      <span class="bg-[#123456]">Username</span>
    </label>
    <div>
      <input type="radio" value="dark" />
      <button class="bg-[#0f172a]">Save</button>
      <div class="bg-[#abcdef]" />
    </div>
    <Label>
      <RadioGroupItem value="system" />
      <Button class="bg-[#345678]">Reset</Button>
    </Label>
    <label for="other">
      <input type="radio" value="dark" id="not-other" />
      <span class="bg-[#56789a]">Other option</span>
    </label>
  </form>
</template>`,
  });
  expect(result.map(({ className }) => className)).toEqual([
    "bg-[#123456]",
    "bg-[#0f172a]",
    "bg-[#abcdef]",
    "bg-[#345678]",
    "bg-[#56789a]",
  ]);
});

test("keeps theme preview colors explicitly denied by project policy", async () => {
  const { diagnostics } = await runProjectFixture({
    framework: "vue",
    dependencies: { tailwindcss: "^4.0.0" },
    rules: [noArbitraryValues],
    config: { rules: { "design-system/no-arbitrary-values": ["warn", { deny: ["bg-*"] }] } },
    files: {
      "src/styles.css": v4Theme,
      "src/Appearance.vue": `<template>
  <Label><RadioGroupItem value="dark" /><div class="bg-[#0f172a]" /></Label>
</template>`,
    },
  });
  expect(diagnostics.map(({ code }) => code)).toEqual(["DS0003"]);
  expect(diagnostics[0]?.why).toContain('"bg-[#0f172a]"');
});

test("skips literal preview colors without a theme color token to suggest", async () => {
  const result = await findings({
    "src/styles.css": '@import "tailwindcss";\n@theme { --color-*: initial; }\n',
    "src/Appearance.vue": `<template>
  <label>
    <input type="radio" value="system" />
    <div class="hover:bg-[#0f172a]/75 text-[color:rgb(10_20_30)] w-[100px] text-[19px]" />
  </label>
</template>`,
  });
  expect(result.map(({ className }) => className)).toEqual(["w-[100px]", "text-[19px]"]);
});

test("skips whole border widths and stroke numbers on Tailwind v4, where any whole number is a utility", async () => {
  const classes =
    "border-[3px] border-l-[4px] hover:border-bs-[2px] border-[length:3px] border-[3.0px] stroke-[2] stroke-[number:2] stroke-[2.0] border-[3.5px] border-[3rem] stroke-[2px] stroke-[2.5]";
  const files = { "src/Card.vue": `<template><div class="${classes}" /></template>` };
  const v4 = await findings({ ...files, "src/styles.css": v4Theme });
  expect(v4.map(({ className }) => className)).toEqual([
    "border-[3.5px]",
    "border-[3rem]",
    "stroke-[2px]",
    "stroke-[2.5]",
  ]);
  const v3 = await findings(files, { tailwindcss: "^3.4.0" });
  expect(v3.map(({ className }) => className)).toEqual(
    expect.arrayContaining(["border-[3px]", "border-l-[4px]"]),
  );
});

test("skips composites built only from theme variables, and keeps any literal color", async () => {
  const quiet =
    "shadow-[0_0_0_1px_var(--sidebar-border)] bg-[oklch(from_var(--primary)_0.88_calc(c*0.5)_h)] [background-image:linear-gradient(90deg,var(--a),var(--b))] [background:color-mix(in_srgb,var(--accent)_12%,transparent)] drop-shadow-[0_1px_4px_var(--k-bg-50)] bg-[radial-gradient(circle,color-mix(in_srgb,var(--accent)_18%,transparent),transparent_70%)] [filter:blur(var(--blur-radius))_drop-shadow(0_0_12px_var(--theme-shadow))] [border:3.5px_solid_var(--theme-border)] [box-shadow:0_0_8px_color-mix(in_srgb,var(--accent)_12%,transparent)]";
  const loud =
    "shadow-[0_0_0_1px_#ff0000] shadow-[0_0_0_1px_var(--sidebar-border),0_2px_4px_rgba(0,0,0,0.2)] [background:color-mix(in_srgb,var(--accent)_12%,#fff)] bg-[oklch(from_var(--primary)_0.88_calc(c*0.5)_h)_linear-gradient(red,blue)] shadow-[0_0_0_1px_hsl(var(--sidebar-border))]";
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/Card.vue": `<template><div class="${quiet}" /><div class="${loud}" /></template>`,
  });
  expect(result.map(({ className }) => className)).toEqual(loud.split(" "));
});

test("recognizes declared colors in ambiguous shadow and gradient operands", async () => {
  const quiet = [
    "shadow-[0_1px_4px_var(--color-primary)]",
    "inset-shadow-[0_1px_4px_var(--color-primary)]",
    "[box-shadow:0_1px_4px_var(--color-primary)]",
    "drop-shadow-[0_1px_var(--color-primary)]",
    "text-shadow-[0_1px_var(--color-primary)]",
    "[filter:drop-shadow(0_1px_var(--color-primary))]",
    "bg-[linear-gradient(var(--color-primary),transparent,transparent)]",
    "[background-image:linear-gradient(var(--color-primary),transparent,transparent)]",
  ];
  const loud = [
    "shadow-[0_1px_var(--blur-radius)]",
    "shadow-[0_1px_var(--color-radius)]",
    "bg-[linear-gradient(var(--angle),transparent,transparent)]",
    "bg-[linear-gradient(var(--color-primary),red,transparent)]",
  ];
  const result = await findings({
    "src/styles.css": `${v4Theme}:root { --blur-radius: 4px; --color-radius: 4px; --angle: 45deg; }`,
    "src/Card.vue": `<template><div class="${[...quiet, ...loud].join(" ")}" /></template>`,
  });
  expect(result.map(({ className }) => className)).toEqual(loud);
});

test("keeps DS0003 when variables supply only non-paint components", async () => {
  const classes = [
    "[border:3.5px_var(--border-style)]",
    "bg-[oklch(var(--lightness)_0.2_30)]",
    "shadow-[0_0_4px_oklch(var(--lightness)_0.2_30)]",
    "[filter:blur(var(--blur-radius))_drop-shadow(0_0_12px)]",
    "shadow-[0_0_var(--blur-radius)]",
    "bg-[linear-gradient(var(--angle),transparent,transparent)]",
    "bg-[color-mix(in_srgb,transparent_var(--weight),transparent)]",
    "bg-[color-mix(in_srgb,var(--color-primary,#fff)_80%,transparent)]",
  ];
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/Card.vue": `<template><div class="${classes.join(" ")}" /></template>`,
  });
  expect(result.map(({ className }) => className)).toEqual(classes);
});

test("skips text and decoration colors derived from theme paint", async () => {
  const classes = [
    "text-[color:color-mix(in_srgb,var(--color-primary)_80%,transparent)]",
    "text-[oklch(from_var(--color-primary)_0.88_c_h)]",
    "[text-decoration-color:color-mix(in_srgb,var(--color-primary)_80%,transparent)]",
  ];
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/Card.vue": `<template><div class="${classes.join(" ")}" /></template>`,
  });
  expect(result).toEqual([]);
});

test("says a dark: color applies only in dark mode, and names the default palette color an arbitrary one repeats", async () => {
  const card =
    '<template><div class="dark:bg-[#121b3a] bg-[#121b3a] text-[#973C00] hover:text-[#973c00]/50" /></template>';
  const result = await findings({ "src/styles.css": v4Theme, "src/Card.vue": card });
  const [dark, light, palette, variant] = result;
  expect(dark.why).toContain("applies only in dark mode and stays the same when the theme changes");
  expect(light.why).toContain("stays the same when the theme or dark mode changes");
  expect(palette.why).toContain("Tailwind's default amber-800");
  expect(palette.fix).not.toContain('"text-amber-800"');
  expect(variant.why).toContain("default amber-800");
  expect(variant.fix).not.toContain('"hover:text-amber-800/50"');
  const reset = await findings({
    "src/styles.css": `${v4Theme}@theme { --color-*: initial; --color-primary: #3b82f6; }`,
    "src/Card.vue": card,
  });
  expect(reset[2].why).toContain("no declared theme color is close to it");
  expect(reset[2].why).not.toContain("amber-800");
});

test("does not describe a translucent palette override as the same color", async () => {
  const [result] = await findings({
    "src/styles.css": `${v4Theme}:root { --color-amber-800: #973c0080; }`,
    "src/Card.vue": '<template><div class="text-[#973c00]" /></template>',
  });
  expect(result.why).not.toContain("default amber-800");
  expect(result.fix).not.toContain("text-amber-800");
  expect(result.edit).toBeNull();
});

test("names the palette match without suggesting an ambiguous shadow utility", async () => {
  const [result] = await findings({
    "src/styles.css": `${v4Theme}@theme { --shadow-amber-800: 0 1px 5px red; }`,
    "src/Card.vue": '<template><div class="shadow-[#973c00]" /></template>',
  });
  expect(result.why).toContain("default amber-800");
  expect(result.fix).not.toContain("shadow-amber-800");
  expect(result.edit).toBeNull();
});

test("prefers a DESIGN.md color token over a matching default palette color", async () => {
  const [result] = await findings({
    "DESIGN.md": '---\ncolors:\n  warning: "#973c00"\n---\n',
    "src/styles.css": v4Theme,
    "src/Card.vue": '<template><div class="text-[#973c00]" /></template>',
  });
  expect(result.why).toContain("DESIGN.md declares as warning");
  expect(result.fix).toContain("--color-warning: #973c00");
});

test.each([
  ["text-[rgb(151_60_0)]", "amber-800"],
  ["text-[#000000]", "black"],
  ["bg-[#ffffff]", "white"],
])("names the default palette match for %s", async (className, name) => {
  const [result] = await findings({
    "src/styles.css": v4Theme,
    "src/Card.vue": `<template><div class="${className}" /></template>`,
  });
  expect(result.why).toContain(`Tailwind's default ${name}`);
});

test("skips Tailwind v4 utilities with no theme namespace, and keeps ones the project declares", async () => {
  const quiet =
    "opacity-[0.14] dark:opacity-[0.2] -rotate-[22deg] hover:scale-[1.02] flex-[1_1_12rem] [scrollbar-gutter:stable] [mask-image:radial-gradient(circle_at_center,black_40%,transparent_82%)]";
  const files = { "src/Card.vue": `<template><div class="${quiet} text-[#c62be8]" /></template>` };
  const v4 = await findings({ ...files, "src/styles.css": v4Theme });
  expect(v4.map(({ className }) => className)).toEqual(["text-[#c62be8]"]);
  const masked = await findings({
    "src/styles.css": v4Theme,
    "src/Card.vue":
      '<template><div class="[mask-image:linear-gradient(black,#ff0000)] mask-[linear-gradient(red,transparent)] [mask:linear-gradient(red,transparent)] [mask:linear-gradient(white,transparent)]" /></template>',
  });
  expect(masked.map(({ className }) => className)).toEqual([
    "[mask-image:linear-gradient(black,#ff0000)]",
    "mask-[linear-gradient(red,transparent)]",
    "[mask:linear-gradient(red,transparent)]",
  ]);
  const declared = await findings({
    ...files,
    "src/styles.css": `${v4Theme}@theme { --opacity-faint: 0.14; --scale-lift: 1.02; }`,
  });
  expect(declared.map(({ className }) => className)).toEqual([
    "opacity-[0.14]",
    "dark:opacity-[0.2]",
    "hover:scale-[1.02]",
    "text-[#c62be8]",
  ]);
  const v3 = await findings(files, { tailwindcss: "^3.4.0" });
  expect(v3.map(({ className }) => className)).toEqual(
    expect.arrayContaining(["opacity-[0.14]", "-rotate-[22deg]"]),
  );
});

test.each([
  [
    "a prefixed theme",
    { "src/styles.css": '@import "tailwindcss" prefix(tw); @theme { --opacity-faint: .125; }' },
    "tw:opacity-[0.125]",
  ],
  [
    "a literal config",
    {
      "src/styles.css": `${v4Theme}@config './theme.js';`,
      "src/theme.js": "export default { theme: { extend: { opacity: { faint: 0.125 } } } };",
    },
    "opacity-[0.125]",
  ],
  [
    "imported tokens alongside a plugin",
    {
      "src/styles.css": `${v4Theme}@import './tokens.css'; @plugin './theme.js' { foo: true; }`,
      "src/tokens.css": "@theme { --opacity-faint: .125; }",
      "src/theme.js": "throw new Error('Do not execute the plugin');",
    },
    "opacity-[0.125]",
  ],
  [
    "a custom functional utility",
    {
      "src/styles.css": `${v4Theme}@theme { --flex-card: 1 1 12rem; }
        @utility flex-* { flex: --value(--flex-*); }`,
    },
    "flex-[1_1_12rem]",
  ],
  [
    "a custom static utility",
    { "src/styles.css": `${v4Theme}@utility grow-card { flex-grow: 2; }` },
    "grow-[2]",
  ],
  [
    "a prefixed static utility",
    {
      "src/styles.css": '@import "tailwindcss" prefix(tw); @utility flex-card { flex: 1 1 12rem; }',
    },
    "tw:flex-[1_1_12rem]",
  ],
  [
    "a uniform scale utility",
    { "src/styles.css": `${v4Theme}@utility scale-card { scale: 1.02; }` },
    "scale-[1.02]",
  ],
  [
    "a self-nested opacity utility",
    { "src/styles.css": `${v4Theme}@utility opacity-card { & { opacity: .14; } }` },
    "opacity-[0.14]",
  ],
  [
    "a flex utility written as longhands",
    {
      "src/styles.css": `${v4Theme}@utility flex-card { flex-grow: 1; flex-shrink: 1; flex-basis: 12rem; }`,
    },
    "flex-[1_1_12rem]",
  ],
  [
    "a uniform scale utility written in mixed units",
    { "src/styles.css": `${v4Theme}@utility scale-card { scale: 1.02 102%; }` },
    "scale-[1.02]",
  ],
  [
    "a skew utility written as a direct transform",
    { "src/styles.css": `${v4Theme}@utility skew-x-card { transform: skewX(12deg); }` },
    "skew-x-[12deg]",
  ],
] as const)("keeps DS0003 for a named step from %s", async (_, stylesheets, token) => {
  const result = await findings({
    ...stylesheets,
    "src/Card.vue": `<template><div class="${token}" /></template>`,
  });
  expect(result.map(({ className }) => className)).toEqual([token]);
});

test("counts a static utility only as a step for the root it implements", async () => {
  const result = await findings({
    "src/styles.css": `${v4Theme}
      @utility flex-center { display: flex; align-items: center; justify-content: center; }
      @utility flex-partial { flex-grow: 1; flex-basis: 12rem; }
      @utility opacity-child { & { & > * { opacity: .14; } } }
      @utility scale-x-card { scale: 1.025 1; }
      @utility scale-y-card { scale: 1.025; }
      @utility skew-x-wrong-axis { transform: skewY(12deg); }
      @utility skew-x-compound { transform: skewX(12deg) translateX(1rem); }
      @utility grow-child { & > * { flex-grow: 2; } }
      @utility rotate-x-card { @apply rotate-x-[22deg]; }`,
    "src/Card.vue": `<template><div class="flex-[1_1_12rem] scale-[1.025] scale-x-[1.025]
      scale-y-[1.025] opacity-[0.14] skew-x-[12deg] grow-[2] rotate-[22deg] rotate-x-[22deg]" /></template>`,
  });
  expect(result.map(({ className }) => className)).toEqual(["scale-x-[1.025]", "rotate-x-[22deg]"]);
});

test.each(["@plugin './missing.js';", "@import './missing.css';", "@config './missing.js';"])(
  "records partial namespace evidence for %s without treating resets as steps",
  async (directive) => {
    const { diagnostics, project } = await runProjectFixture({
      framework: "vue",
      dependencies: { tailwindcss: "^4.0.0" },
      rules: [noArbitraryValues],
      files: {
        "src/styles.css": `${v4Theme}${directive}@theme { --opacity-faint: .125; }
        @theme { --opacity-*: initial; --flex-card: 1 1 12rem; }`,
        "src/Card.vue": '<template><div class="opacity-[0.125] flex-[1_1_12rem]" /></template>',
      },
    });
    expect(diagnostics).toEqual([]);
    expect(project.evidenceGaps).toContainEqual({
      source: "vite-doctor/design-system",
      message: expect.stringContaining("verify named steps"),
      files: ["src/Card.vue"],
    });
  },
);

test.each([
  ["the app stylesheet", { "src/styles.css": `${v4Theme}@theme { --opacity-faint: .125; }` }],
  [
    "a package stylesheet that imports Nuxt's build directory",
    {
      "src/styles.css": `${v4Theme}@import "@acme/ui";`,
      "node_modules/@acme/ui/package.json": JSON.stringify({
        name: "@acme/ui",
        exports: { ".": { types: "./dist/index.d.mts", style: "./dist/index.css" } },
      }),
      "node_modules/@acme/ui/dist/index.css": '@import "#build/ui.css";',
      ".nuxt/ui.css": "@theme { --opacity-faint: .125; }",
    },
  ],
])("reads named steps declared in %s", async (_, stylesheets) => {
  const { diagnostics, project } = await runProjectFixture({
    framework: "vue",
    dependencies: { tailwindcss: "^4.0.0" },
    rules: [noArbitraryValues],
    files: {
      ...stylesheets,
      "src/Card.vue": '<template><div class="opacity-[0.125]" /></template>',
    },
  });
  expect(project.evidenceGaps ?? []).toEqual([]);
  expect(diagnostics.map(({ suggestion }) => suggestion)).toEqual([generic]);
});

test("keeps theme evidence incomplete when CSS export conditions disagree", async () => {
  const { diagnostics, project } = await runProjectFixture({
    framework: "vue",
    dependencies: { tailwindcss: "^4.0.0" },
    rules: [noArbitraryValues],
    files: {
      "src/styles.css": `${v4Theme}@import "@acme/ui";`,
      "node_modules/@acme/ui/package.json": JSON.stringify({
        exports: { ".": { import: "./esm.css", style: "./style.css" } },
      }),
      "node_modules/@acme/ui/esm.css": "@theme { --radius-card: 1em; }",
      "node_modules/@acme/ui/style.css": "@theme { --radius-tile: 2em; }",
      "src/Card.vue": '<template><div class="rounded-[1em] opacity-[0.125]" /></template>',
    },
  });
  expect(diagnostics).toEqual([]);
  expect(project.evidenceGaps).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining("verify named steps") }),
  );
});

test("reads nested CSS dependencies from a symlinked package's physical directory", async () => {
  const store = "node_modules/.pnpm";
  const uiModules = `${store}/@acme+ui@1.0.0/node_modules`;
  const tokenPackage = `${store}/tokens@1.0.0/node_modules/tokens`;
  await withFixture(
    {
      "app/styles.css": `${v4Theme}@import "@acme/ui";`,
      "app/Card.vue": '<template><div class="opacity-[0.125]" /></template>',
      [`${uiModules}/@acme/ui/package.json`]: JSON.stringify({
        name: "@acme/ui",
        style: "./index.css",
        dependencies: { tokens: "1.0.0" },
      }),
      [`${uiModules}/@acme/ui/index.css`]: '@import "tokens/theme.css";',
      [`${tokenPackage}/package.json`]: JSON.stringify({ name: "tokens" }),
      [`${tokenPackage}/theme.css`]: "@theme { --opacity-faint: .125; }",
    },
    { tailwindcss: "^4.0.0", "@acme/ui": "1.0.0" },
    async (root) => {
      await mkdir(join(root, "node_modules/@acme"), { recursive: true });
      await symlink(
        join(root, uiModules, "@acme/ui"),
        join(root, "node_modules/@acme/ui"),
        "junction",
      );
      await symlink(join(root, tokenPackage), join(root, uiModules, "tokens"), "junction");
      const { diagnostics, project } = await runViteDoctor({
        root,
        cache: false,
        extends: "strict",
        rules: noArbitraryValues.meta.id,
      });
      expect(project.evidenceGaps ?? []).toEqual([]);
      expect(diagnostics.map(({ suggestion }) => suggestion)).toEqual([generic]);
    },
  );
});

test("skips em values, which follow the element's font, and keeps tracking and literal colors", async () => {
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/Card.vue": `<template><div class="w-[1em] h-[1em] text-[0.85em] text-[1em] rounded-[1em]
        text-[0.85em]/6 before:top-[0.6em] min-h-[1.5em] size-[1.15em] tracking-[0.18em]
        p-[13px] shadow-[0_0_0.5em_#ff0000] bg-[url(/icons/logo_1em_dark.svg)] font-['foo_1em_bar']" /></template>`,
  });
  expect(result.map(({ className }) => className)).toEqual([
    "tracking-[0.18em]",
    "p-[13px]",
    "shadow-[0_0_0.5em_#ff0000]",
    "bg-[url(/icons/logo_1em_dark.svg)]",
    "font-['foo_1em_bar']",
  ]);
});

test("reports em values that match an active theme step without changing units", async () => {
  const result = await findings({
    "src/styles.css": `${v4Theme}@theme { --text-caption: 1em; --radius-card: 1em; }`,
    "src/Card.vue": '<template><div class="text-[1em]/6 rounded-[1em] text-[0.85em]" /></template>',
  });
  expect(result.map(({ className, fix }) => [className, fix])).toEqual([
    ["text-[1em]/6", expect.stringContaining("text-caption/6")],
    ["rounded-[1em]", expect.stringContaining("rounded-card")],
  ]);
});

test("reports hardcoded widths when Tailwind v4 declares a matching step", async () => {
  const result = await findings({
    "src/styles.css": `${v4Theme}@theme {
      --border-width-card: 3px;
      --stroke-width-icon: 2;
      --stroke-width-hair: 1.5;
    }`,
    "src/Card.vue": `<template><div class="border-[3px] hover:border-bs-[length:3.0px] border-[2px]">
      <svg class="stroke-[2] stroke-[number:2.0] stroke-[1.5] hover:[stroke-width:1.50] stroke-[3] [stroke-width:3]" />
    </div></template>`,
  });
  expect(result.map(({ className }) => className)).toEqual([
    "border-[3px]",
    "hover:border-bs-[length:3.0px]",
    "stroke-[2]",
    "stroke-[number:2.0]",
    "stroke-[1.5]",
    "hover:[stroke-width:1.50]",
  ]);
});

test.each(['@import "tailwindcss";', '@import "tailwindcss/theme.css";'])(
  "keeps width evidence with stock utilities in @apply after %s",
  async (stockImport) => {
    const { diagnostics, project } = await runProjectFixture({
      framework: "vue",
      dependencies: { tailwindcss: "^4.0.0" },
      rules: [noArbitraryValues],
      files: {
        "src/styles.css": `${stockImport}
          @theme { --border-width-card: 3px; }
          .card { @apply p-4 bg-red-500; }`,
        "src/Card.vue": '<template><div class="card border-[3px] border-[4px]" /></template>',
      },
    });
    expect(diagnostics.map(({ why }) => /^"([^"]+)"/.exec(why)?.[1])).toEqual(["border-[3px]"]);
    expect(project.evidenceGaps ?? []).not.toContainEqual(
      expect.objectContaining({ source: "vite-doctor/design-system" }),
    );
  },
);

test.each<[string, Record<string, string>, string[]]>([
  ["no directive", {}, []],
  [
    "a commented directive",
    { "src/styles.css": `${v4Theme}/* @config '../tailwind.config.js'; */` },
    [],
  ],
  [
    "a different config",
    {
      "src/styles.css": `${v4Theme}@config './theme.config.js';`,
      "src/theme.config.js": "export default {};",
    },
    [],
  ],
  [
    "a local directive",
    { "src/styles.css": `${v4Theme}@config '../tailwind.config.js';` },
    ["border-[3px]", "stroke-[2]", "[stroke-width:2]"],
  ],
  [
    "an extensionless directive",
    { "src/styles.css": `${v4Theme}@config '../tailwind.config';` },
    ["border-[3px]", "stroke-[2]", "[stroke-width:2]"],
  ],
  [
    "an extensionless TypeScript config",
    {
      "src/styles.css": `${v4Theme}@config './theme.config';`,
      "src/theme.config.ts": "export default { theme: { strokeWidth: { icon: 2 } } } as const;",
    },
    ["stroke-[2]", "[stroke-width:2]"],
  ],
  [
    "an import Tailwind leaves untouched",
    {
      "src/styles.css": `${v4Theme}@import './theme/config.css'layer(foo);`,
      "src/theme/config.css": `@config '../../tailwind.config.js';`,
    },
    [],
  ],
  [
    "a directive in an imported stylesheet",
    {
      "src/styles.css": `${v4Theme}@import './theme/config.css';`,
      "src/theme/config.css": `@config '../../tailwind.config.js';`,
    },
    ["border-[3px]", "stroke-[2]", "[stroke-width:2]"],
  ],
])("checks Tailwind v4 config widths with %s", async (_, stylesheets, expected) => {
  const result = await findings({
    "tailwind.config.js": `export default { theme: { extend: {
      borderWidth: { card: '3px' }, strokeWidth: { icon: 2 },
    } } };`,
    "src/styles.css": v4Theme,
    ...stylesheets,
    "src/Card.vue": '<template><svg class="border-[3px] stroke-[2] [stroke-width:2]" /></template>',
  });
  expect(result.map(({ className }) => className)).toEqual(expected);
});

test.each([
  ["missing", {}],
  ["executable", { "src/theme.config.js": "throw new Error('Do not execute the config');" }],
] as const)("records partial width evidence for a %s config", async (_, config) => {
  const { diagnostics, project } = await runProjectFixture({
    framework: "vue",
    dependencies: { tailwindcss: "^4.0.0" },
    rules: [noArbitraryValues],
    files: {
      ...config,
      "src/styles.css": `${v4Theme}@config './theme.config.js';`,
      "src/Card.vue":
        '<template><svg class="border-[3px] stroke-[2] [stroke-width:2] text-[11px]" /></template>',
    },
  });
  expect(diagnostics.map(({ why }) => /^"([^"]+)"/.exec(why)?.[1])).toEqual(["text-[11px]"]);
  expect(project.evidenceGaps).toContainEqual({
    source: "vite-doctor/design-system",
    message: expect.stringContaining("could not read the active Tailwind theme"),
    files: ["src/Card.vue"],
  });
});

test("skips variable references and arbitrary properties no theme holds, and keeps themed ones", async () => {
  const result = await findings({
    "src/styles.css": v4Theme,
    "src/Card.vue": [
      "<template>",
      '  <div class="w-[--reka-popper-width] from-[oklch(var(--content1))] to-[color:oklch(var(--content1))] [font:inherit] hover:[text-decoration:inherit]" />',
      '  <div class="[background-size:200%_100%] [mask:var(--logo-src)_center/contain_no-repeat] [grid-area:1/1] [animation-delay:200ms] [animation-iteration-count:2] [overflow-anchor:none] [stroke-width:1.5] [mask-clip:padding-box,border-box]" />',
      '  <div class="border-[hsl(var(--primary))] [margin-top:13px] [color:#ff0000]" />',
      "</template>",
      "",
    ].join("\n"),
  });
  expect(result.map(({ className }) => className)).toEqual([
    "border-[hsl(var(--primary))]",
    "[margin-top:13px]",
    "[color:#ff0000]",
  ]);
});

test("names the design doc token an arbitrary color repeats, and keeps the finding", async () => {
  const result = await findings({
    "DESIGN.md": '---\ncolors:\n  azure: "#119eff"\n  warning: "#ff7211"\n---\n',
    "src/styles.css": v4Theme,
    "src/Card.vue":
      '<template><p class="text-[rgb(255,114,17)] bg-[#119EFF] hover:bg-[#123456]" /></template>',
  });
  expect(result.map(({ className }) => className)).toEqual([
    "text-[rgb(255,114,17)]",
    "bg-[#119EFF]",
    "hover:bg-[#123456]",
  ]);
  const [warning, azure, other] = result;
  expect(warning.why).toContain("DESIGN.md declares as warning");
  expect(warning.fix).toContain("--color-warning: #ff7211");
  expect(azure.why).toContain("DESIGN.md declares as azure");
  expect(azure.edit).toBeNull();
  expect(other.why).not.toContain("DESIGN.md");
});

test.each(["bg-[rgb(255_114_17)]", "bg-[rgb(255_114_17_/_50%)]"])(
  "names the design doc color in %s without dropping opacity",
  async (className) => {
    const [result] = await findings({
      "DESIGN.md": '---\ncolors:\n  warning: "#ff7211"\n---\n',
      "src/styles.css": v4Theme,
      "src/Card.vue": `<template><p class="${className}" /></template>`,
    });
    expect(result.why).toContain("DESIGN.md declares as warning");
    expect(result.fix).toContain("matches the literal's color and opacity");
    expect(result.edit).toBeNull();
  },
);

test("conditions replacement on the theme color even when the design doc token exists in CSS", async () => {
  const [result] = await findings({
    "DESIGN.md": '---\ncolors:\n  warning: "#ff7211"\n---\n',
    "src/styles.css": `${v4Theme}@theme { --color-warning: #00ff00; }`,
    "src/Card.vue": '<template><p class="bg-[#ff7211]" /></template>',
  });
  expect(result.why).toContain("DESIGN.md declares as warning");
  expect(result.fix).toContain(
    "Replace the literal only if the theme's warning utility matches the literal's color and opacity",
  );
  expect(result.edit).toBeNull();
});
