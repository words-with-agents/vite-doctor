import { expect, test } from "vite-plus/test";
import { isInside, isInsideOrSame } from "../../src/core/project-paths.ts";

test("isInside treats Windows paths that differ only in drive-letter case as the same drive", () => {
  expect(isInside("C:/repo/src/a.ts", "c:/repo")).toBe(true);
  expect(isInside("c:/repo/src/a.ts", "C:/repo")).toBe(true);
  expect(isInside("c:/repo", "C:/repo")).toBe(true);
});

test("isInside keeps different drives apart", () => {
  expect(isInside("D:/repo/a.ts", "C:/repo")).toBe(false);
  expect(isInside("d:/repo/a.ts", "C:/repo")).toBe(false);
});

test("isInside does not fold case in the rest of the path or in POSIX segments", () => {
  expect(isInside("C:/Repo/a.ts", "c:/repo")).toBe(false);
  expect(isInside("/repo/server/d:/handler.ts", "/repo/server/D:")).toBe(false);
  expect(isInside("/repo/server/d:/handler.ts", "/repo/server")).toBe(true);
  expect(isInside("/repo/server/d:/handler.ts", "/repo/server/d:")).toBe(true);
  expect(isInside("D:/handler.ts", "/repo")).toBe(false);
});

test("isInside rejects prefix siblings", () => {
  expect(isInside("/a/bc", "/a/b")).toBe(false);
  expect(isInside("/a/b/c", "/a/b")).toBe(true);
  expect(isInside("/a/b", "/a/b")).toBe(true);
});

test.each([
  ["/a/b", "/a/b", true],
  ["/a/b/c", "/a/b", true],
  ["/a/b/..c", "/a/b", true],
  ["/a/C:/b", "/a", false],
  ["/a/bc", "/a/b", false],
  ["/a", "/a/b", false],
  ["/a/b", "/", true],
  ["/a/b/", "/a/b", true],
  ["/a/b", "/a/b/", true],
  ["/a//b/./c", "/a/b", true],
  ["/a/b/../c", "/a/b", false],
  ["/a/x/../b/c", "/a/b", true],
  ["C:\\a\\b", "C:/a", true],
])("isInsideOrSame(%j, %j) is %j", (file, dir, inside) => {
  expect(isInsideOrSame(file, dir)).toBe(inside);
});
