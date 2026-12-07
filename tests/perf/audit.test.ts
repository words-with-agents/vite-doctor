import { spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  noChainedTypeAssertions,
  typescriptRulePack,
} from "../../src/rule-packs/typescript/index.ts";
import {
  auditRows,
  auditTable,
  inventoryMismatches,
  overMaxFalse,
  unreadClusters,
  validateAudit,
} from "../../perf/audit.mjs";
import {
  labelsInPreset,
  precisionConfig,
  precisionRules,
  precisionTable,
} from "../../perf/precision.mjs";

const cluster = {
  shape: "defineProps destructure with a default",
  corpus: "elk",
  findings: 10,
  read: 8,
  correct: 5,
  debatable: 2,
  false: 1,
};
const audit = { doctor: "349f58c", preset: "auto" as const, clusters: [cluster] };

describe("audit validation", () => {
  it("accepts a consistent block", () => {
    expect(() => validateAudit(audit, "VUE0036 audit")).not.toThrow();
  });

  it.each([
    ["a missing sha", { ...audit, doctor: "main" }, "doctor must be"],
    ["an unknown preset", { ...audit, preset: "loose" }, "preset must be"],
    ["no clusters", { ...audit, clusters: [] }, "non-empty"],
    ["an empty shape", { ...audit, clusters: [{ ...cluster, shape: " " }] }, "shape"],
    ["a fractional count", { ...audit, clusters: [{ ...cluster, false: 0.5 }] }, "false must be"],
    [
      "reading more than found",
      { ...audit, clusters: [{ ...cluster, read: 11 }] },
      "read 11 of 10",
    ],
    ["verdicts that miss read", { ...audit, clusters: [{ ...cluster, correct: 4 }] }, "add up"],
    ["an unknown corpus", { ...audit, clusters: [{ ...cluster, corpus: "elkk" }] }, "elkk"],
  ])("rejects %s", (_name, value, message) => {
    expect(() => validateAudit(value, "VUE0036 audit", (name) => name === "elk")).toThrow(message);
  });
});

describe("audit rows", () => {
  const unread = { ...cluster, findings: 3, read: 0, correct: 0, debatable: 0, false: 0 };
  const labelsList = [
    {
      code: "VUE0037",
      audit: { ...audit, clusters: [cluster, { ...cluster, corpus: "vitesse" }] },
    },
    { code: "VUE0036" },
    {
      code: "TS0015",
      audit: { ...audit, clusters: [unread] },
    },
  ];

  it("sums clusters per code, skips codes without an audit, and lists unread clusters", () => {
    expect(auditRows(labelsList)).toEqual([
      {
        code: "TS0015",
        findings: 3,
        read: 0,
        correct: 0,
        debatable: 0,
        false: 0,
        falsePercent: undefined,
        unread: [unread],
      },
      {
        code: "VUE0037",
        findings: 20,
        read: 16,
        correct: 10,
        debatable: 4,
        false: 2,
        falsePercent: 12.5,
        unread: [],
      },
    ]);
  });

  it("weights each cluster's false share by its findings", () => {
    const [row] = auditRows([
      {
        code: "DS0003",
        audit: {
          ...audit,
          clusters: [
            { ...cluster, findings: 100, read: 10, correct: 9, debatable: 0, false: 1 },
            { ...cluster, findings: 10, read: 10, correct: 10, debatable: 0, false: 0 },
            unread,
          ],
        },
      },
    ]);
    expect(row).toMatchObject({ findings: 113, read: 20, false: 1 });
    expect(row.falsePercent).toBeCloseTo((10 / 110) * 100, 8);
  });

  it("flags codes over the false rate and leaves unread codes out", () => {
    const rows = auditRows(labelsList);
    expect(overMaxFalse(rows, 2).map((row) => row.code)).toEqual(["VUE0037"]);
    expect(overMaxFalse(rows, 12.5)).toEqual([]);
  });

  it("fails a rate above the limit even when the table rounds it down to the limit", () => {
    const rows = [49, 50].flatMap((read) =>
      auditRows([
        {
          code: `TS00${read}`,
          audit: {
            ...audit,
            clusters: [{ ...cluster, findings: read, read, correct: read - 1, debatable: 0 }],
          },
        },
      ]),
    );
    expect(auditTable(rows)).toContain("| TS0049 | 49 | 49 | 48 | 0 | 1 | 2.0% |");
    expect(overMaxFalse(rows, 2).map((row) => row.code)).toEqual(["TS0049"]);
  });

  it("prints one table row per code, with a dash when nothing was read, then the unread clusters", () => {
    const table = auditTable(auditRows(labelsList));
    expect(table).toContain("| VUE0037 | 20 | 16 | 10 | 4 | 2 | 12.5% |");
    expect(table).toContain("| TS0015 | 3 | 0 | 0 | 0 | 0 | - |");
    expect(table).toContain(
      "Unread clusters:\n- TS0015 defineProps destructure with a default (elk): 3 unread",
    );
  });
});

