import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { DoctorRunOptions } from "../../../src/index.js";
import { runViteDoctor } from "../../../src/doctor.js";
import { noDeadParameterDefault } from "../../../src/rule-packs/typescript/index.js";
import { installProjectTypeScript } from "../../project-typescript.ts";

const looked: string[] = [];
let indexes = 0;

vi.mock("../../../src/core/internal/export-usage.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../src/core/internal/export-usage.js")>();
  return {
    ...original,
    exportUsageInventory(...input: Parameters<typeof original.exportUsageInventory>) {
      const index = original.exportUsageInventory(...input);
      indexes++;
      const of = index.of.bind(index);
      index.of = (file, name) => {
        looked.push(basename(file));
        return of(file, name);
      };
      return index;
    },
  };
});

beforeEach(() => {
  looked.length = 0;
  indexes = 0;
});

const lib = (name: string) =>
  `export function ${name}(value: unknown, memo = new Map<unknown, unknown>()) {\n  return [value, memo]\n}\n`;
const caller = (name: string) =>
  `import { ${name} } from './${name}'\nexport const use = () => ${name}(1, new Map())\n`;

async function withProject(run: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "doctor-changed-callers-"));
  try {
    for (const [file, text] of Object.entries({
      "package.json": JSON.stringify({ name: "app", private: true, dependencies: { vite: "^8" } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "src/first.ts": lib("first"),
      "src/second.ts": lib("second"),
      "src/use-first.ts": caller("first"),
      "src/use-second.ts": caller("second"),
      "src/plain.ts": "export const plain = 1\n",
    })) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    installProjectTypeScript(root);
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const findings = async (root: string, options: DoctorRunOptions) =>
  (
    await runViteDoctor({
      root,
      framework: "vite",
      cache: false,
      extends: ["vite-doctor/typescript/strict"],
      ...options,
    })
  ).diagnostics.filter((item) => item.ruleId === noDeadParameterDefault.meta.id);

test("a run limited to files looks up callers only for the exports of those files", async () => {
  await withProject(async (root) => {
    const full = await findings(root, {});
    expect(full.map((item) => basename(item.file)).toSorted()).toEqual(["first.ts", "second.ts"]);
    expect(new Set(looked)).toEqual(new Set(["first.ts", "second.ts"]));

    looked.length = 0;
    const limited = await findings(root, { affectedFiles: ["src/first.ts"] });
    expect(limited).toEqual(full.filter((item) => basename(item.file) === "first.ts"));
    expect(new Set(looked)).toEqual(new Set(["first.ts"]));
  });
});

test("a changed run reports an exported function on its changed lines", async () => {
  await withProject(async (root) => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init");
    git("add", "package.json", "tsconfig.json", "src");
    git("-c", "user.name=Doctor", "-c", "user.email=doctor@example.test", "commit", "-m", "base");
    const path = join(root, "src/second.ts");
    writeFileSync(path, readFileSync(path, "utf8").replace("(value: unknown", "(value: string"));
    const changed = await findings(root, { since: "HEAD" });
    expect(changed.map((item) => basename(item.file))).toEqual(["second.ts"]);
    expect(new Set(looked)).toEqual(new Set(["second.ts"]));
  });
});

test("a changed file without a function to check does not index the project's exports", async () => {
  await withProject(async (root) => {
    expect(
      await findings(root, {
        affectedFiles: ["src/plain.ts"],
        rules: noDeadParameterDefault.meta.id,
      }),
    ).toEqual([]);
    expect(indexes).toBe(0);
  });
});

test("a project with an import Doctor cannot follow looks up no callers", async () => {
  await withProject(async (root) => {
    writeFileSync(
      join(root, "src/load.ts"),
      "export const load = (name: string) => import(name)\n",
    );
    expect(await findings(root, { rules: noDeadParameterDefault.meta.id })).toEqual([]);
    expect(indexes).toBe(1);
    expect(looked).toEqual([]);
  });
});
