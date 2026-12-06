import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "pathe";
import { expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { runViteDoctor } from "../../../src/doctor.ts";
import { noUnknownClasses } from "../../../src/rule-packs/design-system/index.ts";
import { writeManifest } from "../../../src/rule-packs/nuxt/module.ts";
import { withFixture } from "../nuxt/nuxt-modern-rules-fixture.ts";

const theme = '@import "tailwindcss";\n@theme { --color-background: #fff; }';

const diagnose = (files: Record<string, string>, framework: "vite" | "nuxt" = "nuxt") =>
  runProjectFixture({
    framework,
    dependencies: { tailwindcss: "^4.0.0" },
    rules: [noUnknownClasses],
    files,
  });

test.each(["unused.css", "app.module.css"])(
  "does not count literal selectors in %s",
  async (file) => {
    const { diagnostics } = await diagnose(
      {
        "src/theme.css": theme,
        [`src/${file}`]: ".flex-cols { display: flex }",
        "src/main.ts": file.endsWith(".module.css") ? `import './${file}';` : "",
        "src/App.vue": '<template><div class="flex-cols" /></template>',
      },
      "vite",
    );
    expect(diagnostics.map(({ why }) => why)).toEqual([expect.stringContaining('"flex-cols"')]);
  },
);

test("only DOM receivers provide selector hook evidence", async () => {
  const { diagnostics } = await diagnose(
    {
      "src/theme.css": theme,
      "src/main.ts": `
const router = { matches: (path: string) => path === location.pathname };
router.matches('.flex-cols');
function shadow(document: typeof router) { document.matches('.local-hook'); }
window.document.querySelector('main')?.closest('.dom-hook');
`,
      "src/App.vue": '<template><div class="flex-cols local-hook dom-hook" /></template>',
    },
    "vite",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([
    expect.stringContaining('"flex-cols"'),
    expect.stringContaining('"local-hook"'),
  ]);
});

test("reads selector hooks from plain JavaScript files that declare functions with parameters", async () => {
  const { diagnostics } = await diagnose(
    {
      "src/theme.css": theme,
      "src/hooks.mjs": `
function find(selector) { return window.document.querySelector(selector)?.closest('.js-hook'); }
find('main');
`,
      "src/App.vue": '<template><div class="js-hook" /></template>',
    },
    "vite",
  );
  expect(diagnostics).toEqual([]);
});

test.each([
  '"style-fixture/themes/dark.css"',
  "url(style-fixture/themes/dark.css)",
  'url("style-fixture/themes/dark.css")',
])("collects the Vite-selected package stylesheet from @import %s", async (source) => {
  const { diagnostics } = await diagnose(
    {
      "src/theme.css": theme,
      "src/main.ts": "import './styles.css';",
      "src/styles.css": `@import ${source};`,
      "src/App.vue": '<template><div class="selected-theme skipped-theme" /></template>',
      "node_modules/style-fixture/package.json": JSON.stringify({
        exports: { "./themes/*.css": [{ import: "./dist/*.css", style: "./alternate.css" }] },
      }),
      "node_modules/style-fixture/dist/dark.css": ".selected-theme { color: black; }",
      "node_modules/style-fixture/alternate.css": ".skipped-theme { color: white; }",
    },
    "vite",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([expect.stringContaining('"skipped-theme"')]);
});

test("linkcraftstudio/feedlog app/components/MarkdownEditorShell.vue:220", async () => {
  const { diagnostics } = await diagnose({
    "app/assets/css/tailwind.css": theme,
    "app/assets/css/markdown-editor.css":
      ".fdl-markdown-editor.md-editor.md-editor-dark { --md-bk-color: #000; }",
    "app/components/MarkdownEditorShell.vue": `
<script setup>
import '~/assets/css/markdown-editor.css'
</script>
<template>
  <div class="md-editor fdl-markdown-editor flex-cols" :class="{ 'md-editor-dark': theme === 'dark' }" />
</template>`,
  });
  expect(diagnostics.map(({ why }) => why)).toEqual([expect.stringContaining('"flex-cols"')]);
});

test("aksharahegde/ink app/pages/stories/[slug].vue:4", async () => {
  const { diagnostics } = await diagnose({
    "app/assets/css/main.css": theme,
    "app/assets/css/reading.css": ".book-focus-page { min-height: 100dvh; }",
    "nuxt.config.ts": `import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const currentDir = dirname(fileURLToPath(import.meta.url))
export default defineNuxtConfig({
  css: [join(currentDir, "app/assets/css/reading.css")],
})`,
    "app/pages/stories/[slug].vue": `<template>
  <div :class="isBookMode ? 'book-focus-page' : 'pb-20'" />
</template>`,
  });
  expect(diagnostics).toEqual([]);
});

test("resolves Nuxt stylesheet aliases against the configured source directory", async () => {
  const { diagnostics } = await diagnose({
    "nuxt.config.ts": `export default defineNuxtConfig({
  srcDir: 'frontend/',
  css: ['~/assets/classes.css'],
})`,
    "frontend/assets/theme.css": theme,
    "frontend/assets/classes.css": ".site-banner { display: block }",
    "frontend/assets/extra.css": ".site-footer { display: block }",
    "app/assets/classes.css": ".flex-cols { display: flex }",
    "frontend/app.vue": `<script setup>import '@/assets/extra.css'</script>
<template><div class="site-banner site-footer flex-cols" /></template>`,
  });
  expect(diagnostics.map(({ why }) => why)).toEqual([expect.stringContaining('"flex-cols"')]);
});

test("keeps root and relative Nuxt CSS evidence when the source directory is unknown", async () => {
  const { diagnostics } = await diagnose({
    "nuxt.config.ts": `export default defineNuxtConfig({
  srcDir: process.env.APP_SOURCE,
  css: ['~/assets/classes.css', '~~/assets/banner.css', './assets/footer.css'],
})`,
    "app/assets/theme.css": theme,
    "app/assets/classes.css": ".flex-cols { display: flex }",
    "app/assets/extra.css": ".items-middle { align-items: center }",
    "assets/banner.css": ".site-banner { display: block }",
    "assets/footer.css": ".site-footer { display: block }",
    "assets/header.css": ".site-header { display: block }",
    "app/app.vue": `<script setup>
import '@/assets/extra.css'
import '@@/assets/header.css'
</script>
<template><div class="flex-cols items-middle site-banner site-footer site-header" /></template>`,
  });
  expect(diagnostics.map(({ why }) => why)).toEqual([
    expect.stringContaining('"flex-cols"'),
    expect.stringContaining('"items-middle"'),
  ]);
});

test("tranxuanthang/lrcget src/components/library/edit-lyrics-v2/SyncedInsertButton.vue:4", async () => {
  const { diagnostics } = await diagnose(
    {
      "src/tailwind.css": theme,
      "src/style.css": ".button-normal { color: inherit; }",
      "src/main.js": "import './style.css'",
      "src/components/library/edit-lyrics-v2/SyncedInsertButton.vue":
        '<template><button class="button-normal absolute left-1/2" /></template>',
    },
    "vite",
  );
  expect(diagnostics).toEqual([]);
});

test("heroheman/rssr components/sidebar/Category.vue:2", async () => {
  const { diagnostics } = await diagnose({
    "assets/css/main.css": theme,
    "docs/custom-css.md": `# Custom CSS - rssr

| Selector | Element |
| --- | --- |
| \`.rssr-sidebar-category\` | A single category block |
| \`.rssr-sidebar-category-header\` | A category's header/toggle row |
`,
    "components/sidebar/Category.vue": `<template>
  <div :class="['rssr-sidebar-category', compact ? 'mb-0' : 'mb-1']">
    <div class="rssr-sidebar-category-header flex items-center justify-between px-0" />
  </div>
</template>`,
  });
  expect(diagnostics).toEqual([]);
});

test("aksharahegde/ink app/components/HeroSection.vue:2", async () => {
  const { diagnostics } = await diagnose({
    "app/assets/css/main.css": theme,
    "nuxt.config.ts": `export default defineNuxtConfig({
  app: { pageTransition: {
    name: 'view-transition',
    onBeforeLeave() {
      const elements = document.querySelectorAll('.view-transition')
      elements.forEach(el => { el.style.viewTransitionName = 'story' })
    },
  } },
})`,
    "app/components/HeroSection.vue":
      '<template><section class="view-transition" aria-label="Masthead" /></template>',
  });
  expect(diagnostics).toEqual([]);
});

test("wolfstar-project/wolfstar.rocks app/components/mana/HeaderBar.vue:27", async () => {
  const { diagnostics } = await diagnose({
    "app/assets/css/main.css": theme,
    "app/assets/css/mana.css": '@import "discord-mana-ui/blocks/layered.css";',
    "app/layouts/dashboard.vue": '<script setup>import "~/assets/css/mana.css";</script>',
    "app/components/mana/HeaderBar.vue": `<template>
  <div v-if="$slots.trailing" class="mana-header-bar-trailing"><slot name="trailing" /></div>
</template>`,
    "node_modules/discord-mana-ui/package.json": JSON.stringify({
      exports: { "./blocks/layered.css": "./dist/css/layered/blocks.css" },
    }),
    "node_modules/discord-mana-ui/dist/css/layered/blocks.css":
      "@layer mana.blocks { .mana-header-bar-trailing { margin-inline-start: auto; } }",
  });
  expect(diagnostics).toEqual([]);
});

test("coollabsio/coolify-docs src/components/docs/cool-layout.tsx:52", async () => {
  const { diagnostics } = await diagnose(
    {
      "src/styles/app.css": `${theme}
.prose :where(h1, h2):not(:where([class~='not-prose'], [class~='not-prose'] *)) {
  margin-bottom: 0.45em;
}`,
      "src/routes/__root.tsx": 'import "../styles/app.css";',
      "src/components/docs/cool-layout.tsx":
        'export const Link = () => <a className="not-prose flex flex-col gap-2" />;',
    },
    "vite",
  );
  expect(diagnostics).toEqual([]);
});

test("directus/docs app/components/DocsBanner.vue:31", async () => {
  await withFixture(
    {
      "app/assets/css/main.css": theme,
      "app/components/DocsBanner.vue": `<template>
  <a class="flex-grow h-full flex items-center text-background no-underline text-xs leading-xs font-semibold group" />
</template>`,
    },
    { tailwindcss: "^4.0.0" },
    async (root) => {
      await symlink(
        dirname(fileURLToPath(import.meta.resolve("tailwindcss/package.json"))),
        join(root, "node_modules/tailwindcss"),
        "junction",
      );
      const { diagnostics } = await runViteDoctor({
        root,
        extends: "strict",
        rules: noUnknownClasses.meta.id,
        cache: false,
      });
      const leading = diagnostics.find(
        ({ code, why }) => code === "DS0006" && why.includes('"leading-xs"'),
      );
      expect(leading).toMatchObject({ fix: null });
      expect(leading?.suggestion).not.toContain("leading-0");
    },
  );
});

test("hslr-s/sun-panel src/views/home/components/AppIcon/index.vue:38", async () => {
  const { diagnostics } = await diagnose(
    {
      "src/tailwind.css": theme,
      "src/views/home/components/AppIcon/index.vue":
        '<template><div class="app-icon w-full" /></template>',
    },
    "vite",
  );
  expect(diagnostics).toEqual([
    expect.objectContaining({
      code: "DS0006",
      why: expect.stringContaining('Doctor could not resolve "app-icon"'),
      suggestion: expect.stringContaining("intentional hook"),
    }),
  ]);
});

test.each([
  "assets/site.css",
  "../app/assets/site.css",
  "./docs/docs.css",
  "~/assets/site",
  "~/assets/site.css",
])("reads module CSS %s and invalidates it when the module changes", async (entry) => {
  await withFixture(
    {
      "nuxt.config.ts": "export default defineNuxtConfig({ srcDir: 'app' })",
      "app/modules/site.ts": `export default (opts, nuxt) => nuxt.options.css.push(${JSON.stringify(entry)})`,
      ".nuxt/docs/docs.css": '@import "../../app/assets/site.css";',
      "app/assets/site.css": ".docs-content { max-width: 60ch }",
      "app/components/Hero.vue": '<template><div class="docs-content" /></template>',
    },
    { tailwindcss: "^4.0.0" },
    async (root) => {
      const diagnose = async () =>
        (
          await runViteDoctor({
            root,
            extends: "strict",
            rules: noUnknownClasses.meta.id,
            cache: false,
          })
        ).diagnostics;
      expect((await diagnose()).map(({ why }) => why)).toEqual([
        expect.stringContaining('"docs-content"'),
      ]);
      const srcDir = join(root, "app");
      const modulePath = join(srcDir, "modules/site.ts");
      await writeManifest({
        options: {
          rootDir: root,
          srcDir,
          dir: { assets: "assets" },
          alias: { "~": srcDir },
          vite: { resolve: { extensions: [".css"] } },
          css: [entry],
          _installedModules: [{ entryPath: modulePath }],
        },
      });
      expect(await diagnose()).toEqual([]);
      await writeFile(modulePath, "export default () => {}\n");
      expect((await diagnose()).map(({ why }) => why)).toEqual([
        expect.stringContaining('"docs-content"'),
      ]);
    },
  );
});

test.each([
  "slidev talks/keynote.md",
  "slidev --open talks/keynote.md",
  "pnpm exec slidev -o false talks/keynote.md --port=3031",
  "slidev build 'talks/keynote.md' --out dist",
  "slidev build talks/keynote.md -o dist",
  "slidev build talks/keynote.md --download",
  "slidev build -d talks/keynote.md --range 1,4-5,6",
  "slidev --remote=secret talks/keynote.md",
  "slidev export --theme seriph talks/keynote.md",
  'slidev build --out="dist folder" talks/keynote.md talks/workshop/intro.md',
  "slidev export talks/keynote.md talks/workshop/intro.md",
  "slidev export --range 1,4-5,6 talks/keynote.md talks/workshop/intro.md",
  "slidev export talks/keynote.md --range=1,4-5,6 talks/workshop/intro.md",
])("counts Slidev styles from the entrypoint in %s, not an imported chapter", async (script) => {
  const hasWorkshop = script.includes("talks/workshop/intro.md");
  const { diagnostics } = await diagnose(
    {
      "package.json": JSON.stringify({
        dependencies: { "@slidev/cli": "^53.0.0", tailwindcss: "^4.0.0", vite: "^8.0.0" },
        scripts: { slides: script },
      }),
      "slides.md": "# Unused default deck",
      "style.css": ".unused-default {}",
      "talks/keynote.md": "---\nsrc: ./chapters/slides.md\n---\n",
      "talks/styles.css": ".slide-title { font-size: 3rem }",
      "talks/workshop/intro.md": "# Workshop",
      "talks/workshop/style.css": ".workshop-title {}",
      "talks/chapters/slides.md": "# Hello",
      "talks/chapters/style.css": ".chapter-title { font-size: 3rem }",
      "talks/components/Title.vue": `<template><h1 class="slide-title chapter-title unused-default${hasWorkshop ? " workshop-title" : ""}" /></template>`,
    },
    "vite",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([
    expect.stringContaining('"chapter-title"'),
    expect.stringContaining('"unused-default"'),
  ]);
});

test.each([
  undefined,
  "slidev format talks/keynote.md",
  "pnpm exec slidev format 'drafts/another deck.md'",
])("preserves build stylesheet evidence with a formatter script (%s)", async (format) => {
  const { diagnostics, project } = await diagnose(
    {
      "package.json": JSON.stringify({
        dependencies: { "@slidev/cli": "^53.0.0", tailwindcss: "^4.0.0", vite: "^8.0.0" },
        scripts: { build: "slidev build talks/keynote.md --download", "slides:format": format },
      }),
      "talks/keynote.md": "# Keynote",
      "talks/style.css": ".keynote-title {}",
      "drafts/another deck.md": "# Draft",
      "drafts/style.css": ".draft-title {}",
      "components/Title.vue":
        '<template><h1 class="keynote-title misspelled-title draft-title" /></template>',
    },
    "vite",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([
    expect.stringContaining('"misspelled-title"'),
    expect.stringContaining('"draft-title"'),
  ]);
  expect(project.evidenceGaps ?? []).not.toContainEqual(
    expect.objectContaining({ message: expect.stringContaining("could not confirm the Slidev") }),
  );
});

test.each([undefined, "slidev --open", "slidev --port 3031 --open=false"])(
  "counts styles for Slidev's default entrypoint (%s)",
  async (script) => {
    const { diagnostics } = await diagnose(
      {
        "package.json": JSON.stringify({
          dependencies: { "@slidev/cli": "^53.0.0", tailwindcss: "^4.0.0", vite: "^8.0.0" },
          scripts: { slides: script },
        }),
        "slides.md": "# Hello",
        "styles/index.css": ".slide-title { font-size: 3rem }",
        "components/Title.vue": '<template><h1 class="slide-title" /></template>',
      },
      "vite",
    );
    expect(diagnostics).toEqual([]);
  },
);

test.each([
  "slidev --unknown talks/keynote.md",
  "slidev --open $DECK",
  "slidev talks/keynote.md && echo done",
  "slidev format talks/keynote.md && slidev build $DECK",
  "slidev\necho talks/keynote.md",
  "slidev talks/missing.md",
])("reports an evidence gap instead of unknown classes for %s", async (script) => {
  const { diagnostics, project } = await diagnose(
    {
      "package.json": JSON.stringify({
        dependencies: { "@slidev/cli": "^53.0.0", tailwindcss: "^4.0.0", vite: "^8.0.0" },
        scripts: { slides: script },
      }),
      "slides.md": "# Default",
      "style.css": ".default-title {}",
      "talks/keynote.md": "# Keynote",
      "talks/style.css": ".keynote-title {}",
      "components/Title.vue": '<template><h1 class="default-title keynote-title" /></template>',
    },
    "vite",
  );
  expect(diagnostics).toEqual([]);
  expect(project.evidenceGaps).toContainEqual(
    expect.objectContaining({
      message: expect.stringContaining("could not confirm the Slidev deck entrypoints"),
      files: ["components/Title.vue"],
    }),
  );
});

test("prefers a root-relative CSS import to a filesystem path, with an absolute fallback", async () => {
  await withFixture(
    {
      "app/assets/root.css": "",
      "app/assets/disk.css": ".filesystem-only {}",
      "app/assets/fallback.css": ".absolute-fallback {}",
      "app/components/Hero.vue":
        '<template><div class="project-only filesystem-only absolute-fallback" /></template>',
    },
    { tailwindcss: "^4.0.0" },
    async (root) => {
      const disk = join(root, "app/assets/disk.css");
      const project = join(root, `.${disk}`);
      await mkdir(dirname(project), { recursive: true });
      await writeFile(project, ".project-only {}");
      await writeFile(
        join(root, "app/assets/root.css"),
        `@import ${JSON.stringify(disk)};\n@import ${JSON.stringify(join(root, "app/assets/fallback.css"))};`,
      );
      await writeFile(
        join(root, "nuxt.config.ts"),
        `export default { css: ['~/assets/root.css'] }`,
      );
      const { diagnostics } = await runViteDoctor({
        root,
        extends: "strict",
        rules: noUnknownClasses.meta.id,
        cache: false,
      });
      expect(diagnostics.map(({ why }) => why)).toEqual([
        expect.stringContaining('"filesystem-only"'),
      ]);
    },
  );
});

test("knows classes under the prefix of a package's loaded CSS that its component styles define", async () => {
  const component = (tag: string, styles: string) =>
    `export class ${tag} { static get styleUrls() { return ${styles}; } }`;
  const { diagnostics } = await diagnose(
    {
      "src/theme.css": theme,
      "src/main.ts": "import '@kit/vue/css/core.css';",
      "src/App.vue":
        '<template><header class="kit-no-border kit-activatable kit-other-theme kit-only-local kit-ripple plain-marker" /></template>',
      "node_modules/@kit/vue/package.json": JSON.stringify({
        name: "@kit/vue",
        dependencies: { "@kit/core": "1.0.0", "other-kit": "1.0.0" },
      }),
      "node_modules/@kit/vue/css/core.css":
        ".kit-page { display: flex } .kit-padding { padding: 1rem } .content-ltr { direction: ltr }",
      "node_modules/@kit/core/package.json": JSON.stringify({
        name: "@kit/core",
        collection: "dist/collection/collection-manifest.json",
      }),
      "node_modules/@kit/core/dist/collection/collection-manifest.json": JSON.stringify({
        entries: ["components/header/header.js", "components/item/item.js"],
      }),
      "node_modules/@kit/core/dist/collection/components/header/header.js": component(
        "Header",
        '{ "ios": ["header.ios.css"], "md": ["header.md.css"] }',
      ),
      "node_modules/@kit/core/dist/collection/components/header/header.md.css":
        ".header-md.kit-no-border { box-shadow: none } .plain-marker { color: red }",
      "node_modules/@kit/core/dist/collection/components/item/item.js": component(
        "Item",
        '["item.css", "item.module.css"]',
      ),
      "node_modules/@kit/core/dist/collection/components/item/item.css":
        ":host(.kit-activatable:hover) .item-native { opacity: 0.5 }",
      "node_modules/@kit/core/dist/collection/components/item/item.module.css":
        ".kit-only-local { color: red }",
      "node_modules/@kit/core/css/themes/other.css": ".kit-other-theme { color: red }",
      "node_modules/other-kit/package.json": JSON.stringify({ name: "other-kit" }),
      "node_modules/other-kit/style.css": ".kit-ripple { overflow: hidden }",
    },
    "vite",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([
    expect.stringContaining('"kit-other-theme"'),
    expect.stringContaining('"kit-only-local"'),
    expect.stringContaining('"kit-ripple"'),
    expect.stringContaining('"plain-marker"'),
  ]);
});

const tailwindV3 = (config: string, template: string) =>
  runProjectFixture({
    framework: "vite",
    dependencies: { tailwindcss: "^3.4.0" },
    rules: [noUnknownClasses],
    files: {
      "tailwind.config.js": config,
      "src/style.css": "@tailwind base;\n@tailwind components;\n@tailwind utilities;",
      "src/main.ts": "import './style.css';",
      "src/App.vue": `<template><div class="${template}" /></template>`,
    },
  });

test("knows the animations and inline plugin classes a Tailwind v3 config adds", async () => {
  const { diagnostics, project } = await tailwindV3(
    `const plugin = require('tailwindcss/plugin')
module.exports = {
  content: ['./src/**/*.vue'],
  theme: {
    extend: {
      keyframes: { wiggle: { '50%': { transform: 'rotate(3deg)' } } },
      animation: { wiggle: 'wiggle 1s', 'slide-up': 'wiggle 2s' },
    },
  },
  plugins: [
    function ({ addComponents }) {
      addComponents({ '.no-scrollbar': { '&::-webkit-scrollbar': { display: 'none' } } })
    },
    plugin(({ addUtilities }) => addUtilities({ '@media print': { '.print-hidden': { display: 'none' } } })),
  ],
}`,
    "animate-wiggle hover:animate-slide-up no-scrollbar print:print-hidden animate-wigle card-marker",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([
    expect.stringContaining('"animate-wigle"'),
    expect.stringContaining('"card-marker"'),
  ]);
  expect(project.evidenceGaps ?? []).toEqual([]);
});

test("stays silent on theme-shaped classes an unread Tailwind v3 theme part could add", async () => {
  const { diagnostics, project } = await tailwindV3(
    `export default {
  theme: { extend: { ...require('brand-theme'), animation: { pulse2: 'pulse 2s' } } },
}`,
    "animate-pulse2 animate-brand rounded-brand card-marker",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([expect.stringContaining('"card-marker"')]);
  expect(project.evidenceGaps).toContainEqual(
    expect.objectContaining({
      message: expect.stringContaining("...require('brand-theme') in theme.extend"),
      files: ["src/App.vue"],
    }),
  );
});

test("reads the prefix, matcher values and core plugins a Tailwind v3 config sets", async () => {
  const { diagnostics, project } = await tailwindV3(
    `module.exports = {
  prefix: 'tw-',
  corePlugins: { animation: false },
  theme: { extend: { animation: { wiggle: 'wiggle 1s' } } },
  plugins: [
    ({ addUtilities, addComponents, matchUtilities, matchComponents }) => {
      addUtilities({ '.raw-marker': { display: 'none' } }, { respectPrefix: false })
      addComponents({ '.card-shell': { padding: '1rem' } })
      matchUtilities({ tab: (value) => ({ tabSize: value }) }, { values: { DEFAULT: '4', 2: '2' } })
      matchComponents({ panel: (value) => ({ padding: value }) }, { values: { sm: '2px' }, respectPrefix: false })
      matchUtilities(
        { shift: (value) => ({ left: value }) },
        { values: { sm: '2px', auto: 'auto' }, supportsNegativeValues: true },
      )
    },
  ],
}`,
    "raw-marker tw-card-shell tw-tab tw-tab-2 tw-tab-[8] panel-sm -tw-shift-sm tw--shift-sm tw-raw-marker card-shell tw-tab-3 tw-panel-sm -tw-tab-2 -tw-shift-auto tw-animate-wiggle",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([
    expect.stringContaining('"tw-raw-marker"'),
    expect.stringContaining('"card-shell"'),
    expect.stringContaining('"tw-tab-3"'),
    expect.stringContaining('"tw-panel-sm"'),
    expect.stringContaining('"-tw-tab-2"'),
    expect.stringContaining('"-tw-shift-auto"'),
    expect.stringContaining('"tw-animate-wiggle"'),
  ]);
  expect(project.evidenceGaps ?? []).toEqual([]);
});

test("only recognizes negative arbitrary matcher values Tailwind can negate", async () => {
  const { diagnostics, project } = await tailwindV3(
    `module.exports = {
      prefix: 'tw-',
      plugins: [({ matchUtilities }) => matchUtilities(
        { shift: (value) => ({ left: value }) }, { supportsNegativeValues: true },
      )],
    }`,
    "tw-shift-[auto] -tw-shift-[2px] tw--shift-[var(--shift)] -tw-shift-[auto] tw--shift-[auto]",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([
    expect.stringContaining('"-tw-shift-[auto]"'),
    expect.stringContaining('"tw--shift-[auto]"'),
  ]);
  expect(project.evidenceGaps ?? []).toEqual([]);
});

test("scopes unread matcher type constraints to arbitrary candidates", async () => {
  const { diagnostics, project } = await tailwindV3(
    `module.exports = {
      plugins: [({ matchUtilities }) => matchUtilities(
        { shift: (value) => ({ left: value }) }, { type: 'length', values: { sm: '2px' } },
      )],
    }`,
    "shift-sm shift-[2px] shift-lg card-marker",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([
    expect.stringContaining('"shift-lg"'),
    expect.stringContaining('"card-marker"'),
  ]);
  expect(project.evidenceGaps).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining("arbitrary value constraints") }),
  );
});

test.each([
  ["addComponents", "{ '.card-marker': { display: 'block' } }", "card-marker"],
  ["matchComponents", "{ tab: (value) => ({ tabSize: value }) }", "tab-two"],
])("records a gap for %s with unread options", async (method, rules, className) => {
  const { diagnostics, project } = await tailwindV3(
    `const options = { respectPrefix: false, values: { two: '2' } }
    module.exports = {
      prefix: 'tw-',
      plugins: [({ ${method} }) => ${method}(${rules}, options)],
    }`,
    className,
  );
  expect(diagnostics).toEqual([]);
  expect(project.evidenceGaps).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining(`could not read ${method}`) }),
  );
});

test("stays silent on animations when Doctor cannot read a Tailwind v3 config's core plugins", async () => {
  const { diagnostics, project } = await tailwindV3(
    `const flags = { preflight: false }
module.exports = { corePlugins: { animation: false, ...flags }, theme: { extend: { animation: { wiggle: 'wiggle 1s' } } } }`,
    "animate-wiggle card-marker",
  );
  expect(diagnostics.map(({ why }) => why)).toEqual([expect.stringContaining('"card-marker"')]);
  expect(project.evidenceGaps).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining("could not read corePlugins") }),
  );
});

test("stays silent when a Tailwind v3 plugin reaches its API through a binding Doctor cannot follow", async () => {
  const { diagnostics, project } = await tailwindV3(
    `module.exports = {
  plugins: [
    function (api) {
      const { addUtilities } = api
      addUtilities({ '.hidden-marker': { display: 'none' } })
    },
  ],
}`,
    "hidden-marker card-marker",
  );
  expect(diagnostics).toEqual([]);
  expect(project.evidenceGaps).toContainEqual(
    expect.objectContaining({
      message: expect.stringContaining("the plugin API in function (api)"),
    }),
  );
});

test("stays silent on unknown classes when a Tailwind v3 plugin comes from a package", async () => {
  const { diagnostics, project } = await tailwindV3(
    "module.exports = { plugins: [require('@tailwindcss/forms')] }",
    "form-input card-marker",
  );
  expect(diagnostics).toEqual([]);
  expect(project.evidenceGaps).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining("require('@tailwindcss/forms')") }),
  );
});

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));

