import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterEach, describe, expect, test } from "vite-plus/test";
import type { DoctorRunOptions } from "../../../src/core/config.js";
import { createJsonReport } from "../../../src/core/reports.js";
import { runViteDoctor } from "../../../src/doctor.js";

const ruleId = "typescript/strict/max-lines";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function lines(count: number, prefix = "value"): string {
  return `${Array.from({ length: count }, (_, index) => `export const ${prefix}${index} = ${index}`).join("\n")}\n`;
}

function project(files: Record<string, string>, maxLines = 10) {
  const root = mkdtempSync(join(tmpdir(), "doctor-max-lines-"));
  roots.push(root);
  const put = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  put("package.json", JSON.stringify({ type: "module", devDependencies: { vite: "^7.0.0" } }));
  for (const [name, text] of Object.entries(files)) put(name, text);
  const run = (options: Partial<DoctorRunOptions> = {}) =>
    runViteDoctor({
      root,
      cache: false,
      framework: "vite",
      config: { extends: [], rules: { [ruleId]: ["warn", { maxLines }] } },
      ...options,
    });
  const baseline = { baseline: "baseline.json" };
  return {
    root,
    put,
    run,
    baseline,
    remove: (name: string) => rmSync(join(root, name)),
    recorded: () =>
      (
        JSON.parse(readFileSync(join(root, "baseline.json"), "utf8")).diagnostics as Array<{
          file: string;
          code: string;
          budget: { ceiling: number; subject: string };
        }>
      ).map(({ file, code, budget }) => ({ file, code, ceiling: budget.ceiling })),
    reports: async (options: Partial<DoctorRunOptions> = {}) =>
      (await run(options)).diagnostics.filter((item) => item.ruleId === ruleId),
  };
}

describe("TS0035", () => {
  test.each([{ changed: true }, { since: "HEAD" }])(
    "reports a file when a Git-scoped append puts it over budget (%j)",
    async (scope) => {
      const fixture = project({ "src/long.ts": lines(10) });
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: fixture.root, stdio: "ignore" });
      git("init");
      git("add", ".");
      git(
        "-c",
        "user.name=Doctor",
        "-c",
        "user.email=doctor@example.test",
        "commit",
        "-m",
        "fixture",
      );
      fixture.put("src/long.ts", lines(11));
      expect(await fixture.reports(scope)).toHaveLength(1);
    },
  );
  test("reports a file above maxLines with its measure, and passes a file at the limit", async () => {
    const fixture = project({ "src/long.ts": lines(11), "src/exact.ts": lines(10) });
    const found = await fixture.reports();
    expect(found.map((item) => item.file.split("/").pop())).toEqual(["long.ts"]);
    expect(found[0]).toMatchObject({
      code: "TS0035",
      data: { budget: { measured: 11, subject: "file" } },
    });
  });

  test("counts a final newline as the end of the last line", async () => {
    const fixture = project({ "src/a.ts": lines(10), "src/b.ts": lines(10).trimEnd() });
    expect(await fixture.reports()).toEqual([]);
  });

  test("skips test files", async () => {
    const fixture = project({ "src/long.test.ts": lines(50) });
    expect(await fixture.reports()).toEqual([]);
  });

  test("rejects an option that is not a positive integer", async () => {
    const fixture = project({ "src/a.ts": "export {}\n" }, 0);
    await expect(fixture.run()).rejects.toThrow(/maxLines/);
  });
});

describe("TS0035 ceilings in a baseline", () => {
  test("a file passes at its ceiling and fails when it grows", async () => {
    const fixture = project({ "src/long.ts": lines(15) });
    await fixture.run({ ...fixture.baseline, updateBaseline: true });
    expect(fixture.recorded()).toEqual([{ file: "src/long.ts", code: "TS0035", ceiling: 15 }]);

    expect(await fixture.reports({ ...fixture.baseline, newOnly: true })).toEqual([]);
    fixture.put("src/long.ts", lines(16));
    expect(await fixture.reports({ ...fixture.baseline, newOnly: true })).toHaveLength(1);
  });

  test("a shorter file passes, and an update lowers its ceiling", async () => {
    const fixture = project({ "src/long.ts": lines(15) });
    await fixture.run({ ...fixture.baseline, updateBaseline: true });
    fixture.put("src/long.ts", lines(12));
    expect(await fixture.reports({ ...fixture.baseline, newOnly: true })).toEqual([]);
    await fixture.run({ ...fixture.baseline, updateBaseline: true });
    expect(fixture.recorded()[0]?.ceiling).toBe(12);
  });

  test("an update refuses to raise a ceiling unless --allow-raise names TS0035", async () => {
    const fixture = project({ "src/long.ts": lines(15) });
    await fixture.run({ ...fixture.baseline, updateBaseline: true });
    fixture.put("src/long.ts", lines(18));
    await expect(fixture.run({ ...fixture.baseline, updateBaseline: true })).rejects.toThrow(
      /TS0035: 1 new/,
    );
    expect(fixture.recorded()[0]?.ceiling).toBe(15);
    await fixture.run({ ...fixture.baseline, updateBaseline: true, allowRaise: ["TS0035"] });
    expect(fixture.recorded()[0]?.ceiling).toBe(18);
  });

  test.each(["baseline", "report"])(
    "a renamed file keeps its ceiling from a %s",
    async (format) => {
      const fixture = project({ "src/long.ts": lines(15) });
      if (format === "report") {
        writeFileSync(
          join(fixture.root, fixture.baseline.baseline),
          createJsonReport(await fixture.run()),
        );
      } else {
        await fixture.run({ ...fixture.baseline, updateBaseline: true });
      }
      fixture.remove("src/long.ts");
      fixture.put("src/moved/long-renamed.ts", lines(15));
      expect(await fixture.reports({ ...fixture.baseline, newOnly: true })).toEqual([]);

      fixture.put("src/moved/long-renamed.ts", lines(16));
      expect(await fixture.reports({ ...fixture.baseline, newOnly: true })).toHaveLength(1);
    },
  );

  test("an unrelated new file does not inherit the ceiling of a deleted one", async () => {
    const fixture = project({ "src/long.ts": lines(15) });
    await fixture.run({ ...fixture.baseline, updateBaseline: true });
    fixture.remove("src/long.ts");
    fixture.put("src/other.ts", lines(15, "unrelated"));
    expect(await fixture.reports({ ...fixture.baseline, newOnly: true })).toHaveLength(1);
  });
});
