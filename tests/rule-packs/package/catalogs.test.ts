import { readFileSync } from "node:fs";
import { join } from "pathe";
import { runViteDoctor } from "../../../src/doctor.js";
import { expect, test } from "vite-plus/test";
import { diagnose, withPackage } from "./fixture.js";

test("recommended checks default and named catalog entries in all dependency groups", async () => {
  const manifest = {
    private: true,
    dependencies: { a: "catalog:", b: "catalog:default" },
    devDependencies: { c: "catalog:tools", d: "catalog:missing" },
    optionalDependencies: { e: "catalog:tools" },
    peerDependencies: { f: "catalog:" },
  };
  const diagnostics = await diagnose(manifest, {
    "pnpm-workspace.yaml": "catalog: {a: ^1, b: ^2}\ncatalogs: {tools: {c: ^3}}\n",
  });
  expect(diagnostics.map((d) => d.code)).toEqual(["PKG0019", "PKG0019", "PKG0019"]);
  const text = JSON.stringify({ name: "example-library", ...manifest });
  expect(diagnostics.map((d) => text.slice(d.range!.start, d.range!.end)).sort()).toEqual([
    '"d":"catalog:missing"',
    '"e":"catalog:tools"',
    '"f":"catalog:"',
  ]);
  expect(await diagnose(manifest, {})).toEqual([]);
});

test("strict locates unused and repeated entries and respects private packages and overrides", async () => {
  const yaml = `packages: ["packages/*", "!packages/excluded"]
catalog:
  a: ^1
  b: ~2
  c: ^3
  "@org/d": ^4
catalogs:
  tools:
    a: ^1
    b: ^3
    e: ^5
overrides:
  "x>@org/d@>=2": "catalog:"
`;
  const manifest = {
    private: true,
    dependencies: { a: "catalog:", b: "catalog:default" },
    pnpm: { overrides: { c: "catalog:" } },
  };
  const files = {
    "pnpm-workspace.yaml": yaml,
    "packages/private/package.json": JSON.stringify({
      name: "private",
      private: true,
      devDependencies: { a: "catalog:tools", b: "catalog:tools" },
    }),
    "packages/excluded/package.json": JSON.stringify({ dependencies: { e: "catalog:tools" } }),
  };
  expect(await diagnose(manifest, files)).toEqual([]);
  const findings = await diagnose(manifest, files, { extends: ["package/strict"] });
  expect(
    findings
      .toSorted((a, b) => a.code.localeCompare(b.code))
      .map((d) => [d.code, yaml.slice(d.range!.start, d.range!.end)]),
  ).toEqual([
    ["PKG0020", "e: ^5"],
    ["PKG0021", "a: ^1"],
  ]);
  for (const d of findings) {
    expect(d.file).toMatch(/pnpm-workspace\.yaml$/);
    expect(d.evidence?.[0]).toMatchObject({ kind: "manifest", file: d.file, range: d.range });
    expect(d.fix).toBeUndefined();
  }
  expect(findings.find((d) => d.code === "PKG0021")?.range?.line).toBe(9);
});

test("member runs resolve parent catalogs without reporting siblings or workspace cleanup", async () => {
  await withPackage(
    {},
    {
      "pnpm-workspace.yaml":
        'packages: ["packages/*"]\ncatalogs: {default: {a: ^1, b: ^2}, ui: {b: ^2}}\noverrides: {x: "catalog:missing"}',
      "packages/app/package.json": JSON.stringify({
        dependencies: { a: "catalog:", missing: "catalog:ui" },
      }),
      "packages/other/package.json": JSON.stringify({ dependencies: { bad: "catalog:missing" } }),
    },
    async (root) => {
      const app = join(root, "packages/app");
      const result = await runViteDoctor({
        root: app,
        framework: "vite",
        cache: false,
        extends: ["package/strict"],
      });
      expect(result.diagnostics.filter((d) => d.ruleId.includes("catalog"))).toMatchObject([
        { code: "PKG0019", file: join(app, "package.json") },
      ]);
    },
  );
});

test("only the opt-in rule edits unambiguous semver matches and keeps manifest formatting", async () => {
  const yaml = `catalog: {a: ^1}
catalogs:
  ui: {a: ^1, b: ~2, c: ^3, d: ^4, named: ^2}
  tools: {c: ^3}
`;
  const manifest = {
    dependencies: {
      a: "catalog:default",
      c: "^3",
      d: "^5",
      linked: "workspace:*",
      local: "file:../path",
      alias: "npm:vue@3",
      named: "catalog:ui",
    },
    devDependencies: { b: "~2" },
    peerDependencies: { b: "~2" },
    optionalDependencies: { b: "~2" },
  };
  const text = JSON.stringify(manifest, null, 2);
  await withPackage({}, { "pnpm-workspace.yaml": yaml, "package.json": text }, async (root) => {
    const options = { root, framework: "vite" as const, cache: false, extends: ["package/strict"] };
    const rule = "package/prefer-named-catalogs";
    expect((await runViteDoctor(options)).diagnostics.some((d) => d.ruleId === rule)).toBe(false);
    const config = { rules: { [rule]: "warn" as const } };
    const before = await runViteDoctor({ ...options, config });
    expect(before.diagnostics.filter((d) => d.code === "PKG0022")).toHaveLength(4);
    const result = await runViteDoctor({ ...options, config, fix: true });
    expect(result.fixes).toEqual({ files: 1, edits: 2, skipped: 0 });
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe(
      text.replace("catalog:default", "catalog:ui").replace("~2", "catalog:ui"),
    );
    expect(readFileSync(join(root, "pnpm-workspace.yaml"), "utf8")).toBe(yaml);
    const remaining = result.diagnostics.filter((d) => d.code === "PKG0022");
    expect(remaining).toHaveLength(2);
    expect(remaining.every((d) => !d.fix)).toBe(true);
  });
});

