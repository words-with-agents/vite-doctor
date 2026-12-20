import { mkdirSync, copyFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "pathe";

const typescript = createRequire(import.meta.url).resolve("typescript/package.json");

/** Install `typescript` in a fixture project, as a real project with a tsconfig has. */
export function installProjectTypeScript(root: string): void {
  const directory = join(root, "node_modules/typescript");
  mkdirSync(directory, { recursive: true });
  copyFileSync(typescript, join(directory, "package.json"));
}
