import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "pathe";
import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.js";
import { runViteDoctor } from "../../../src/doctor.js";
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
      "src/menu.ts": `import type { Role } from "./roles"\nexport const options: Role[] = ["viewer", "admin", "editor"]`,
    });
    expect(rest).toEqual([]);
    expect(report.file.endsWith("/src/menu.ts")).toBe(true);
    expect(report.confidence).toBe("heuristic-medium");
    expect(report.severity).toBe("info");
    expect(report.message).toContain("`Role` in src/roles.ts");
    expect(report.related?.[0].file.endsWith("/src/roles.ts")).toBe(true);
  });

  test("names matching declarations in file order, not import order", async () => {
    const [report, ...rest] = await reports({
      "src/a.ts": `export type Alpha = "admin" | "editor" | "viewer"`,
      "src/menu.ts": `import type { Zeta } from "./z"\nimport type { Alpha } from "./a"\nexport type Role = "admin" | "editor" | "viewer"\nexport const roles = ["admin", "editor", "viewer"]`,
      "src/z.ts": `export type Zeta = "admin" | "editor" | "viewer"`,
    });
    expect(rest).toEqual([]);
    const names = ["Alpha", "Role", "Zeta"];
    expect([...report.message.matchAll(/union type `(\w+)`/g)].map((match) => match[1])).toEqual(
      names,
    );
    expect(report.related?.map((item) => item.message)).toEqual(
      names.map((name) => `Declares ${name}`),
    );
  });

  test("does not report unrelated filters that happen to match a union", async () => {
    expect(
      await reports({
        "src/shipping.ts": `export type ShippingState = "pending" | "approved" | "rejected"`,
        "src/filters.ts": `export const moderationFilters = ["pending", "approved", "rejected"]`,
      }),
    ).toEqual([]);
  });

  test("requires a link to the declaration, not just its module", async () => {
    expect(
      await reports({
        "src/roles.ts": `${roles}\nexport const unrelated = 1`,
        "src/menu.ts": `import { unrelated } from "./roles"\nexport const options = ["viewer", "admin", "editor"]`,
      }),
    ).toEqual([]);
  });

  test("reports a same-file list with a matching name or element type", async () => {
    const found = await reports({
      "src/roles.ts": `${roles}\nexport const roleOptions = ["admin", "editor", "viewer"]\nexport const options = (["admin", "editor", "viewer"]) satisfies readonly Role[]\nexport const unrelated = ["admin", "editor", "viewer"]`,
    });
    expect(found).toHaveLength(2);
    expect(found.every((report) => report.message.includes("`Role`"))).toBe(true);
  });

  test("does not take an import of a same-named module elsewhere as a link", async () => {
    expect(
      await reports({
        "src/roles.ts": `export type Other = "x" | "y" | "z"`,
        "src/model/roles.ts": roles,
        "src/menu.ts": `import { Other } from "./roles"\n// import type { Role } from "./model/roles"\nexport const options = ["viewer", "admin", "editor"]`,
      }),
    ).toEqual([]);
  });

  test("links a named import through a directory index without raising confidence", async () => {
    const [report] = await reports({
      "src/states/index.ts": roles,
      "src/menu.ts": `import type { Role as MenuRole } from "./states"\nexport const options: MenuRole[] = ["viewer", "admin", "editor"]`,
    });
    expect(report.confidence).toBe("heuristic-medium");
    expect(report.related?.[0].file).toMatch(/\/src\/states\/index\.ts$/);
  });

  test("does not confuse different extensions when TypeScript resolves an import", async () => {
    expect(
      await reports({
        "src/roles.mts": `export type Role = "draft" | "published" | "archived"`,
        "src/roles.ts": roles,
        "src/menu.ts": `import type { Role } from "./roles.mjs"\nexport const options = ["viewer", "admin", "editor"]`,
      }),
    ).toEqual([]);
  });

  test("uses a satisfies-wrapped const tuple as a source", async () => {
    const found = await reports({
      "src/roles.ts": `${roles}\nexport const roleOptions = ((<const>["admin", "editor", "viewer"]) satisfies readonly Role[])`,
      "src/menu.ts": `import { roleOptions } from "./roles"\nexport const options = ["viewer", "admin", "editor"]`,
    });
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain("`as const` tuple `roleOptions`");
    expect(found[0].suggestion).toContain("[...roleOptions]");
    expect(found[0].suggestion).toContain("independent mutable array");
  });

  test("names the member a list that drifted lacks", async () => {
    const [report] = await reports({
      "src/roles.ts": `${roles} | "guest" | "owner"`,
      "src/menu.ts": `import type { Role } from "./roles"\nexport const roleOptions = ["admin", "editor", "viewer", "guest"]`,
    });
    expect(report.message).toContain('lacks "owner"');
    expect(report.message).toContain("If the omission is deliberate");
    expect(report.confidence).toBe("heuristic-medium");
  });

  test("does not report drift for an unrelated list in a file that imports the union", async () => {
    expect(
      await reports({
        "src/roles.ts": `${roles} | "guest" | "owner"`,
        "src/menu.ts": `import type { Role } from "./roles"\nexport const options = ["admin", "editor", "viewer", "guest"]`,
      }),
    ).toEqual([]);
  });

  test("does not report a list that is one branch of a conditional", async () => {
    expect(
      await reports({
        "src/roles.ts": roles,
        "src/menu.ts": `import type { Role } from "./roles"\nexport const pick = (share: boolean) => (share ? ["admin", "editor", "viewer"] : ["admin"]) satisfies Role[]`,
      }),
    ).toEqual([]);
  });

  test("skips test files", async () => {
    expect(
      await reports({
        "src/roles.ts": roles,
        "src/menu.test.ts": `import type { Role } from "./roles"\nexport const roleOptions = ["admin", "editor", "viewer"]`,
        "src/__tests__/menu.ts": `import type { Role } from "./../roles"\nexport const roleOptions = ["admin", "editor", "viewer"]`,
      }),
    ).toEqual([]);
  });

  test("derives from an enum, an as const object and an as const tuple", async () => {
    const found = await reports({
      "src/sources.ts": [
        `export enum Status { A = "a", B = "b", C = "c" }`,
        `export const table = { x: 1, "y-z": 2, w: 3 } as const`,
        `export const levels = ["low", "mid", "high"] as const`,
      ].join("\n"),
      "src/lists.ts": [
        `import { Status, table, levels } from "./sources"`,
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
      "src/use.ts": `import type { A } from "./a"\nimport { B } from "./b"\nexport const list = ["p", "q", "r"]`,
    });
    expect(report.message).toContain("`A`");
    expect(report.message).toContain("`B`");
    expect(report.confidence).toBe("heuristic-medium");
  });

  test.each([
    [
      "a list under three members",
      {
        "src/menu.ts": `import type { Role } from "./roles"\nexport const x = ["admin", "editor"]`,
      },
    ],
    [
      "a list with one non-literal member",
      {
        "src/menu.ts": `import type { Role } from "./roles"\nconst k = "viewer"; export const x = ["admin", "editor", k]`,
      },
    ],
    [
      "an as const tuple, which is a source itself",
      {
        "src/menu.ts": `import type { Role } from "./roles"\nexport const x = ["admin", "editor", "viewer"] as const`,
      },
    ],
    [
      "a const enum, which Object.values rejects",
      {
        "src/roles.ts": `export const enum Mode { A = "a", B = "b", C = "c" }`,
        "src/menu.ts": `import { Mode } from "./roles"\nexport const x = ["a", "b", "c"]`,
      },
    ],
    [
      "an enum merged with a namespace",
      {
        "src/roles.ts": `export enum Mode { A = "a", B = "b", C = "c" }\nexport namespace Mode { export const extra = 1 }`,
        "src/menu.ts": `import { Mode } from "./roles"\nexport const x = ["a", "b", "c"]`,
      },
    ],
    [
      "a <const> tuple",
      {
        "src/menu.ts": `import type { Role } from "./roles"\nexport const x = <const>["admin", "editor", "viewer"]`,
      },
    ],
    [
      "a parenthesized as const tuple",
      {
        "src/menu.ts": `import type { Role } from "./roles"\nexport const x = (["admin", "editor", "viewer"]) as const`,
      },
    ],
    [
      "a list that repeats a member",
      {
        "src/menu.ts": `import type { Role } from "./roles"\nexport const x = ["admin", "editor", "viewer", "admin"]`,
      },
    ],
    [
      "a typed list that omits a member on purpose",
      {
        "src/roles.ts": `${roles} | "guest" | "owner"`,
        "src/menu.ts": `import type { Role } from "./roles"\nexport const x: Exclude<Role, "owner">[] = ["admin", "editor", "viewer", "guest"]`,
      },
    ],
    [
      "a parenthesized satisfies expression that specifies a subset",
      {
        "src/roles.ts": `${roles} | "guest" | "owner"`,
        "src/menu.ts": `import type { Role } from "./roles"\nexport const x = ((["admin", "editor", "viewer", "guest"]) satisfies Exclude<Role, "owner">[])`,
      },
    ],
    [
      "a list missing one member of a four-member union, a likely subset",
      {
        "src/roles.ts": `${roles} | "guest"`,
        "src/menu.ts": `import type { Role } from "./roles"\nexport const x = ["admin", "editor", "viewer"]`,
      },
    ],
    [
      "a list that differs by two members",
      {
        "src/menu.ts": `import type { Role } from "./roles"\nexport const x = ["admin", "editor", "other"]`,
      },
    ],
    [
      "a union that is not exported",
      {
        "src/roles.ts": `type Role = "admin" | "editor" | "viewer"; export type R = Role`,
        "src/menu.ts": `import type { R } from "./roles"\nexport const x: R[] = ["admin", "editor", "viewer"]`,
      },
    ],
    [
      "a generated file",
      {
        "src/menu.generated.ts": `import type { Role } from "./roles"\nexport const x = ["admin", "editor", "viewer"]`,
      },
    ],
  ])("stays silent on %s", async (_name, extra) => {
    expect(await reports({ "src/roles.ts": roles, ...extra })).toEqual([]);
  });
});

