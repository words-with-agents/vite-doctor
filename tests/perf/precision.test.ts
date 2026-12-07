import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import corpora from "../../perf/corpora.json" with { type: "json" };
import { codeTable, tallyCodes } from "../../perf/inventory.mjs";
import { checkLabels, sampleFindings } from "../../perf/precision.mjs";

const labels = {
  positives: [{ corpus: "vitehub", file: "a.vue", line: 3 }],
  controls: [{ corpus: "vitehub", file: "b.vue" }],
};

describe("precision corpus selection", () => {
  it.each(["vitehbu", "vitehub,vitehbu", "", "vitehub,"])("rejects selector %j", (selector) => {
    const lab = mkdtempSync(join(tmpdir(), "doctor-precision-"));
    try {
      const { status, stderr, stdout } = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL("../../perf/lab.mjs", import.meta.url)),
          "precision",
          "--code",
          "VUE0036",
          "--corpus",
          selector,
        ],
        { encoding: "utf8", env: { ...process.env, PERF_LAB_DIR: lab } },
      );
      expect(status).toBe(1);
      expect(stderr).toContain("Unknown precision corpus:");
      expect(stdout).not.toContain("PASS:");
    } finally {
      rmSync(lab, { recursive: true, force: true });
    }
  });
});

describe("combined precision gate", () => {
  let lab: string;
  const writeLabels = (code: string, value: object) =>
    writeFileSync(
      join(lab, "perf", "labels", `${code}.json`),
      JSON.stringify({ code, rule: `test/${code}`, ...value }),
    );
  const run = (...args: string[]) => {
    const output = join(lab, "stdout.txt");
    writeFileSync(output, "");
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(join(lab, "fixture.mjs")).href,
        join(lab, "perf", "lab.mjs"),
        ...args,
      ],
      { encoding: "utf8", env: { ...process.env, PERF_LAB_DIR: lab }, timeout: 10_000 },
    );
    return { ...result, stdout: readFileSync(output, "utf8") };
  };

  beforeEach(() => {
    lab = mkdtempSync(join(tmpdir(), "doctor-combined-"));
    const repo = fileURLToPath(new URL("../../", import.meta.url));
    cpSync(join(repo, "perf"), join(lab, "perf"), { recursive: true });
    symlinkSync(join(repo, "node_modules"), join(lab, "node_modules"), "junction");
    rmSync(join(lab, "perf", "labels"), { recursive: true });
    mkdirSync(join(lab, "perf", "labels"));
    writeFileSync(
      join(lab, "perf", "corpora.json"),
      JSON.stringify(corpora.filter(({ name }) => ["vitehub", "vitesse", "strata"].includes(name))),
    );
    mkdirSync(join(lab, "dist"));
    writeFileSync(join(lab, "dist", "cli.mjs"), "");
    writeFileSync(
      join(lab, "fixture.mjs"),
      `
      import childProcess from 'node:child_process';
      import { appendFileSync, existsSync } from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { basename, dirname, join } from 'node:path';
      console.log = (line) => appendFileSync(join(process.env.PERF_LAB_DIR, 'stdout.txt'), line + '\\n');
      childProcess.execFileSync = (command, args, { cwd }) => {
        if (command !== 'git') throw new Error('Expected Git');
        if (args[0] === 'fetch' && basename(cwd) === 'strata')
          throw new Error('strata fetch requires credentials');
        return '';
      };
      childProcess.spawnSync = (_command, _args, { cwd, env }) => {
        appendFileSync(join(env.PERF_LAB_DIR, 'scans.txt'), basename(dirname(cwd)) + '/' + basename(cwd) + '\\n');
        const failed = existsSync(join(env.PERF_LAB_DIR, 'fail-' + basename(cwd)));
        const report = failed
          ? { status: 'failed', error: { message: 'invalid config' } }
          : { diagnostics: [] };
        return { stderr: '', stdout: JSON.stringify(report), status: failed ? 2 : 0 };
      };
      syncBuiltinESMExports();
      `,
    );
  });
  afterEach(() => rmSync(lab, { recursive: true, force: true }));

  it("includes the public campaign corpora but requires explicit selection for strata", () => {
    writeLabels("TEST0001", {});
    const defaults = run("precision", "--all");
    expect(defaults.status, defaults.stderr).toBe(0);
    expect(defaults.stdout).toContain("| vitehub |");
    expect(defaults.stdout).toContain("| vitesse |");
    expect(defaults.stdout).not.toContain("| strata |");
    const explicit = run("precision", "--all", "--corpus", "strata");
    expect(explicit.status).toBe(1);
    expect(explicit.stderr + explicit.stdout).toContain("strata fetch requires credentials");
  });

  it("scans legacy and failed preparation records bare and prints the failure despite complete coverage", () => {
    writeLabels("TEST0001", {});
    for (const name of ["vitehub", "vitesse"]) {
      const root = join(lab, "prepared", name);
      mkdirSync(root, { recursive: true });
      writeFileSync(
        `${root}.json`,
        JSON.stringify({
          sha: corpora.find((corpus) => corpus.name === name)?.sha,
          ...(name === "vitesse"
            ? { status: "failed", reason: "install failed: registry unavailable" }
            : {}),
          install:
            name === "vitesse"
              ? { status: "failed", reason: "registry unavailable" }
              : { status: "ok" },
          nuxtApps: [],
        }),
      );
    }
    const { status, stderr, stdout } = run("precision", "--all", "--corpus", "vitehub,vitesse");
    expect(status, stderr).toBe(0);
    expect(readFileSync(join(lab, "scans.txt"), "utf8").trim().split("\n").sort()).toEqual([
      "corpora/vitehub",
      "corpora/vitesse",
    ]);
    expect(stdout).toMatch(/\| vitesse \|.*read bare: install failed.*\| complete \|/);
    expect(stdout).toContain("vitesse: install failed: registry unavailable");
  });

  it("keeps successful label results when another corpus fails", () => {
    writeLabels("TEST0001", {
      positives: [{ corpus: "vitehub", file: "positive.ts" }],
      controls: [
        { corpus: "vitehub", file: "control.ts" },
        { corpus: "vitesse", file: "clean.ts" },
      ],
    });
    writeLabels("TEST0002", { positives: [{ corpus: "vitesse", file: "missing.ts" }] });
    writeLabels("TEST0003", { controls: [{ corpus: "vitehub", file: "other.ts" }] });
    writeFileSync(join(lab, "fail-vitehub"), "");
    const { status, stderr, stdout } = run("precision", "--all", "--corpus", "vitehub,vitesse");
    expect(status, stderr).toBe(1);
    expect(stdout).toContain("FAILED: invalid config");
    expect(stdout).toContain("| TEST0001 | test/TEST0001 | 0/0 | 0/1 | 2 | 0 | unchecked |");
    expect(stdout).toContain("| TEST0002 | test/TEST0002 | 0/1 | 0/0 | 0 | 0 | FAIL |");
    expect(stdout).toContain("| TEST0003 | test/TEST0003 | 0/0 | 0/0 | 1 | 0 | unchecked |");
    expect(stdout).toContain("TEST0001 UNCHECKED vitehub positive.ts");
    expect(stdout).not.toContain("MISSED vitehub");
    expect(stdout).toContain("TEST0002 MISSED vitesse missing.ts");
    expect(stdout).toContain("Doctor failed on vitehub");
  });

  it("rejects an explicitly empty preset", () => {
    writeLabels("TEST0001", {});
    const { status, stderr, stdout } = run(
      "precision",
      "--all",
      "--preset=",
      "--corpus",
      "vitesse",
    );
    expect(stderr, stdout).toContain("Unknown preset");
    expect(status).toBe(1);
  });

  it("validates an explicitly null audit block", () => {
    writeLabels("TEST0001", { audit: null });
    const { status, stderr } = run("audit");
    expect(status).toBe(1);
    expect(stderr).toContain("TEST0001.json audit:");
  });
});

