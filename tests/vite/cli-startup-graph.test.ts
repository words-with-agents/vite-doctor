import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "pathe";
import { expect, test } from "vite-plus/test";

const src = fileURLToPath(new URL("../../src/", import.meta.url));
// The entries every `vite-doctor` and `vite-doctor hook` process loads before it reads its arguments.
const entries = ["cli-main.ts", "doctor-process/client.ts"];
/** The light `core` modules the entries may import statically. Anything else is the engine. */
const light = new Set([
  "core/internal/agent-runtime.ts",
  "core/internal/atomic-write.ts",
  "core/internal/cache-directory.ts",
  "core/internal/cli.ts",
  "core/internal/evidence-sources.ts",
  "core/internal/nuxt-config-file.ts",
  "core/internal/report-order.ts",
  "core/internal/utils.ts",
  "core/internal/vite-config-file.ts",
]);
const staticImport =
  /^(?:import|export)\s(?!type\b)[^;]*?\sfrom\s+"(\.[^"]+)"|^import\s+"(\.[^"]+)"/gm;

test("the CLI loads the Doctor engine only when a command runs it", () => {
  const importedBy = new Map<string, string>(entries.map((entry) => [join(src, entry), ""]));
  const queue = [...importedBy.keys()];
  for (const file of queue) {
    for (const match of readFileSync(file, "utf8").matchAll(staticImport)) {
      const target = join(dirname(file), (match[1] ?? match[2]!).replace(/\.js$/, ".ts"));
      if (!existsSync(target))
        throw new Error(
          `${relative(src, file)} imports ${match[1] ?? match[2]}, which is not a source file.`,
        );
      if (importedBy.has(target)) continue;
      importedBy.set(target, file);
      queue.push(target);
    }
  }
  const chain = (file: string): string => {
    const parent = importedBy.get(file);
    return `${parent ? `${chain(parent)} -> ` : ""}${relative(src, file)}`;
  };
  const engine = queue
    .filter((file) => relative(src, file).startsWith("core/") && !light.has(relative(src, file)))
    .map(chain);
  // Every `hook` call pays for what these load, so an engine module belongs behind `await import()`.
  expect(engine).toEqual([]);
});
