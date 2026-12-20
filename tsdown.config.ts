import { readFile } from "node:fs/promises";
import { defineConfig } from "tsdown";

export default defineConfig({
  clean: true,
  dts: true,
  entry: [
    "src/rule-packs/package/index.ts",
    "src/index.ts",
    "src/cli.ts",
    "src/bin.ts",
    "src/nuxt-cli.ts",
    "src/config.ts",
    "src/component-contract.ts",
    "src/extension.ts",
    "src/plugin.ts",
    "src/plugin-worker.ts",
    "src/file-rules-worker.ts",
    "src/doctor-process.ts",
    "src/nuxt.ts",
    "src/rules.ts",
    "src/testkit.ts",
    "src/rule-packs/vite/index.ts",
    "src/rule-packs/vite/rules/index.ts",
    "src/rule-packs/vue/index.ts",
    "src/rule-packs/vue/rules.ts",
    "src/rule-packs/h3/index.ts",
    "src/rule-packs/nitro/index.ts",
    "src/rule-packs/nitro/rules.ts",
    "src/rule-packs/nuxt/index.ts",
    "src/rule-packs/nuxt/module.ts",
    "src/rule-packs/nuxt/rules/index.ts",
    "src/rule-packs/typescript/index.ts",
    "src/rule-packs/typescript/rules/index.ts",
    "src/rule-packs/design-system/index.ts",
    "src/rule-packs/pinia/index.ts",
    "src/rule-packs/mcp/index.ts",
    "src/rule-packs/vitest/index.ts",
    "src/vendor/compiler-sfc.mjs",
  ],
  exports: {
    exclude: [
      "bin",
      "nuxt-cli",
      "plugin-worker",
      "file-rules-worker",
      "doctor-process",
      "vendor/compiler-sfc",
    ],
    bin: {
      "nuxt-doctor": "src/nuxt-cli.ts",
      "vite-doctor": "src/bin.ts",
    },
  },
  minify: true,
  treeshake: {
    moduleSideEffects: [{ test: /^@vue\/compiler-sfc$/, external: true, sideEffects: false }],
  },
  // Only the dependencies that ship with a native binary, a runtime peer or a lazy install stay
  // external. The rest sit in devDependencies and are bundled. Design-system Rules compare classes
  // against Tailwind's default palette, so tailwindcss is bundled as well.
  deps: {
    onlyBundle: false,
    // Scanner dependencies use confbox subpaths missing from Doctor's runtime version.
    alwaysBundle: [/^confbox\//],
    // Declarations bundle no compiler-sfc types: its own types need postcss, which tsdown cannot bundle.
    dts: { neverBundle: [/^@vue\//] },
    onlyImport: [
      "@shadcn/lint",
      "@typescript-eslint/parser",
      "confbox",
      "eslint",
      "eslint-plugin-vue",
      "jiti",
      "nuxt",
      "oxc-parser",
      "typescript",
      "vite",
      "vue-eslint-parser",
    ],
  },
  plugins: [
    {
      name: "tailwind-stock-css",
      resolveId(source) {
        if (/^tailwindcss\/(?:index|preflight|theme|utilities)\.css\?raw$/.test(source)) {
          return `\0${source}`;
        }
      },
      async load(id) {
        if (!id.startsWith("\0tailwindcss/") || !id.endsWith("?raw")) return;
        const url = import.meta.resolve(id.slice(1, -4));
        const css = await readFile(new URL(url), "utf8");
        return `export default ${JSON.stringify(css)};`;
      },
    },
  ],
  format: ["esm"],
});
