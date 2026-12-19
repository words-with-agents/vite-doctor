import { mkdirSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "pathe";

const typescript = dirname(createRequire(import.meta.url).resolve("typescript/package.json"));

/** Install `typescript` in a fixture project, as a real project with a tsconfig has. */
export function installProjectTypeScript(root: string): void {
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(typescript, join(root, "node_modules/typescript"), "dir");
}
