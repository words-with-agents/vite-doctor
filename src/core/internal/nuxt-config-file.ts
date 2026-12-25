import { existsSync, readFileSync } from "node:fs";
import { join } from "pathe";

export interface NuxtConfigSource {
  file: string;
  text: string;
}

export function findNuxtConfig(root: string): NuxtConfigSource | null {
  for (const extension of ["ts", "mts", "js", "mjs", "cjs", "cts"]) {
    const file = join(root, `nuxt.config.${extension}`);
    if (!existsSync(file)) continue;
    try {
      return { file, text: readFileSync(file, "utf8") };
    } catch {
      return null;
    }
  }
  return null;
}