describe("audit against an inventory", () => {
  const labels = [
    {
      code: "VUE0036",
      audit: {
        ...audit,
        clusters: [
          { ...cluster, corpus: "elk", findings: 6, read: 6, correct: 6, debatable: 0, false: 0 },
          { ...cluster, corpus: "elk", findings: 4, read: 0, correct: 0, debatable: 0, false: 0 },
          { ...cluster, corpus: "koel", findings: 2, read: 2, correct: 2, debatable: 0, false: 0 },
          { ...cluster, corpus: "sink", findings: 3, read: 3, correct: 3, debatable: 0, false: 0 },
        ],
      },
    },
    { code: "VUE0037" },
  ];
  const finding = (code: string, corpus: string, n: number) =>
    Array.from({ length: n }, () => ({ code, corpus }));
  const inventory = {
    corpora: [
      { name: "elk" },
      { name: "koel" },
      { name: "vitest" },
      { name: "sink", error: "boom" },
    ],
    findings: [
      ...finding("VUE0036", "elk", 10),
      ...finding("VUE0036", "koel", 3),
      ...finding("VUE0037", "vitest", 1),
      ...finding("VUE0036", "sink", 1),
    ],
  };

  it("compares each code × corpus count, sums clusters, and skips corpora the run lost", () => {
    expect(inventoryMismatches(labels, inventory)).toEqual([
      { code: "VUE0036", corpus: "koel", inventory: 3, audit: 2 },
      { code: "VUE0037", corpus: "vitest", inventory: 1, audit: 0 },
    ]);
  });

  it("counts audit rows the run no longer reports", () => {
    expect(inventoryMismatches(labels, { ...inventory, findings: [] })).toEqual([
      { code: "VUE0036", corpus: "elk", inventory: 0, audit: 10 },
      { code: "VUE0036", corpus: "koel", inventory: 0, audit: 2 },
    ]);
  });

  it("lists clusters with unread findings for the selected codes only", () => {
    expect(
      unreadClusters(labels, new Set(["VUE0036"])).map((entry) => [entry.code, entry.corpus]),
    ).toEqual([["VUE0036", "elk"]]);
    expect(unreadClusters(labels, new Set(["VUE0037"]))).toEqual([]);
  });
});

describe("audit inventory CLI", () => {
  let lab: string;
  const writeLabel = (code: string, rule: string) =>
    writeFileSync(
      join(lab, "perf", "labels", `${code}.json`),
      JSON.stringify({
        code,
        rule,
        audit: {
          ...audit,
          clusters: [{ ...cluster, findings: 2, read: 2, correct: 2, debatable: 0, false: 0 }],
        },
      }),
    );
  const run = (...args: string[]) => {
    const output = join(lab, "stdout.txt");
    const fd = openSync(output, "w");
    try {
      const { status, stderr } = spawnSync(
        process.execPath,
        [join(lab, "perf", "lab.mjs"), "audit", ...args],
        {
          encoding: "utf8",
          env: { ...process.env, PERF_LAB_DIR: lab },
          stdio: ["ignore", fd, "pipe"],
        },
      );
      return { status, stderr, stdout: readFileSync(output, "utf8") };
    } finally {
      closeSync(fd);
    }
  };
  const inventory = (findings: { code: string; corpus: string; file: string }[]) => {
    const file = join(lab, "inventory.json");
    writeFileSync(
      file,
      JSON.stringify({
        label: "test",
        doctor: "1234567",
        preset: "auto",
        corpora: [{ name: "elk" }],
        findings,
      }),
    );
    return file;
  };

  beforeEach(() => {
    lab = mkdtempSync(join(tmpdir(), "doctor-audit-"));
    mkdirSync(join(lab, "perf", "labels"), { recursive: true });
    for (const file of [
      "audit.mjs",
      "corpora.json",
      "inventory.mjs",
      "lab.mjs",
      "precision.mjs",
      "prepare.mjs",
    ]) {
      copyFileSync(new URL(`../../perf/${file}`, import.meta.url), join(lab, "perf", file));
    }
    symlinkSync(
      fileURLToPath(new URL("../../node_modules", import.meta.url)),
      join(lab, "node_modules"),
      "junction",
    );
    mkdirSync(join(lab, "dist"));
    writeFileSync(join(lab, "dist", "cli.mjs"), "");
    writeFileSync(
      join(lab, "package.json"),
      JSON.stringify({ exports: { "./rule-packs/typescript": "./dist/typescript.mjs" } }),
    );
    writeFileSync(
      join(lab, "dist", "typescript.mjs"),
      `export const pack = ${JSON.stringify({
        name: "typescript",
        rules: [noChainedTypeAssertions].map((rule) => ({ meta: { id: rule.meta.id } })),
        presets: { recommended: [], strict: [noChainedTypeAssertions.meta.id] },
      })};`,
    );
    writeLabel("TS0001", noChainedTypeAssertions.meta.id);
    writeLabel("DOC0022", "doctor/inventory/unresolved-runtime");
  });
  afterEach(() => rmSync(lab, { recursive: true, force: true }));

  it("fails on a zero-hit core diagnostic but ignores the strict-only rule's rows", () => {
    const { status, stderr, stdout } = run("--inventory", inventory([]));
    expect(status, stderr).toBe(1);
    expect(stdout).toContain("DOC0022 elk: inventory 0, audit 2");
    expect(stdout).not.toContain("TS0001 elk: inventory 0, audit 2");
  });

  it("passes equal counts without claiming the inventory's findings were read", () => {
    const { status, stderr, stdout } = run(
      "--inventory",
      inventory(["new-a.ts", "new-b.ts"].map((file) => ({ code: "DOC0022", corpus: "elk", file }))),
    );
    expect(status, stderr).toBe(0);
    expect(stdout).toContain("Audit counts match");
    expect(stdout).toContain("This does not verify that individual inventory findings were read.");
    expect(stdout).not.toContain("every finding in it was read");
  });

  it("rejects an empty inventory path rather than omitting the gate", () => {
    const { status, stderr } = run("--inventory", "");
    expect(status).toBe(1);
    expect(stderr).toContain("--inventory requires a non-empty path");
  });
});

