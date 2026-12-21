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
    "src/vendor/typescript.mjs",
  ],
  exports: {
    exclude: [
      "bin",
      "nuxt-cli",
      "plugin-worker",
      "file-rules-worker",
      "doctor-process",
      "vendor/compiler-sfc",
      "vendor/typescript",
    ],
    bin: {
      "nuxt-doctor": "src/nuxt-cli.ts",
      "vite-doctor": "src/bin.ts",
    },
  },
  minify: true,
  treeshake: {
    moduleSideEffects: [
      { test: /^@typescript-eslint\/scope-manager$/, external: true, sideEffects: false },
      { test: /^@vue\/compiler-sfc$/, external: true, sideEffects: false },
    ],
  },
  // Only the dependencies that ship with a native binary, a runtime peer or a lazy install stay
  // external. The rest sit in devDependencies and are bundled. Design-system Rules compare classes
  // against Tailwind's default palette, so tailwindcss is bundled as well.
  deps: {
    onlyBundle: false,
    // Both are internal. Their declarations pull in TypeScript and PostCSS through side-effect imports.
    dts: { neverBundle: ["@typescript-eslint/scope-manager", /^@vue\//] },
    onlyImport: ["nuxt", "oxc-parser", "vite"],
  },
  plugins: [
    {
      name: "typescript-notices",
      async generateBundle() {
        for (const name of ["LICENSE.txt", "ThirdPartyNoticeText.txt"]) {
          const url = new URL(name, import.meta.resolve("typescript/package.json"));
          this.emitFile({
            type: "asset",
            fileName: `vendor/typescript-${name}`,
            source: await readFile(url),
          });
        }
      },
    },
    // Doctor never runs code that needs these parts of its bundled dependencies, so each one is
    // replaced by a stub that throws if a later change starts to use it.
    {
      name: "strip-unused-dependency-code",
      transform: {
        filter: {
          id: [
            /[\\/]@typescript-eslint[\\/]scope-manager[\\/]dist[\\/]lib[\\/]index\.js$/,
            /[\\/]unimport[\\/]dist[\\/]chunks[\\/]detect-acorn\.mjs$/,
            /[\\/]@vue[\\/]compiler-sfc[\\/]dist[\\/]compiler-sfc\.cjs\.js$/,
          ],
        },
        handler(code, id) {
          if (id.includes("scope-manager")) {
            // Doctor analyzes with `lib: []` or scope-manager's default `esnext` lib, never DOM or
            // the other lib files. An unknown lib name throws when scope-manager looks it up.
            return [
              '"use strict";',
              'Object.defineProperty(exports, "__esModule", { value: true });',
              'exports.lib = new Map([["esnext", require("./esnext").esnext]]);',
            ].join("\n");
          }
          if (id.includes("unimport")) {
            // Doctor calls createUnimport, scanDirExports and scanExports, never detectImports.
            return `export async function detectImportsAcorn() {
  throw new Error("[vite-doctor] unimport's acorn detector is not bundled.");
}`;
          }
          // Doctor calls parse, compileScript and compileTemplate without a template preprocessor,
          // never compileStyle, so the bundled template engines (Pug, EJS, Haml, React...) go.
          const start = code.indexOf("var consolidate$2 = {exports: {}};");
          const endMarker =
            "var consolidate = /*@__PURE__*/getDefaultExportFromCjs(consolidateExports);";
          const end = code.indexOf(endMarker);
          if (start < 0 || end < start) {
            throw new Error(
              "compiler-sfc changed: update the consolidate strip in tsdown.config.ts",
            );
          }
          return (
            code.slice(0, start) +
            `var consolidate = new Proxy({}, {
  get(_, lang) {
    throw new Error("[vite-doctor] the " + String(lang) + " template preprocessor is not bundled.");
  },
});` +
            code.slice(end + endMarker.length)
          );
        },
      },
    },
    {
      // @shadcn/lint starts its Tailwind worker and its similarity worker from files next to its
      // entry, so they sit beside Doctor's lazy chunk that holds the bundled plugin.
      name: "shadcn-lint-workers",
      async generateBundle() {
        for (const fileName of ["tailwind-worker.js", "similar.js"]) {
          const url = new URL(`./${fileName}`, import.meta.resolve("@shadcn/lint"));
          this.emitFile({ type: "asset", fileName, source: await readFile(url, "utf8") });
        }
      },
    },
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