describe("precision labels", () => {
  it("passes when the positive is reported and the control is not", () => {
    const result = checkLabels(labels, [{ corpus: "vitehub", file: "a.vue", line: 3 }]);
    expect(result.ok).toBe(true);
  });

  it("fails when a positive is missed", () => {
    expect(checkLabels(labels, []).ok).toBe(false);
  });

  it("fails when a rule that reports every node reports a control", () => {
    const everyNode = [
      { corpus: "vitehub", file: "a.vue", line: 3 },
      { corpus: "vitehub", file: "b.vue", line: 9 },
    ];
    const result = checkLabels(labels, everyNode);
    expect(result.ok).toBe(false);
    expect(result.controls[0].reported).toHaveLength(1);
  });

  it("matches only the labeled corpus and line", () => {
    const result = checkLabels(labels, [
      { corpus: "vitehub-before", file: "a.vue", line: 3 },
      { corpus: "vitehub", file: "a.vue", line: 4 },
    ]);
    expect(result.positives[0].reported).toBe(false);
  });
});

describe("precision sample", () => {
  const findings = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      corpus: "doctor",
      file: `f${index}.ts`,
      line: 1,
    }));

  it("lists every finding below 20", () => {
    expect(sampleFindings(findings(19), "seed")).toHaveLength(19);
  });

  it("takes the same 20 for the same seed and different 20 for another", () => {
    const all = findings(200);
    const first = sampleFindings(all, "seed");
    expect(first).toHaveLength(20);
    expect(sampleFindings([...all].reverse(), "seed")).toEqual(first);
    expect(sampleFindings(all, "other")).not.toEqual(first);
  });
});

describe("inventory tally", () => {
  it("counts findings and corpora per code, most findings first", () => {
    const rows = tallyCodes([
      { corpus: "a", code: "VUE0002", rule: "vue/b" },
      { corpus: "a", code: "VUE0001", rule: "vue/a" },
      { corpus: "b", code: "VUE0001", rule: "vue/a" },
      { corpus: "b", code: "VUE0001", rule: "vue/a" },
    ]);
    expect(rows).toEqual([
      { code: "VUE0001", rule: "vue/a", findings: 3, corpora: 2 },
      { code: "VUE0002", rule: "vue/b", findings: 1, corpora: 1 },
    ]);
    expect(codeTable(rows)).toContain("| VUE0001 | vue/a | 3 | 2 |");
  });
});