describe("TS0036 in a scoped run", () => {
  const files = {
    "package.json": JSON.stringify({
      type: "module",
      devDependencies: { vite: "^7.0.0", typescript: "^5.9.0" },
    }),
    "src/a.ts": `export type Alpha = "admin" | "editor" | "viewer"`,
    "src/menu.ts": `import type { Zeta } from "./z"\nimport type { Alpha } from "./a"\nexport const options = ["admin", "editor", "viewer"]`,
    "src/other.ts": `import type { Alpha } from "./a"\nexport const alphas = ["admin", "editor", "viewer"]`,
    // The exact match in z.ts decides that this list did not drift from Wide.
    "src/drift.ts": `import type { Wide } from "./wide"\nimport type { Five } from "./z"\nexport const wide = ["a", "b", "c", "d", "e"]`,
    "src/wide.ts": `export type Wide = "a" | "b" | "c" | "d" | "e" | "f"`,
    "src/z.ts": `export type Zeta = "admin" | "editor" | "viewer"\nexport type Five = "a" | "b" | "c" | "d" | "e"`,
    "src/barrel.ts": `export type { Alpha } from "./a"`,
    "src/suppressed.ts": `import type { Alpha } from "./a"\n// doctor-disable-next-line typescript/evidence/no-restated-union -- fixed by the API\nexport const alphas = ["admin", "editor", "viewer"]`,
    "src/unrelated.ts": `export const unrelated = 1`,
  };

  test.each([
    { affected: ["src/a.ts"], lists: ["menu", "other"], suppressed: ["suppressed"] },
    { affected: ["src/menu.ts"], lists: ["menu"], suppressed: [] },
    { affected: ["src/z.ts"], lists: ["drift", "menu"], suppressed: [] },
    { affected: ["src/wide.ts"], lists: [], suppressed: [] },
    { affected: ["src/drift.ts", "src/other.ts"], lists: ["drift", "other"], suppressed: [] },
    { affected: ["src/suppressed.ts"], lists: [], suppressed: ["suppressed"] },
    { affected: ["src/barrel.ts", "src/unrelated.ts"], lists: [], suppressed: [] },
    { affected: [], lists: [], suppressed: [] },
  ])(
    "keeps the full run's findings that touch $affected",
    async ({ affected, lists, suppressed }) => {
      const root = mkdtempSync(join(tmpdir(), "doctor-restated-union-"));
      try {
        for (const [path, text] of Object.entries(files)) {
          mkdirSync(dirname(join(root, path)), { recursive: true });
          writeFileSync(join(root, path), text);
        }
        const options = {
          root,
          extends: "strict" as const,
          rules: "typescript/evidence/no-restated-union",
          cache: false,
        };
        const full = await runViteDoctor(options);
        const scoped = await runViteDoctor({ ...options, affectedFiles: affected });
        const touched = new Set(affected.map((file) => join(root, file)));
        for (const [key, names] of [
          ["diagnostics", lists],
          ["suppressedDiagnostics", suppressed],
        ] as const) {
          expect(JSON.stringify(scoped[key])).toEqual(
            JSON.stringify(
              full[key]?.filter((item) =>
                [item, ...(item.related ?? [])].some(({ file }) => touched.has(file)),
              ),
            ),
          );
          expect(scoped[key]?.map(({ file }) => file).toSorted()).toEqual(
            names.map((name) => join(root, `src/${name}.ts`)),
          );
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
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