test("nested default catalogs check only packages under entries", async () => {
  const yaml = "catalog: {entries: {vue: ^3, stale: ^1}, unused: prune}\n";
  const manifest = { private: true, dependencies: { vue: "catalog:" } };
  const files = { "pnpm-workspace.yaml": yaml };
  expect(await diagnose(manifest, files)).toEqual([]);
  const findings = await diagnose(manifest, files, { extends: ["package/strict"] });
  expect(findings.map((d) => [d.code, yaml.slice(d.range!.start, d.range!.end)])).toEqual([
    ["PKG0020", "stale: ^1"],
  ]);
});

test("flat catalogs allow packages named entries and unused", async () => {
  const manifest = { private: true, dependencies: { entries: "catalog:", unused: "catalog:" } };
  const files = { "pnpm-workspace.yaml": "catalog: {entries: ^1, unused: ^2}\n" };
  expect(await diagnose(manifest, files, { extends: ["package/strict"] })).toEqual([]);
});

test("strict counts catalog packages run by pnx in workspace scripts", async () => {
  const yaml = `packages: ["packages/*"]
catalog: {shx: ^0.4.0, stale: ^1}
catalogs:
  tools: {"@org/cli": ^2, shx: ^1}
`;
  const findings = await diagnose(
    {
      private: true,
      scripts: { clean: "pnx shx@catalog: rm -rf dist", info: "echo pnx stale@catalog:" },
    },
    {
      "pnpm-workspace.yaml": yaml,
      "packages/app/package.json": JSON.stringify({
        scripts: { build: 'pnpm build:app && pnpm dlx "@org/cli@catalog:tools" build' },
      }),
    },
    { extends: ["package/strict"] },
  );
  expect(findings.map((d) => [d.code, yaml.slice(d.range!.start, d.range!.end)])).toEqual([
    ["PKG0020", "stale: ^1"],
    ["PKG0020", "shx: ^1"],
  ]);
});

test("recommended locates broken catalog references in workspace overrides", async () => {
  const yaml = `catalog: {a: ^1}
catalogs: {tools: {"@org/cli": ^2}}
overrides:
  a: "catalog:"
  "parent>@org/cli@>=2": catalog:tools
  b: catalog:missing
  "parent>@org/other@^2": "catalog:tools"
  c: ^1
`;
  const findings = await diagnose({ private: true }, { "pnpm-workspace.yaml": yaml });
  expect(findings.map((d) => [d.code, yaml.slice(d.range!.start, d.range!.end)])).toEqual([
    ["PKG0019", "b: catalog:missing"],
    ["PKG0019", '"parent>@org/other@^2": "catalog:tools"'],
  ]);
  for (const d of findings) {
    expect(d.file).toMatch(/pnpm-workspace\.yaml$/);
    expect(d.evidence?.[0]).toMatchObject({ kind: "manifest", file: d.file, range: d.range });
  }
});

test("recommended validates pnpm.overrides only in the workspace root manifest", async () => {
  const selector = "parent@>=2>@org/cli@^1";
  const manifest = {
    private: true,
    pnpm: { overrides: { "parent>@org/ok@>=1": "catalog:", [selector]: "catalog:missing" } },
  };
  const findings = await diagnose(manifest, {
    "pnpm-workspace.yaml": 'packages: ["packages/*"]\ncatalog: {"@org/ok": ^1}\n',
    "packages/app/package.json": JSON.stringify({ pnpm: { overrides: { a: "catalog:" } } }),
  });
  const text = JSON.stringify({ name: "example-library", ...manifest });
  expect(findings.map((d) => [d.code, text.slice(d.range!.start, d.range!.end)])).toEqual([
    ["PKG0019", `"${selector}":"catalog:missing"`],
  ]);
  const [finding] = findings;
  expect(finding.file).toMatch(/package\.json$/);
  expect(finding.why).toContain('"@org/cli"');
  expect(finding.evidence?.[0]).toMatchObject({
    kind: "manifest",
    file: finding.file,
    range: finding.range,
  });
  expect(finding.fix).toBeUndefined();
});
