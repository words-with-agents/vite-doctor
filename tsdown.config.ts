import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";
import { build, minifySync } from "vite";
import { defineConfig } from "tsdown";
import { parseSync } from "oxc-parser";
import { sha256 } from "./src/core/internal/utils.ts";

const compiler = readFileSync(new URL(import.meta.resolve("typescript")), "utf8");

// `pnpm ready` builds with --no-dts to run the built CLI: trade size for speed, and leave
// package.json to the release build, which is the only one that knows the published types.
const dev = process.argv.includes("--no-dts");
const brotliQuality = dev ? 1 : constants.BROTLI_MAX_QUALITY;

const packing = process.env.npm_lifecycle_event === "prepack";
if (packing) {
  // Preserve the exact source bytes for postpack, including checkout-specific line endings.
  const snapshot = new URL("./node_modules/.doctor-prepack.json", import.meta.url);
  const manifest = readFileSync(new URL("./package.json", import.meta.url));
  // An interrupted pack can leave the generated field alongside a clean snapshot.
  if (
    !existsSync(snapshot) ||
    !Object.hasOwn(JSON.parse(manifest.toString()), "inlinedDependencies")
  ) {
    writeFileSync(snapshot, manifest);
  }
}

function compressModule(fileName: string, code: string, names: string[]) {
  const loader = posix.relative(posix.dirname(fileName), "load-compressed.mjs");
  const bindings = names.map((name, i) => `${name}:e${i}`).join(",");
  const exports = names.map((name, i) => `e${i} as ${name}`).join(",");
  return {
    asset: {
      type: "asset" as const,
      fileName: fileName + ".br",
      source: brotliCompressSync(code, {
        params: { [constants.BROTLI_PARAM_QUALITY]: brotliQuality },
      }),
    },
    facade: `import{load}from"./${loader}";const{${bindings}}=load(import.meta.url);export{${exports}};`,
  };
}

export default defineConfig({
  clean: true,
  define: {
    __DOCTOR_TYPESCRIPT_SHA256__: JSON.stringify(sha256(compiler)),
    __DOCTOR_TYPESCRIPT_SIZE__: String(Buffer.byteLength(compiler)),
  },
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
  exports: !dev && {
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
    // The list follows the lockfile, so only the packed manifest carries it. A tracked copy went
    // stale with every dependency update and every build then rewrote package.json.
    inlinedDependencies: packing,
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
    onlyImport: ["nuxt", "vite"],
  },
  plugins: [
    {
      name: "cli-help",
      writeBundle({ dir }, bundle) {
        if (!dir || !bundle["bin.mjs"]) return;
        for (const format of ["text", "agent"]) {
          const help = execFileSync(process.execPath, ["cli.mjs", "--help", "--format", format], {
            cwd: dir,
            env: { ...process.env, VITE_DOCTOR_SERVER: "", NODE_DISABLE_COMPILE_CACHE: "1" },
          });
          writeFileSync(posix.join(dir, `help-${format}.txt`), help);
        }
      },
    },
    {
      name: "compress-modules",
      generateBundle(_, bundle) {
        this.emitFile({
          type: "asset",
          fileName: "load-compressed.mjs",
          source: readFileSync("src/load-compressed.mjs"),
        });
        for (const chunk of Object.values(bundle)) {
          // Keep executable entries, help format detection and small modules on Node's normal loading path.
          if (
            chunk.type !== "chunk" ||
            !chunk.fileName.endsWith(".mjs") ||
            !chunk.exports.length ||
            chunk.code.length < 4000 ||
            chunk.moduleIds.some((id) => id.endsWith("/core/internal/agent-runtime.ts"))
          )
            continue;
          const { asset, facade } = compressModule(chunk.fileName, chunk.code, chunk.exports);
          this.emitFile(asset);
          chunk.code = facade;
        }
      },
    },
    {
      // Oxc loads its visitor and raw transfer decoders relative to the parser at runtime.
      // Keep that layout, leaving out the browser, workerd and experimental lazy AST builds.
      name: "oxc-node-parser",
      transform: {
        filter: {
          id: [
            /[\\/]oxc-parser[\\/]src-js[\\/]index\.js$/,
            /[\\/]@shadcn[\\/]lint[\\/]dist[\\/]index\.js$/,
          ],
        },
        handler(code, id) {
          if (id.includes("@shadcn")) {
            return code.replace('require("oxc-parser")', 'require("./vendor/oxc/src-js/index.js")');
          }
          return `import { createRequire } from "node:module";
export { default as visitorKeys } from "./generated/visit/keys.js";
const require = createRequire(import.meta.url);
let parser;
const load = () => parser ??= require("./vendor/oxc/src-js/index.js");
export const parseSync = (...args) => load().parseSync(...args);
export const rawTransferSupported = () => load().rawTransferSupported();
export function Visitor(visitor) { return new (load().Visitor)(visitor); }`;
        },
      },
      async generateBundle() {
        const url = new URL(import.meta.resolve("oxc-parser/package.json"));
        const { name, version, files } = JSON.parse(await readFile(url, "utf8"));
        this.emitFile({
          type: "asset",
          fileName: "vendor/oxc/package.json",
          source: JSON.stringify({
            name,
            version,
            type: "module",
            exports: { "./package.json": "./package.json" },
          }),
        });
        for (const file of ["LICENSE", ...files]) {
          if (
            file !== "LICENSE" &&
            (!file.startsWith("src-js/") || (!file.endsWith(".js") && !file.endsWith(".cjs")))
          )
            continue;
          if (/generated\/lazy\/|raw-transfer\/(lazy|node-array|visitor)|\/wasm\.js/.test(file))
            continue;
          const fileName = `vendor/oxc/${file}`;
          let source = await readFile(new URL(file, url), "utf8");
          if (file.endsWith(".js")) source = minifySync(file, source).code;
          if (
            file.startsWith("src-js/generated/deserialize/") ||
            file === "src-js/generated/visit/walk.js" ||
            file === "src-js/bindings.js"
          ) {
            const { module } = parseSync(file, source);
            const names = module.staticExports.flatMap(({ entries }) =>
              entries.map(({ exportName }) => {
                if (!exportName.name) throw new Error(`Expected named exports in ${file}`);
                return exportName.name;
              }),
            );
            const { asset, facade } = compressModule(fileName, source, names);
            this.emitFile(asset);
            source = facade;
          }
          this.emitFile({ type: "asset", fileName, source });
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
      name: "shadcn-tailwind-worker",
      async generateBundle() {
        const worker = new URL("./tailwind-worker.js", import.meta.resolve("@shadcn/lint"));
        const result = await build({
          configFile: false,
          publicDir: false,
          envFile: false,
          logLevel: "silent",
          build: { ssr: fileURLToPath(worker), target: "node22", minify: "oxc", write: false },
        });
        if (
          !("output" in result) ||
          result.output.length !== 1 ||
          result.output[0].type !== "chunk"
        )
          throw new Error("Expected one standalone Tailwind worker.");
        this.emitFile({
          type: "asset",
          fileName: "tailwind-worker.js",
          source: result.output[0].code,
        });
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
