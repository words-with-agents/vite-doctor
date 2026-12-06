import { dirname, resolve } from "pathe";
import { describe, expect, test } from "vite-plus/test";
import { defineDoctorExtension, reportStatus } from "../../../src/core/index.ts";
import {
  hostImportResolvers,
  type HostImportResolver,
} from "../../../src/core/internal/host-imports.ts";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { noIdentityHelperAssertion } from "../../../src/rule-packs/typescript/index.ts";

const identityHelper = `/** Marks an intentional structural boundary that TypeScript cannot express. */
export function asUnknownBoundary(value: unknown): unknown {
  return value
}
`;

function fixture(files: Record<string, string>, resolveImport?: HostImportResolver) {
  const evidence = {};
  if (resolveImport) hostImportResolvers.set(evidence, resolveImport);
  return runProjectFixture({
    framework: "vite",
    rules: [noIdentityHelperAssertion],
    files,
    extensions: resolveImport && [
      defineDoctorExtension({
        name: "identity-helper-test-host",
        setup(api) {
          api.registerRuntimeEvidenceContributor({ name: "vite", contribute: () => evidence });
        },
      }),
    ],
  });
}

function hostImports(targets: Record<string, string>): HostImportResolver {
  return async (source, importer) => {
    const target = targets[source];
    return target ? resolve(dirname(importer), target) : undefined;
  };
}

async function run(files: Record<string, string>, resolveImport?: HostImportResolver) {
  return (await fixture(files, resolveImport)).diagnostics.map(({ code, file, range }) => [
    code,
    file.replace(/^.*?(?=src\/)/, ""),
    range?.line,
  ]);
}

