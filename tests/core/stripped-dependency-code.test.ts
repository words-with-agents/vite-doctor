import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

// tsdown.config.ts replaces unimport's acorn detector with a stub that throws. Doctor may only
// use the scanners, so a source file that calls the detectors needs that stub removed first.
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.[cm]?tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("bundled dependency code", () => {
  it("never calls unimport's import detectors", () => {
    const callers = sourceFiles(join(import.meta.dirname, "../../src")).filter((file) =>
      /\b(?:injectImports|detectImports|injectImportsSync)\b/.test(readFileSync(file, "utf8")),
    );
    expect(callers).toEqual([]);
  });
});
