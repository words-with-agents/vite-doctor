import { join } from "pathe";
import { expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../../src/doctor.js";
import { diagnose, withPackage } from "./fixture.js";

const RULE = "package/no-shadowed-doctor-script";
const scripts = { doctor: "vite-doctor . --extends auto" };

async function shadowed(manifest: object, files: Record<string, string> = {}) {
  const diagnostics = await diagnose(manifest, files);
  return diagnostics.filter((diagnostic) => diagnostic.ruleId === RULE);
}

test("reports a doctor script in a pnpm project at the script, with the built-in it loses to", async () => {
  const manifest = { scripts };
  await withPackage(manifest, { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, async (root) => {
    const result = await runViteDoctor({
      root,
      framework: "vite",
      cache: false,
      extends: ["package/recommended"],
    });
    const diagnostics = result.diagnostics.filter((d) => d.ruleId === RULE);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic).toMatchObject({
      code: "PKG0010",
      file: join(root, "package.json"),
      confidence: "manifest-backed",
    });
    expect(diagnostic!.message).toContain("`pnpm doctor` runs pnpm's built-in");
    expect(diagnostic!.message).toContain("pnpm-lock.yaml");
    const text = JSON.stringify({ name: "example-library", ...manifest });
    expect(text.slice(diagnostic!.range!.start, diagnostic!.range!.end)).toBe(
      '"doctor":"vite-doctor . --extends auto"',
    );
  });
});

test.each([
  ["a pnpm lockfile", {}, { "pnpm-lock.yaml": "" }],
  ["a package-lock.json", {}, { "package-lock.json": "{}" }],
  ["a packageManager field", { packageManager: "pnpm@11.20.0" }, {}],
  ["an npm packageManager field", { packageManager: "npm@11.0.0" }, {}],
])("reports through %s", async (_name, extra, files) => {
  expect(await shadowed({ scripts, ...extra }, files)).toMatchObject([{ code: "PKG0010" }]);
});

test.each([
  ["a bun lockfile", {}, { "bun.lock": "" }],
  ["a binary bun lockfile", {}, { "bun.lockb": "" }],
  ["a yarn lockfile", {}, { "yarn.lock": "" }],
  ["a bun packageManager field", { packageManager: "bun@1.2.0" }, {}],
  [
    "a packageManager field over a pnpm lockfile",
    { packageManager: "bun@1.2.0" },
    { "pnpm-lock.yaml": "" },
  ],
  ["no declared package manager", {}, {}],
  ["lockfiles of two managers", {}, { "pnpm-lock.yaml": "", "package-lock.json": "{}" }],
  ["an unknown packageManager field", { packageManager: "vlt@1.0.0" }, { "pnpm-lock.yaml": "" }],
])("stays silent with %s", async (_name, extra, files) => {
  expect(await shadowed({ scripts, ...extra }, files)).toEqual([]);
});

test("stays silent when the script is named so no built-in shadows it", async () => {
  expect(
    await shadowed({ scripts: { "check:doctor": "vite-doctor ." } }, { "pnpm-lock.yaml": "" }),
  ).toEqual([]);
});

test("reports private packages and reads the root's package manager from a workspace package", async () => {
  await withPackage(
    { private: true, packageManager: "pnpm@11.20.0" },
    {
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/app/package.json": JSON.stringify({ name: "app", private: true, scripts }),
      "packages/lib/package.json": JSON.stringify({
        name: "lib",
        scripts: { doctor: "vite-doctor ." },
      }),
      "packages/other/package.json": JSON.stringify({ name: "other", scripts: { test: "vitest" } }),
    },
    async (root) => {
      const result = await runViteDoctor({
        root,
        framework: "vite",
        cache: false,
        extends: ["package/recommended"],
      });
      expect(
        result.diagnostics
          .filter((d) => d.ruleId === RULE)
          .map((d) => d.file)
          .sort((a, b) => a.localeCompare(b)),
      ).toEqual([join(root, "packages/app/package.json"), join(root, "packages/lib/package.json")]);
    },
  );
});
