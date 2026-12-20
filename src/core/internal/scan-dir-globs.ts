import { basename, dirname, join, resolve } from "pathe";

// Same globs as `normalizeScanDirs` from unimport, kept here so the rules do not load unimport.
export function scanDirGlobs(dirs: string[], cwd: string) {
  return dirs.flatMap((dir) => {
    const negate = dir.startsWith("!");
    const glob = `${negate ? "!" : ""}${resolve(cwd, negate ? dir.slice(1) : dir)}`;
    if (/\.\w+$/.test(glob)) return [glob];
    return [
      glob,
      join(basename(glob) === "*" ? dirname(glob) : glob, "*.{mts,cts,ts,tsx,mjs,cjs,js,jsx}"),
    ];
  });
}
