import { spawnSync } from "node:child_process";
import {
  copyFileSync,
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
import chokepointLabels from "../../perf/labels/PKG0015/initial.json" with { type: "json" };
import boundaryLabels from "../../perf/labels/PKG0017/initial.json" with { type: "json" };
import vitestLabels from "../../perf/labels/VITEST0003/initial.json" with { type: "json" };
import { codeTable, tallyCodes } from "../../perf/inventory.mjs";
import {
  checkLabels,
  mergeLabels,
  precisionConfig,
  precisionTable,
  sampleFindings,
  unmeasuredReason,
} from "../../perf/precision.mjs";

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
  const writeLabels = (code: string, value: object, shape = "initial") => {
    mkdirSync(join(lab, "perf", "labels", code), { recursive: true });
    writeFileSync(
      join(lab, "perf", "labels", code, `${shape}.json`),
      JSON.stringify({ rule: `test/${code}`, ...value }),
    );
  };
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
    mkdirSync(join(lab, "perf", "labels"), { recursive: true });
    for (const file of ["inventory.mjs", "lab.mjs", "precision.mjs", "prepare.mjs", "verdicts.mjs"])
      copyFileSync(join(repo, "perf", file), join(lab, "perf", file));
    symlinkSync(join(repo, "node_modules"), join(lab, "node_modules"), "junction");
    const fixtureCorpora = new Set([
      "vitehub",
      "vitesse",
      "strata",
      ...[...vitestLabels.positives, ...vitestLabels.controls].map(({ corpus }) => corpus),
    ]);
    writeFileSync(
      join(lab, "perf", "corpora.json"),
      JSON.stringify(corpora.filter(({ name }) => fixtureCorpora.has(name))),
    );
    mkdirSync(join(lab, "dist"));
    writeFileSync(join(lab, "dist", "cli.mjs"), "");
    writeFileSync(
      join(lab, "fixture.mjs"),
      `
      import childProcess from 'node:child_process';
      import { appendFileSync, existsSync, readFileSync } from 'node:fs';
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
        const fixtureFindings = join(env.PERF_LAB_DIR, 'findings-' + basename(cwd) + '.json');
        const report = failed
          ? { status: 'failed', error: { message: 'invalid config' } }
          : { diagnostics: existsSync(fixtureFindings) ? JSON.parse(readFileSync(fixtureFindings, 'utf8')) : [] };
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

  it("passes the default VITEST0003 gate with positives and findings outside its controls", () => {
    writeLabels("VITEST0003", vitestLabels);
    const vitestPositives = vitestLabels.positives.filter(({ corpus }) => corpus === "vitest");
    const otherFindings = [38, 52, 147, 240].map((line) => ({
      file: "test/unit/test/vi.spec.ts",
      line,
    }));
    writeFileSync(
      join(lab, "findings-vitest.json"),
      JSON.stringify(
        [...vitestPositives, ...otherFindings].map(({ file, line }) => ({
          code: "VITEST0003",
          location: { path: file, line },
          message: "Test has no assertion",
        })),
      ),
    );
    const { status, stdout, stderr } = run("precision", "--code", "VITEST0003");
    expect(stdout, stderr).toContain("| vitest |");
    expect(stdout).toMatch(/Controls reported: 0\/[1-9]/);
    expect(status, stdout + stderr).toBe(0);
  });

  it("rejects conflicting shared Rule options before scanning corpora", () => {
    for (const [code, through] of [
      ["PKG0014", "b.ts"],
      ["PKG0015", "c.ts"],
    ]) {
      writeLabels(code, {
        rule: "package/chokepoints",
        declarations: { vitehub: { options: { chokepoints: [{ protects: "a", through }] } } },
      });
    }
    const { status, stderr, stdout } = run("precision", "--all", "--corpus", "vitehub");
    expect(status).toBe(1);
    expect(stderr).toMatch(/Conflicting declarations for vitehub.*PKG0014 and PKG0015/);
    expect(stdout).not.toContain("| Corpus |");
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
      positives: [{ corpus: "vitehub", file: "positive.ts", line: 1 }],
      controls: [
        { corpus: "vitehub", file: "control.ts" },
        { corpus: "vitesse", file: "clean.ts" },
      ],
    });
    writeLabels("TEST0002", { positives: [{ corpus: "vitesse", file: "missing.ts", line: 1 }] });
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

  it("reads every shape file of a code", () => {
    writeLabels("TEST0001", { controls: [{ corpus: "vitehub", file: "control.ts" }] });
    writeLabels(
      "TEST0001",
      { positives: [{ corpus: "vitesse", file: "missing.ts", line: 1 }] },
      "new",
    );
    const { status, stdout } = run("precision", "--all", "--corpus", "vitehub,vitesse");
    expect(status).toBe(1);
    expect(stdout).toContain("| TEST0001 | test/TEST0001 | 0/1 | 0/1 | 0 | 0 | FAIL |");
    expect(stdout).toContain("TEST0001 MISSED vitesse missing.ts");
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

  it.each([
    {
      code: "PKG0015",
      labels: chokepointLabels,
      expected: 'Chokepoint for "oxc-walker": no runtime imports.',
      unrelated: 'Chokepoint for "cac": no runtime imports.',
    },
    {
      code: "PKG0017",
      labels: boundaryLabels,
      expected: 'Area "rules" ("src/rules/**") matches no file.',
      unrelated: 'Area "stale" ("src/stale/**") matches no file.',
    },
  ])("matches $code positives to the named project declaration", (testCase) => {
    const positives = testCase.labels.positives.filter((label) => label.corpus === "doctor");
    const site = { corpus: "doctor", file: "" };
    const finding = { ...site, message: testCase.unrelated };
    expect(positives).toHaveLength(1);
    expect(checkLabels({ positives }, [finding]).ok).toBe(false);
    expect(checkLabels({ positives }, [site]).ok).toBe(false);
    expect(checkLabels({ positives }, [{ ...site, message: testCase.expected }]).ok).toBe(true);
    expect(checkLabels({ controls: [site] }, [finding]).ok).toBe(false);
  });
});

describe("label shape files", () => {
  const file = (shape: string, labels: object) => ({
    shape,
    labels: { rule: "vue/a", positives: [], controls: [], ...labels },
  });

  it("joins positives, controls and declarations from every shape file", () => {
    expect(
      mergeLabels("VUE0001", [
        file("a", {
          positives: [{ corpus: "elk", file: "a.vue", line: 1 }],
          declarations: { elk: { guards: ["g1"], options: { max: 1 } } },
        }),
        file("b", {
          controls: [{ corpus: "elk", file: "b.vue" }],
          declarations: { elk: { guards: ["g2"], options: { max: 1 } } },
        }),
      ]),
    ).toEqual({
      code: "VUE0001",
      rule: "vue/a",
      positives: [{ corpus: "elk", file: "a.vue", line: 1 }],
      controls: [{ corpus: "elk", file: "b.vue" }],
      declarations: { elk: { guards: ["g1", "g2"], options: { max: 1 } } },
    });
  });

  it.each([
    ["another Rule", file("b", { rule: "vue/b" }), "rule vue/b differs from a.json's vue/a"],
    ["another analysis", file("b", { analysis: "dead-code" }), "analysis differs"],
    ["an audit block", file("b", { audit: {} }), "verdicts live in perf/verdicts"],
    [
      "conflicting options",
      file("b", { declarations: { elk: { options: { max: 2 } } } }),
      "declarations.elk.options differ",
    ],
  ])("rejects a shape file with %s", (_name, second, message) => {
    const first = file("a", { declarations: { elk: { options: { max: 1 } } } });
    expect(() => mergeLabels("VUE0001", [first, second])).toThrow(message);
  });

  it("requires shapes to agree on whether they name an analysis in either order", () => {
    const declared = file("a", { analysis: "dead-code" });
    const omitted = file("b", {});
    expect(() => mergeLabels("DEAD0001", [declared, omitted])).toThrow("analysis differs");
    expect(() => mergeLabels("DEAD0001", [omitted, declared])).toThrow("analysis differs");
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

  it.each([13, 41])("orders %i findings on one line the same in any input order", (count) => {
    const all = Array.from({ length: count }, (_, index) => ({
      corpus: "doctor",
      file: "a.vue",
      line: 9,
      column: index % 3,
      message: index % 2 ? `color ${index}` : `colo\u0301r ${index}`,
    }));
    all.push({ ...all[0], message: "col\u00f3r 0" });
    const first = sampleFindings(all, "seed");
    expect(sampleFindings([...all].reverse(), "seed")).toEqual(first);
    if (count > 20) expect(sampleFindings(all, "other")).not.toEqual(first);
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

describe("unmeasured codes", () => {
  it("names what the labels lack", () => {
    expect(unmeasuredReason({ positives: [], controls: [] })).toBe("no positives or controls");
    expect(unmeasuredReason({ positives: [], controls: [1] })).toBe("no positives");
    expect(unmeasuredReason({ positives: [1], controls: [] })).toBe("no controls");
    expect(unmeasuredReason({ positives: [1], controls: [1] })).toBeUndefined();
  });

  it("shows a code with empty labels as unmeasured, not ok", () => {
    const row = (positives: unknown[], controls: unknown[]) =>
      precisionTable([
        {
          labels: { code: "X0001", rule: "x/y" },
          findings: [],
          checked: { positives, controls, ok: true } as never,
          unchecked: [],
        },
      ]);
    expect(row([], [])).toContain("| unmeasured |");
    expect(row([{ reported: true }], [{ reported: [] }])).toContain("| ok |");
  });
});

describe("declarations in precision config", () => {
  const labels: Parameters<typeof precisionConfig>[0] = [
    {
      code: "PKG0014",
      rule: "package/chokepoints",
      declarations: { doctor: { options: { chokepoints: [{ protects: "a", through: "b.ts" }] } } },
    },
    {
      code: "NITRO0038",
      rule: "nitro/security/require-declared-guard",
      declarations: { vitehub: { guards: [{ routes: "/api/**", guard: "requireUser" }] } },
    },
  ];

  it("adds a corpus's guards and rule options only for that corpus", () => {
    expect(precisionConfig(labels, undefined, "doctor").rules).toEqual({
      "package/chokepoints": ["warn", { chokepoints: [{ protects: "a", through: "b.ts" }] }],
      "nitro/security/require-declared-guard": "warn",
    });
    expect(precisionConfig(labels, undefined, "vitehub")).toMatchObject({
      guards: [{ routes: "/api/**", guard: "requireUser" }],
    });
    expect(precisionConfig(labels, undefined)).not.toHaveProperty("guards");
  });

  it("accepts equivalent options and rejects conflicts between codes sharing a Rule", () => {
    const shared = [
      {
        code: "PKG0014",
        rule: "package/chokepoints",
        declarations: { doctor: { options: { protects: "a", through: "b.ts" } } },
      },
      {
        code: "PKG0015",
        rule: "package/chokepoints",
        declarations: { doctor: { options: { through: "b.ts", protects: "a" } } },
      },
    ];
    expect(precisionConfig(shared, undefined, "doctor").rules).toEqual({
      "package/chokepoints": ["warn", { protects: "a", through: "b.ts" }],
    });
    shared[1].declarations.doctor.options.through = "c.ts";
    expect(() => precisionConfig(shared, undefined, "doctor")).toThrow(
      /doctor.*package\/chokepoints.*PKG0014.*PKG0015/,
    );
    expect(precisionConfig(shared, undefined, "vitehub").rules).toEqual({
      "package/chokepoints": "warn",
    });
  });
});
