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
  test("reports each block above the limit by its own measure", async () => {
    const fixture = project({ "src/A.vue": component({ template: 14, setup: 12, style: 3 }) });
    const found = await fixture.reports();
    expect(found.map((item) => [item.code, item.data])).toEqual([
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
    expect((await fixture.reports()).map((item) => item.data?.budget)).toEqual([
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