test.skipIf(!existsSync(cli))(
  "the built CLI knows a component library's classes in tests/fixtures/apps/package-component-css",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "package-component-css-"));
    try {
      const fixture = fileURLToPath(
        new URL("../../fixtures/apps/package-component-css", import.meta.url),
      );
      await cp(fixture, root, { recursive: true });
      await rename(join(root, "vendor"), join(root, "node_modules"));
      await symlink(
        dirname(fileURLToPath(import.meta.resolve("tailwindcss/package.json"))),
        join(root, "node_modules/tailwindcss"),
        "junction",
      );
      const run = spawnSync(
        process.execPath,
        [
          cli,
          root,
          "--format",
          "json",
          "--no-cache",
          "--strict",
          "--rules",
          noUnknownClasses.meta.id,
        ],
        { encoding: "utf8", env: { ...process.env, VITE_DOCTOR_SERVER: "0" } },
      );
      const report = JSON.parse(run.stdout) as {
        diagnostics: Array<{ code: string; message: string }>;
      };
      const unknown = report.diagnostics.filter(({ code }) => code === "DS0006");
      expect(unknown.map(({ message }) => message)).toEqual([
        expect.stringContaining('"kit-ripple"'),
        expect.stringContaining('"kit-other-theme"'),
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);

test.skipIf(!existsSync(cli))(
  "the built CLI reads tests/fixtures/apps/tailwind-v3-config-classes without running its config",
  () => {
    const root = fileURLToPath(
      new URL("../../fixtures/apps/tailwind-v3-config-classes", import.meta.url),
    );
    const run = spawnSync(
      process.execPath,
      [
        cli,
        root,
        "--format",
        "json",
        "--no-cache",
        "--strict",
        "--rules",
        noUnknownClasses.meta.id,
      ],
      { encoding: "utf8", env: { ...process.env, VITE_DOCTOR_SERVER: "0" } },
    );
    const report = JSON.parse(run.stdout) as {
      diagnostics: Array<{ code: string; message: string }>;
      evidenceGaps: Array<{ message: string }>;
    };
    const unknown = report.diagnostics.filter(({ code }) => code === "DS0006");
    expect(unknown.map(({ message }) => message)).toEqual([
      expect.stringContaining('"danger-button"'),
    ]);
    expect(report.evidenceGaps).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining('...require("brand-theme")') }),
    );
  },
  60_000,
);
