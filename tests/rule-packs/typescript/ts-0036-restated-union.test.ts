import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.js";
import { noRestatedUnion } from "../../../src/rule-packs/typescript/index.js";

const roles = `export type Role = "admin" | "editor" | "viewer"`;

async function reports(files: Record<string, string>) {
  const result = await runProjectFixture({ files, rules: [noRestatedUnion], framework: "vite" });
  return result.diagnostics.filter((item) => item.code === "TS0036");
}

describe("TS0036", () => {
  test("reports a list that equals an exported union in another module", async () => {
    const [report, ...rest] = await reports({
      "src/roles.ts": roles,
      "src/menu.ts": `import type { Role } from "./roles"\nexport const options: string[] = ["viewer", "admin", "editor"]`,
    });
    expect(rest).toEqual([]);
    expect(report.file.endsWith("/src/menu.ts")).toBe(true);
    expect(report.confidence).toBe("heuristic-high");
    expect(report.severity).toBe("info");
    expect(report.message).toContain("`Role` in src/roles.ts");
    expect(report.related?.[0].file.endsWith("/src/roles.ts")).toBe(true);
  });

  test("is medium confidence when the list never imports the union", async () => {
    const [report] = await reports({
      "src/roles.ts": roles,
      "src/filters.ts": `export const filters = ["viewer", "admin", "editor"]`,
    });
    expect(report.confidence).toBe("heuristic-medium");
  });

  test("does not take an import of a same-named module elsewhere as a link", async () => {
    const [report] = await reports({
      "src/roles.ts": `export type Other = "x" | "y" | "z"`,
      "src/model/roles.ts": roles,
      "src/menu.ts": `import { Other } from "./roles"\n// import type { Role } from "./model/roles"\nexport const options = ["viewer", "admin", "editor"]`,
    });
    expect(report.confidence).toBe("heuristic-medium");
  });

  test("names the member a list that drifted lacks", async () => {
    const [report] = await reports({
      "src/roles.ts": `${roles} | "guest" | "owner"`,
      "src/menu.ts": `export const options = ["admin", "editor", "viewer", "guest"]`,
    });
    expect(report.message).toContain('lacks "owner"');
    expect(report.confidence).toBe("heuristic-medium");
  });

  test("derives from an enum, an as const object and an as const tuple", async () => {
    const found = await reports({
      "src/sources.ts": [
        `export enum Status { A = "a", B = "b", C = "c" }`,
        `export const table = { x: 1, "y-z": 2, w: 3 } as const`,
        `export const levels = ["low", "mid", "high"] as const`,
      ].join("\n"),
      "src/lists.ts": [
        `export const a = ["c", "a", "b"]`,
        `export const b = ["x", "y-z", "w"]`,
        `export const c = ["low", "mid", "high"]`,
      ].join("\n"),
    });
    expect(found.map((item) => item.message.match(/`(\w+)` in/)?.[1])).toEqual([
      "Status",
      "table",
      "levels",
    ]);
    expect(found[0].suggestion).toContain("Object.values(Status)");
    expect(found[1].suggestion).toContain("Object.keys(table) as (keyof typeof table)[]");
  });

  test("names every source when two match and drops to medium confidence", async () => {
    const [report] = await reports({
      "src/a.ts": `export type A = "p" | "q" | "r"`,
      "src/b.ts": `export enum B { P = "p", Q = "q", R = "r" }`,
      "src/use.ts": `export const list = ["p", "q", "r"]`,
    });
    expect(report.message).toContain("`A`");
    expect(report.message).toContain("`B`");
    expect(report.confidence).toBe("heuristic-medium");
  });

  test("still reports a list typed against the union and skips the satisfies hint", async () => {
    const [report] = await reports({
      "src/roles.ts": roles,
      "src/menu.ts": `import type { Role } from "./roles"\nexport const options: Role[] = ["admin", "editor", "viewer"]`,
    });
    expect(report.suggestion).not.toContain("satisfies");
  });

  test.each([
    ["a list under three members", { "src/menu.ts": `export const x = ["admin", "editor"]` }],
    [
      "a list with one non-literal member",
      { "src/menu.ts": `const k = "viewer"; export const x = ["admin", "editor", k]` },
    ],
    [
      "an as const tuple, which is a source itself",
      { "src/menu.ts": `export const x = ["admin", "editor", "viewer"] as const` },
    ],
    [
      "a const enum, which Object.values rejects",
      {
        "src/roles.ts": `export const enum Mode { A = "a", B = "b", C = "c" }`,
        "src/menu.ts": `export const x = ["a", "b", "c"]`,
      },
    ],
    [
      "an enum merged with a namespace",
      {
        "src/roles.ts": `export enum Mode { A = "a", B = "b", C = "c" }\nexport namespace Mode { export const extra = 1 }`,
        "src/menu.ts": `export const x = ["a", "b", "c"]`,
      },
    ],
    ["a <const> tuple", { "src/menu.ts": `export const x = <const>["admin", "editor", "viewer"]` }],
    [
      "a parenthesized as const tuple",
      {
        "src/menu.ts": `export const x = (["admin", "editor", "viewer"]) as const`,
      },
    ],
    [
      "a list that repeats a member",
      {
        "src/menu.ts": `export const x = ["admin", "editor", "viewer", "admin"]`,
      },
    ],
    [
      "a typed list that omits a member on purpose",
      {
        "src/roles.ts": `${roles} | "guest" | "owner"`,
        "src/menu.ts": `export const x: Exclude<Role, "owner">[] = ["admin", "editor", "viewer", "guest"]`,
      },
    ],
    [
      "a list missing one member of a four-member union, a likely subset",
      {
        "src/roles.ts": `${roles} | "guest"`,
        "src/menu.ts": `export const x = ["admin", "editor", "viewer"]`,
      },
    ],
    [
      "a list that differs by two members",
      { "src/menu.ts": `export const x = ["admin", "editor", "other"]` },
    ],
    [
      "a union that is not exported",
      {
        "src/roles.ts": `type Role = "admin" | "editor" | "viewer"; export type R = Role`,
        "src/menu.ts": `export const x = ["admin", "editor", "viewer"]`,
      },
    ],
    [
      "a generated file",
      { "src/menu.generated.ts": `export const x = ["admin", "editor", "viewer"]` },
    ],
  ])("stays silent on %s", async (_name, extra) => {
    expect(await reports({ "src/roles.ts": roles, ...extra })).toEqual([]);
  });
});

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));

test.skipIf(!existsSync(cli))(
  "fixture app: the built CLI reports restated lists under the strict preset",
  () => {
    const root = fileURLToPath(new URL("../../fixtures/apps/ts-restated-union", import.meta.url));
    const run = spawnSync(
      process.execPath,
      [cli, root, "--strict", "--format", "json", "--no-cache"],
      { encoding: "utf8", env: { ...process.env, VITE_DOCTOR_SERVER: "0" } },
    );
    if (run.error) throw run.error;
    const report = JSON.parse(run.stdout) as {
      diagnostics: Array<{ code: string; message: string }>;
    };
    const found = report.diagnostics.filter((item) => item.code === "TS0036");
    expect(
      found
        .map((item) => item.message.match(/`(\w+)` in/)?.[1])
        .toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(["Role", "routes", "Status"]);
  },
  60_000,
);
