import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliDecompressSync } from "node:zlib";

export function load(url) {
  const path = fileURLToPath(url) + ".br";
  const target = pathToFileURL(path).href;
  // Keep the original module directory for relative imports and worker URLs.
  const hook = registerHooks({
    load(id, context, next) {
      if (id !== target) return next(id, context);
      return {
        format: "module",
        shortCircuit: true,
        source: brotliDecompressSync(readFileSync(path)),
      };
    },
  });
  try {
    return createRequire(url)(path);
  } finally {
    hook.deregister();
  }
}