describe("precision config", () => {
  const labelsList = [
    { code: "VUE0001", rule: "vue/a" },
    { code: "DEAD0001", rule: "workspace/b", analysis: "dead-code" },
    { code: "VUE0002", rule: "vue/a" },
  ];

  it("forces every labeled Rule on strict without a preset", () => {
    expect(precisionConfig(labelsList, undefined)).toEqual({
      extends: "strict",
      analyses: ["dead-code"],
      rules: { "vue/a": "warn", "workspace/b": "warn" },
    });
    expect(precisionRules(labelsList, undefined)).toEqual(["vue/a", "workspace/b"]);
  });

  it("only extends the preset, so a code the preset dropped stops firing", () => {
    expect(precisionConfig([{ code: "VUE0001", rule: "vue/a" }], "auto")).toEqual({
      extends: "auto",
    });
    expect(precisionRules(labelsList, "auto")).toEqual([]);
  });
});

describe("labels in preset", () => {
  it.each(["auto", "strict"] as const)("keeps TS0001 out of the %s precision gate", (preset) => {
    const labels = [{ code: "TS0001", rule: noChainedTypeAssertions.meta.id }];
    expect(labelsInPreset(labels, [typescriptRulePack], preset)).toEqual({
      checked: [],
      skipped: labels,
    });
    expect(precisionRules(labels, undefined)).toEqual([noChainedTypeAssertions.meta.id]);
  });

  const rule = (id: string) => ({ meta: { id } });
  const packs = [
    {
      rules: [rule("ts/a"), rule("ts/b")],
      presets: { recommended: ["ts/a"], strict: ["ts/a", "ts/b"] },
    },
    { rules: [rule("vue/c")], presets: { recommended: ["vue/c"] } },
    {
      rules: [rule("package/no-shadowed-doctor-script")],
      presets: {
        recommended: ["package/no-shadowed-doctor-script"],
        strict: ["package/no-shadowed-doctor-script"],
      },
      activation: false,
    },
  ];
  const labels = [
    { code: "TS1", rule: "ts/a" },
    { code: "TS2", rule: "ts/b" },
    { code: "VUE3", rule: "vue/c" },
    { code: "DOC4", rule: "workspace/d" },
    { code: "PKG0010", rule: "package/no-shadowed-doctor-script" },
  ];

  it("skips a code its preset leaves off, so a strict-only code is not checked under auto", () => {
    expect(labelsInPreset(labels, packs, "auto")).toEqual({
      checked: [labels[0], labels[2], labels[3]],
      skipped: [labels[1], labels[4]],
    });
  });

  it("falls back to recommended for a pack without a strict preset", () => {
    expect(labelsInPreset(labels, packs, "strict")).toEqual({
      checked: labels.slice(0, 4),
      skipped: [labels[4]],
    });
  });

  it("can exclude unshipped Rules from the preset gate without changing precision's default", () => {
    expect(labelsInPreset(labels, packs, "auto", { includeWorkspaceAnalyses: false })).toEqual({
      checked: [labels[0], labels[2]],
      skipped: [labels[1], labels[3], labels[4]],
    });
  });
});

describe("precision table", () => {
  it("prints one row per code with its verdict", () => {
    const ok = { positives: [{ reported: true }], controls: [{ reported: [] }], ok: true };
    const bad = { positives: [], controls: [{ reported: [{}] }], ok: false };
    const table = precisionTable([
      { labels: { code: "VUE0036", rule: "vue/a" }, findings: [{}], checked: ok, unchecked: [] },
      { labels: { code: "VUE0037", rule: "vue/b" }, findings: [], checked: bad, unchecked: [] },
    ] as never);
    expect(table).toContain("| VUE0036 | vue/a | 1/1 | 0/1 | 0 | 1 | ok |");
    expect(table).toContain("| VUE0037 | vue/b | 0/0 | 1/1 | 0 | 0 | FAIL |");
  });
});