describe("TS0021", () => {
  test.each(["export const n = 1", `import { widen } from './example'; widen(1) as number`])(
    "does not require a Nuxt auto-import manifest: %s",
    async (source) => {
      const result = await runProjectFixture({
        framework: "nuxt",
        rules: [noIdentityHelperAssertion],
        run: { rules: noIdentityHelperAssertion.meta.id },
        files: {
          "app/utils/example.ts": "export const widen = (value: unknown) => value",
          "app/utils/use.ts": source,
        },
      });
      expect(result.diagnostics).toEqual([]);
      expect(reportStatus(result)).toBe("clean");
    },
  );

  test("does not mistake the graph candidate for a host-remapped import", async () => {
    const files = {
      "src/helper.ts": identityHelper,
      "src/client.ts": `export const asUnknownBoundary = (value: string) => value.toUpperCase()`,
      "src/use.ts": `import { asUnknownBoundary } from './helper';\nasUnknownBoundary('abc') as string`,
    };
    expect(await run(files, hostImports({ "./helper": "./client.ts" }))).toEqual([]);
    expect(await run(files, hostImports({}))).toEqual([]);
    expect(await run(files)).toEqual([]);
  });

  test("follows a default import when the host confirms a workspace target", async () => {
    expect(
      await run(
        {
          "packages/runtime/index.ts": `export default (value: unknown) => value`,
          "src/use.ts": `import widen from '@acme/runtime';\nwiden('abc') as string`,
        },
        hostImports({ "@acme/runtime": "../packages/runtime/index.ts" }),
      ),
    ).toEqual([["TS0021", "src/use.ts", 2]]);
  });

  test("vite-hub/vitehub agent finish-delivery.ts:314 through runtime-type.ts:27", async () => {
    expect(
      await run(
        {
          "src/internal/runtime-type.ts": identityHelper,
          "src/invocation/finish-delivery.ts": `import { asUnknownBoundary } from "../internal/runtime-type.js"
type AgentFinishExtensions = { get(): undefined }
export function finish() {
  return {
    extensions: asUnknownBoundary({ get: () => undefined }) as AgentFinishExtensions,
  }
}`,
        },
        hostImports({ "../internal/runtime-type.js": "../internal/runtime-type.ts" }),
      ),
    ).toEqual([["TS0021", "src/invocation/finish-delivery.ts", 5]]);
  });

  test("names the helper, where it lives and what it widens to", async () => {
    const result = await fixture(
      {
        "src/internal/runtime-type.ts": identityHelper,
        "src/use.ts": `import { asUnknownBoundary } from "./internal/runtime-type"
export const user = asUnknownBoundary(input()) as { id: string }
declare function input(): object`,
      },
      hostImports({ "./internal/runtime-type": "./internal/runtime-type.ts" }),
    );
    expect(result.diagnostics.map(({ why }) => why)).toEqual([
      expect.stringContaining(
        "`asUnknownBoundary` (declared in src/internal/runtime-type.ts) returns its argument unchanged as `unknown`",
      ),
    ]);
  });

  test.each([
    ["a local function", `function widen(value: unknown): unknown { return value }`],
    ["a local arrow", `const widen = (value: unknown): unknown => value`],
    [
      "a local arrow with a block body",
      `const widen = (value: unknown): unknown => { return (value) }`,
    ],
    ["a function expression", `const widen = function (value: any): any { return value }`],
    ["a parameter typed unknown with no return type", `const widen = (value: unknown) => value`],
    [
      "a return assertion with a broad return annotation",
      `const widen = (value: object): unknown => value as unknown`,
    ],
  ])("reports %s", async (_, helper) => {
    expect(
      await run({
        "src/use.ts": `${helper}
type User = { id: string }
export const user = widen({ id: 1 }) as User
export const alsoUser = <User>widen({ id: 1 })`,
      }),
    ).toEqual([
      ["TS0021", "src/use.ts", 3],
      ["TS0021", "src/use.ts", 4],
    ]);
  });

  test.each([
    ["a named re-export", `export { asUnknownBoundary } from "./runtime-type.js"`],
    ["a renamed re-export", `export { asUnknownBoundary as boundary } from "./runtime-type.js"`],
    ["a star re-export", `export * from "./runtime-type.js"`],
    [
      "an export of an imported function",
      `import { asUnknownBoundary } from "./runtime-type.js"\nexport { asUnknownBoundary as boundary }`,
    ],
  ])("follows %s", async (_, barrel) => {
    const name = barrel.includes("as boundary") ? "boundary" : "asUnknownBoundary";
    expect(
      await run(
        {
          "src/runtime-type.ts": identityHelper,
          "src/barrel.ts": barrel,
          "src/use.ts": `import { ${name} } from "./barrel"
type User = { id: string }
export const user = ${name}({}) as User`,
        },
        hostImports({ "./barrel": "./barrel.ts", "./runtime-type.js": "./runtime-type.ts" }),
      ),
    ).toEqual([["TS0021", "src/use.ts", 3]]);
  });

  test("stays silent without host evidence for package and missing imports", async () => {
    expect(
      await run({
        "package.json": JSON.stringify({ name: "app", workspaces: ["packages/*"] }),
        "packages/runtime/package.json": JSON.stringify({
          name: "@acme/runtime",
          exports: { ".": "./src/index.ts" },
        }),
        "packages/runtime/src/index.ts": `export default function boundary(value: unknown): unknown { return value }`,
        "src/workspace.ts": `import boundary from "@acme/runtime"
type User = { id: string }
export const user = boundary({}) as User`,
        "node_modules/@acme/runtime/package.json": JSON.stringify({
          name: "@acme/runtime",
          exports: { ".": "./src/index.ts" },
        }),
        "node_modules/@acme/runtime/src/index.ts": `export default function boundary(value: unknown): unknown { return value }`,
        "src/use.ts": `import boundary from "@acme/runtime"
import { missing } from "./missing"
type User = { id: string }
export const user = boundary({}) as User
export const other = missing({}) as User`,
      }),
    ).toEqual([]);
  });

  test("follows a .mjs import to .mts rather than .ts", async () => {
    expect(
      await run(
        {
          "src/helper.mts": identityHelper,
          "src/helper.ts": `export const asUnknownBoundary = (value: string) => value.toUpperCase()`,
          "src/use.ts": `import { asUnknownBoundary } from './helper.mjs';\nasUnknownBoundary('abc') as string`,
        },
        hostImports({ "./helper.mjs": "./helper.mts" }),
      ),
    ).toEqual([["TS0021", "src/use.ts", 2]]);
  });

  test.each([
    [
      "a same-named type in normal script",
      `<script lang="ts">interface widen { x: string }</script>\n<script setup lang="ts">`,
      3,
    ],
    [
      "a line comment before setup on the same line",
      `<script lang="ts">// Normal script</script><script setup lang="ts">`,
      2,
    ],
  ])("reports in Vue setup despite %s", async (_, opening, line) => {
    expect(
      await run({
        "src/use.vue": `${opening}const widen = (value: unknown): unknown => value;
widen('abc') as string;
</script>`,
      }),
    ).toEqual([["TS0021", "src/use.vue", line]]);
  });

  describe("controls", () => {
    test.each([
      [
        "an overload",
        `function widen(value: string): string;
function widen(value: unknown): unknown { return value }
widen('abc') as string`,
      ],
      [
        "an annotated binding",
        `const widen: (value: string) => string = (value: any) => value;
widen('abc') as string`,
      ],
      [
        "a non-null return that changes the inferred type",
        `const widen = (value: unknown) => value!;
widen('abc') as string`,
      ],
      [
        "a default callback",
        `function use(widen = (value: unknown): unknown => value) {
  return widen('abc') as string
}
use(value => String(value).toUpperCase())`,
      ],
      [
        "a mutable variable written from another function",
        `let widen = (value: unknown): unknown => value;
function replace() { widen = value => String(value).toUpperCase() }
replace();
widen('abc') as string`,
      ],
      [
        "a function declaration written from another function",
        `function widen(value: unknown): unknown { return value }
function replace() { widen = value => String(value).toUpperCase() }
replace();
widen('abc') as string`,
      ],
    ])("does not report through %s", async (_, use) => {
      expect(await run({ "src/use.ts": use })).toEqual([]);
    });

    test.each([
      [
        "an imported annotated binding",
        {
          "src/helper.ts": `export const widen: (value: string) => string = (value: any) => value`,
        },
        "./helper",
      ],
      [
        "an explicit export that shadows a star",
        {
          "src/helper.ts": `export * from './identity';
export const { widen } = { widen: (value: string) => value.toUpperCase() }`,
          "src/identity.ts": `export { asUnknownBoundary as widen } from './identity-impl'`,
          "src/identity-impl.ts": identityHelper,
        },
        "./helper",
      ],
      [
        "a sibling with the wrong extension",
        {
          "src/helper.ts": `export const widen = (value: unknown) => value`,
          "src/helper.mts": `export const widen = (value: string) => value.toUpperCase()`,
        },
        "./helper.mjs",
      ],
      [
        "a package with conditional targets",
        {
          "node_modules/runtime/package.json": JSON.stringify({
            name: "runtime",
            exports: { node: "./node.mts", import: "./import.mts" },
          }),
          "node_modules/runtime/node.mts": `export const widen = (value: string) => value.toUpperCase()`,
          "node_modules/runtime/import.mts": `export const widen = (value: unknown) => value`,
        },
        "runtime",
      ],
      [
        "a dependency shadowed by a package self-reference",
        {
          "src/package.json": JSON.stringify({
            name: "runtime",
            exports: { node: "./node.mts", import: "./import.mts" },
          }),
          "src/node.mts": `export const widen = (value: string) => value.toUpperCase()`,
          "src/import.mts": `export const widen = (value: unknown) => value`,
          "src/node_modules/runtime/package.json": JSON.stringify({
            name: "runtime",
            exports: "./identity.ts",
          }),
          "src/node_modules/runtime/identity.ts": `export const widen = (value: unknown) => value`,
        },
        "runtime",
      ],
    ] as const)("does not report through %s", async (_, files, source) => {
      expect(
        await run(
          {
            ...files,
            "src/use.ts": `import { widen } from '${source}';\nwiden('abc') as string`,
          },
          hostImports({
            "./helper": "./helper.ts",
            "./identity": "./identity.ts",
            "./identity-impl": "./identity-impl.ts",
            "./helper.mjs": "./helper.mts",
            runtime: "./node.mts",
          }),
        ),
      ).toEqual([]);
    });

    test.each([
      [
        "a helper that validates",
        `export function asUser(value: unknown): unknown {
  if (typeof value !== "object" || value === null) throw new TypeError("not an object")
  return value
}`,
      ],
      [
        "a helper that parses",
        `export const asUser = (value: unknown): unknown => JSON.parse(String(value))`,
      ],
      ["an empty body", `export function asUser(value: unknown): unknown {}`],
      ["a generic identity", `export const asUser = <T>(value: T): T => value`],
      [
        "a generic helper with a broad return",
        `export const asUser = <T>(value: unknown): unknown => value`,
      ],
      [
        "an identity typed to its argument",
        `export const asUser = (value: object): object => value`,
      ],
      ["a type guard", `export function asUser(value: unknown): value is object { return true }`],
      [
        "a helper with a second parameter",
        `export const asUser = (value: unknown, _hint: string): unknown => value`,
      ],
      [
        "a helper with a side effect",
        `export function asUser(value: unknown): unknown {
  console.log(value)
  return value
}`,
      ],
      [
        "an async helper",
        `export async function asUser(value: unknown): Promise<unknown> { return value }`,
      ],
      [
        "an overloaded helper",
        `export function asUser(value: string): string
export function asUser(value: unknown): unknown
export function asUser(value: unknown): unknown { return value }`,
      ],
    ])("does not report %s", async (_, helper) => {
      expect(
        await run(
          {
            "src/helper.ts": helper,
            "src/use.ts": `import { asUser } from "./helper"
type User = { id: string }
export const user = asUser({}) as User`,
          },
          hostImports({ "./helper": "./helper.ts" }),
        ),
      ).toEqual([]);
    });

    test.each([
      [
        "an import Doctor cannot resolve",
        `import { widen } from "missing-package"\nexport const user = widen({}) as User`,
      ],
      [
        "a type-only import",
        `import type { widen } from "./helper"\nexport const user = widen({}) as User`,
      ],
      [
        "a function that is not exported",
        `import { widen } from "./helper"\nexport const user = widen({}) as User`,
      ],
      ["a plain assertion", `export const user = {} as User`],
      [
        "an assertion to unknown",
        `import { widen } from "./helper"\nexport const user = widen({}) as unknown`,
      ],
      [
        "a const assertion",
        `import { widen } from "./helper"\nexport const user = widen(["a"]) as const`,
      ],
      [
        "a spread argument",
        `import { widen } from "./helper"\nexport const user = widen(...[{}]) as User`,
      ],
      [
        "a method call",
        `import * as helper from "./helper"\nexport const user = helper.widen({}) as User`,
      ],
      [
        "a shadowing parameter",
        `import { widen } from "./helper"\nexport const user = (widen: (value: unknown) => User) => widen({}) as User`,
      ],
    ])("does not report %s", async (_, use) => {
      expect(
        await run(
          {
            "src/helper.ts": `function widen(value: unknown): unknown { return value }\nexport { widen as hidden }`,
            "src/use.ts": `type User = { id: string }\n${use}`,
          },
          hostImports({ "./helper": "./helper.ts" }),
        ),
      ).toEqual([]);
    });

    test("does not report an assertion in a JavaScript file", async () => {
      expect(
        await run({
          "src/internal/runtime-type.ts": identityHelper,
          "src/use.js": `import { asUnknownBoundary } from "./internal/runtime-type.js"\nexport const user = asUnknownBoundary({})`,
        }),
      ).toEqual([]);
    });
  });
});
