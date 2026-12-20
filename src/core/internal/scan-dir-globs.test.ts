import { normalizeScanDirs } from "unimport";
import { describe, expect, it } from "vite-plus/test";
import { scanDirGlobs } from "./scan-dir-globs.js";

describe("scanDirGlobs", () => {
  it("matches unimport's normalizeScanDirs globs", () => {
    const dirs = [
      "composables",
      "!composables/skip",
      "utils/*",
      "/abs/dir",
      "types/index.ts",
      "../up/dir",
    ];
    const cwd = "/project/root";
    expect(scanDirGlobs(dirs, cwd)).toEqual(
      normalizeScanDirs(dirs, { cwd }).map(({ glob }) => glob),
    );
  });
});
