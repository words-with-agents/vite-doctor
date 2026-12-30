import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { matchesGlob } from "node:path";
import { join } from "pathe";
import { afterEach, expect, test } from "vite-plus/test";
import { declaredWorkspacePackages } from "../../src/core/internal/workspace-packages.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PACKAGES = ["packages/a", "packages/a.b", "packages/a/nested", "packages/@s/b", "apps/web"];

async function excludedBy(...patterns: string[]): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), "vite-doctor-exclusions-"));
  roots.push(root);
  const workspaces = ["packages/**", "apps/*", ...patterns.map((pattern) => `!${pattern}`)];
  writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces }));
  for (const path of PACKAGES) {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, "package.json"), "{}");
  }
  const kept = (await declaredWorkspacePackages(root)).map((item) => item.root);
  return PACKAGES.filter((path) => !kept.includes(path));
}

test.each([
  [["packages/a"], ["packages/a"]],
  [["packages/a", "PACKAGES/A"], ["packages/a"]],
  [["PACKAGES/A", "packages/a"], ["packages/a"]],
  [["packages/a.b"], ["packages/a.b"]],
  [["packages/@s/b"], ["packages/@s/b"]],
  [["packages"], []],
  [["packages/missing"], []],
  [["packages/a*"], ["packages/a", "packages/a.b"]],
  [["packages/{a,a.b}"], ["packages/a", "packages/a.b"]],
  [["./packages/a"], []],
  [
    ["apps/web", "packages/missing", "packages/a/**"],
    ["packages/a/nested", "apps/web"],
  ],
])("excluding %j drops %j", async (patterns, expected) => {
  expect(await excludedBy(...patterns)).toEqual(expected);
});

test("matches the case of a plain exclusion the way the platform does", async () => {
  const ignoresCase = matchesGlob("packages/a", "PACKAGES/A");
  expect(await excludedBy("PACKAGES/A")).toEqual(ignoresCase ? ["packages/a"] : []);
});
