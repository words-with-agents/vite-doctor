import { isAbsolute, relative } from "pathe";
import type { RuleContext } from "./primitives.js";

/** Formats a file path relative to the project root, as diagnostics print it. */
export function projectRelative(ctx: RuleContext): (file: string) => string {
  return (file) => relative(ctx.project.root, file);
}

/** Whether `path` is `dir` or a path inside it. */
export function isInside(path: string, dir: string): boolean {
  const file = foldDriveLetter(path);
  const base = foldDriveLetter(dir);
  return file === base || file.startsWith(`${base}/`);
}

/** Lowercases a leading Windows drive letter (`C:/` or `C:`) so `C:/x` and `c:/x` match; the rest stays case-sensitive. */
function foldDriveLetter(path: string): string {
  return path.replace(/^[A-Za-z]:(?=\/|$)/, (drive) => drive.toLowerCase());
}

/** Whether `file` is `dir` or inside it, resolving separators and `..`. */
export function isInsideOrSame(file: string, dir: string): boolean {
  if (isPlainPath(file) && isPlainPath(dir))
    return file.startsWith(dir) && (file.length === dir.length || file[dir.length] === "/");
  const path = relative(dir, file);
  return path !== ".." && !path.startsWith("../") && !isAbsolute(path);
}

/** Whether `path` is absolute with nothing for `relative` to resolve, so its text can be compared as is. */
function isPlainPath(path: string): boolean {
  return path.startsWith("/") && !/[\\:]|\/\.{0,2}(?:\/|$)/.test(path);
}

/** Like `isInsideOrSame`, but `dir` itself does not count. */
export function isStrictlyInside(file: string, dir: string): boolean {
  const path = relative(dir, file);
  return path !== "" && !path.startsWith("../") && path !== ".." && !isAbsolute(path);
}

/** `path` with Windows separators turned into `/`. */
export function toPosixPath(path: string): string {
  return path.replace(/\\/g, "/");
}
