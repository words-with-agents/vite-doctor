import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterEach, describe, expect, test } from "vite-plus/test";
import type { DoctorRunOptions } from "../../../src/core/config.js";
import { runViteDoctor } from "../../../src/doctor.js";

const ruleId = "vue/size/max-block-lines";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function rows(count: number): string {
  return Array.from({ length: count }, (_, index) => `  <p>${index}</p>`).join("\n");
}

function style(count: number, prefix: string, attrs = ""): string {
  const body = Array.from({ length: count }, (_, index) => `.${prefix}${index} { color: red; }`);
  return `<style${attrs}>\n${body.join("\n")}\n</style>\n`;
}

function component(parts: { template?: number; setup?: number; style?: number }): string {
  const setup = Array.from(
    { length: parts.setup ?? 1 },
    (_, index) => `const v${index} = ${index}`,
  );
  const style = Array.from(
    { length: parts.style ?? 1 },
    (_, index) => `.c${index} { color: red; }`,
  );
  return `<script setup lang="ts">\n${setup.join("\n")}\n</script>\n\n<template>\n<div>\n${rows(parts.template ?? 1)}\n</div>\n</template>\n\n<style scoped>\n${style.join("\n")}\n</style>\n`;
}

function project(files: Record<string, string>, maxLines: unknown = 10) {
  const root = mkdtempSync(join(tmpdir(), "doctor-max-block-lines-"));
  roots.push(root);
  const put = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  put("package.json", JSON.stringify({ type: "module", dependencies: { vue: "^3.5.0" } }));
  for (const [name, text] of Object.entries(files)) put(name, text);
  const run = (options: Partial<DoctorRunOptions> = {}) =>
    runViteDoctor({
      root,
      cache: false,
      framework: "vue",
      config: { extends: [], rules: { [ruleId]: ["warn", { maxLines }] } },
      ...options,
    });
  return {
    root,
    put,
    run,
    remove: (name: string) => rmSync(join(root, name)),
    recorded: () =>
      (
        JSON.parse(readFileSync(join(root, "baseline.json"), "utf8")).diagnostics as Array<{
          code: string;
          budget?: { ceiling: number; subject: string };
        }>
      )
        .filter(({ code }) => code === "VUE0057")
        .map(({ code, budget }) => [code, budget?.subject, budget?.ceiling]),
    reports: async (options: Partial<DoctorRunOptions> = {}) =>
      (await run(options)).diagnostics.filter((item) => item.ruleId === ruleId),
  };
}

