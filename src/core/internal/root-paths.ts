import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "pathe";

export function projectRootPaths(input: string) {
  const alias = resolve(input);
  const root = existsSync(alias) ? resolve(realpathSync(alias)) : alias;
  return {
    root,
    resolvePath: (file: string): string => {
      const path = resolve(root, file);
      if (alias === root) return path;
      const suffix = relative(alias, path);
      return suffix === ".." || suffix.startsWith("../") || isAbsolute(suffix)
        ? path
        : resolve(root, suffix);
    },
  };
}