describe("VUE0057", () => {
  test.each([{ changed: true }, { since: "HEAD" }])(
    "reports only the over-budget block touched by a Git-scoped edit (%j)",
    async (scope) => {
      const file = "src/A.vue";
      const fixture = project({ [file]: component({ template: 14, setup: 10 }) });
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
      fixture.put(file, component({ template: 14, setup: 11 }));
      expect((await fixture.reports(scope)).map((item) => item.data?.budget)).toMatchObject([
        { measured: 11, subject: "script setup" },
      ]);
    },
  );

  test.each(["", " scoped"])("keeps ceilings with reordered styles (%j)", async (attrs) => {
    const file = "src/A.vue";
    const template = "<template><div /></template>\n";
    const global = style(12, "global");
    const fixture = project({ [file]: template + global + style(6, "local", attrs) }, 5);
    await fixture.run({ baseline: "baseline.json", updateBaseline: true });
    expect(fixture.recorded()).toHaveLength(2);
    const newOnly = { baseline: "baseline.json", newOnly: true };

    fixture.put(file, template + style(8, "local", attrs) + global);
    expect((await fixture.reports(newOnly)).map((item) => item.data?.budget)).toMatchObject([
      { measured: 8 },
    ]);
    expect((await fixture.run(newOnly)).summary.baseline).toMatchObject({
      resolved: 0,
      added: 1,
    });
    await expect(fixture.run({ baseline: "baseline.json", updateBaseline: true })).rejects.toThrow(
      /VUE0057: 1 new/,
    );

    fixture.put(file, template + style(7, "unrelated") + global);
    expect((await fixture.reports(newOnly)).map((item) => item.data?.budget)).toMatchObject([
      { measured: 7 },
    ]);
  });

  test("an added copy of a recorded style has no ceiling of its own", async () => {
    const file = "src/A.vue";
    const original = "<template><div /></template>\n" + style(12, "shared");
    const fixture = project({ [file]: original });
    await fixture.run({ baseline: "baseline.json", updateBaseline: true });
    fixture.put(file, original + style(12, "shared"));
    expect(await fixture.reports({ baseline: "baseline.json", newOnly: true })).toHaveLength(1);
  });

  test("identical styles keep their own ceilings through a prune", async () => {
    const file = "src/A.vue";
    const twins = "<template><div /></template>\n" + style(12, "shared") + style(12, "shared");
    const fixture = project({ [file]: twins }, 10);
    await fixture.run({ baseline: "baseline.json", updateBaseline: true });
    expect(fixture.recorded()).toEqual(
      expect.arrayContaining([
        ["VUE0057", "style 1", 12],
        ["VUE0057", "style 2", 12],
      ]),
    );
    const newOnly = { baseline: "baseline.json", newOnly: true };
    expect(await fixture.reports(newOnly)).toEqual([]);

    const pruned = await fixture.run({ baseline: "baseline.json", pruneBaseline: true });
    expect(pruned.summary.baseline).toMatchObject({ resolved: 0 });
    expect(fixture.recorded()).toHaveLength(2);
    expect(await fixture.reports(newOnly)).toEqual([]);
  });

  test("a prune keeps the ceilings of identical styles that grew together", async () => {
    const file = "src/A.vue";
    const template = "<template><div /></template>\n";
    const fixture = project({ [file]: template + style(12, "shared") + style(12, "shared") }, 10);
    await fixture.run({ baseline: "baseline.json", updateBaseline: true });
    fixture.put(file, template + style(13, "shared") + style(13, "shared"));
    const newOnly = { baseline: "baseline.json", newOnly: true };
    expect(await fixture.reports(newOnly)).toHaveLength(2);

    await fixture.run({ baseline: "baseline.json", pruneBaseline: true });
    expect(fixture.recorded()).toHaveLength(2);
  });

  test("a tie between live styles does not prevent pruning a lower-scoring deleted style", async () => {
    const file = "src/Live.vue";
    const removed = "src/Drop.vue";
    const template = "<template><div /></template>\n";
    const fixture = project({
      [file]: template + style(12, "shared") + style(12, "shared"),
      [removed]: template + style(12, "shared"),
    });
    await fixture.run({ baseline: "baseline.json", updateBaseline: true });
    expect(fixture.recorded()).toHaveLength(3);
    fixture.remove(removed);
    fixture.put(file, template + style(13, "shared") + style(13, "shared"));

    const pruned = await fixture.run({ baseline: "baseline.json", pruneBaseline: true });
    expect(pruned.summary.baseline).toMatchObject({ resolved: 1 });
    expect(fixture.recorded()).toHaveLength(2);
  });

  test("similar template markup cannot transfer a different script's ceiling", async () => {
    const original = component({ template: 60, setup: 16 });
    const fixture = project({ "src/A.vue": original }, { template: 100, script: 10 });
    await fixture.run({ baseline: "baseline.json", updateBaseline: true });
    expect(fixture.recorded()).toEqual([["VUE0057", "script setup", 16]]);
    fixture.remove("src/A.vue");
    fixture.put(
      "src/B.vue",
      component({ template: 60, setup: 12 }).replaceAll("const v", "const b"),
    );
    expect(await fixture.reports({ baseline: "baseline.json", newOnly: true })).toHaveLength(1);
  });
  test("reports each block above the limit by its own measure", async () => {
    const fixture = project({ "src/A.vue": component({ template: 14, setup: 12, style: 3 }) });
    const found = await fixture.reports();
    expect(found.map((item) => [item.code, item.data])).toMatchObject([
      ["VUE0057", { budget: { measured: 16, subject: "template" } }],
      ["VUE0057", { budget: { measured: 12, subject: "script setup" } }],
    ]);
  });

  test("a block at the limit passes", async () => {
    const fixture = project({ "src/A.vue": component({ setup: 10 }) });
    expect(await fixture.reports()).toEqual([]);
  });

  test("takes one limit for each kind of block", async () => {
    const fixture = project(
      { "src/A.vue": component({ template: 14, setup: 12, style: 3 }) },
      { template: 100, script: 11, style: 2 },
    );
    expect((await fixture.reports()).map((item) => item.data?.budget)).toMatchObject([
      { measured: 12, subject: "script setup" },
      { measured: 3, subject: "style 1" },
    ]);
  });

  test("rejects a limit that is not a positive integer", async () => {
    const fixture = project({ "src/A.vue": component({}) }, { template: 0 });
    await expect(fixture.run()).rejects.toThrow(/maxLines/);
  });

  test("a block keeps its ceiling in a baseline until it grows, and across a rename", async () => {
    const fixture = project({ "src/A.vue": component({ setup: 14 }) });
    await fixture.run({ baseline: "baseline.json", updateBaseline: true });
    expect(fixture.recorded()).toEqual([["VUE0057", "script setup", 14]]);
    const newOnly = { baseline: "baseline.json", newOnly: true };
    expect(await fixture.reports(newOnly)).toEqual([]);

    fixture.remove("src/A.vue");
    fixture.put("src/ui/Renamed.vue", component({ setup: 14 }));
    expect(await fixture.reports(newOnly)).toEqual([]);

    fixture.put("src/ui/Renamed.vue", component({ setup: 15 }));
    expect(await fixture.reports(newOnly)).toHaveLength(1);
  });
});
