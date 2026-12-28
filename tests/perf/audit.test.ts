import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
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
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  noChainedTypeAssertions,
  typescriptRulePack,
} from "../../src/rule-packs/typescript/index.ts";
import {
  labelsInPreset,
  precisionConfig,
  precisionRules,
  precisionTable,
} from "../../perf/precision.mjs";
import {
  auditTable,
  findingEvidence,
  joinVerdicts,
  mergeVerdicts,
  overMaxFalse,
  parseVerdict,
  parseVerdictFile,
  todoEntry,
} from "../../perf/verdicts.mjs";

const sha = "a".repeat(40);
const corpus = { name: "elk", sha, prepared: false, coverage: "complete" };
const key = {
  corpus: "elk",
  code: "VUE0036",
  file: "app/a.vue",
  line: 4,
  column: 7,
  message: "m",
};
const verdict = {
  ...key,
  evidence: findingEvidence(key, sha),
  verdict: "correct" as const,
  cluster: "props destructured with a default",
  reason: "the default is lost on re-render",
  reader: "r11-elk",
  doctor: "349f58c",
};

describe("verdict lines", () => {
  it("keeps the verdict fields of a todo line and drops the rest", () => {
    expect(
      parseVerdict({ ...verdict, rule: "vue/a", source: [{ line: 4, text: "x" }] }, "stdin:1"),
    ).toEqual(verdict);
  });

  it("accepts a code whose pack prefix has a digit", () => {
    expect(parseVerdict({ ...verdict, code: "H30007" }, "stdin:1").code).toBe("H30007");
  });

  it.each([
    ["an unknown verdict", { verdict: "wrong" }, "verdict must be correct, debatable, false"],
    ["no reason", { reason: " " }, "reason must be"],
    ["no message", { message: undefined }, "message must be"],
    ["invalid evidence", { evidence: "fake" }, "evidence must be"],
    ["no reader", { reader: undefined }, "reader must be"],
    ["a branch for doctor", { doctor: "main" }, "doctor must be"],
    ["a fractional line", { line: 1.5 }, "line must be"],
    ["no code", { code: "vue" }, "code must be"],
  ])("rejects %s", (_name, change, message) => {
    expect(() => parseVerdict({ ...verdict, ...change }, "stdin:1")).toThrow(message);
  });

  it("rejects a second verdict for one finding and a line in another code's file", () => {
    const line = JSON.stringify(verdict);
    const file = { corpus: "elk", code: "VUE0036", where: "elk/VUE0036.jsonl" };
    expect(parseVerdictFile(`${line}\n\n`, file)).toEqual([verdict]);
    expect(() => parseVerdictFile(`${line}\n${line}\n`, file)).toThrow(
      "elk/VUE0036.jsonl:2: a second verdict",
    );
    expect(() => parseVerdictFile(line, { ...file, code: "VUE0037" })).toThrow(
      "belongs in its own file",
    );
  });

  it("replaces a finding's verdict and sorts lines by position", () => {
    const later = { ...verdict, line: 9 };
    const { text, replaced } = mergeVerdicts(
      [later, verdict],
      [{ ...verdict, verdict: "false", reason: "re-read" }],
    );
    expect(replaced).toBe(1);
    expect(
      text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([{ ...verdict, verdict: "false", reason: "re-read" }, later]);
  });
});

describe("audit from verdicts", () => {
  const finding = (code: string, line: number, corpus = "elk") => ({
    corpus,
    code,
    file: "app/a.vue",
    line,
    column: 7,
    message: "m",
  });
  const inventory = {
    corpora: [corpus, { name: "koel", error: "boom" }],
    findings: [
      finding("VUE0036", 4),
      finding("VUE0036", 5),
      finding("VUE0036", 6),
      finding("VUE0037", 1),
      finding("VUE0037", 2),
      finding("VUE0036", 1, "koel"),
    ],
  };
  const verdicts = [
    verdict,
    { ...verdict, line: 5, verdict: "false" as const },
    { ...verdict, line: 99 },
    { ...verdict, corpus: "koel", line: 1 },
    { ...verdict, corpus: "sink" },
    { ...verdict, code: "VUE0037", line: 1, verdict: "debatable" as const },
    { ...verdict, code: "VUE0037", line: 2 },
  ];

  it("counts read findings per code, leaves the rest unread, and lists stale verdicts", () => {
    const { rows, unread, stale } = joinVerdicts(inventory, verdicts);
    expect(rows).toEqual([
      {
        code: "VUE0036",
        findings: 3,
        read: 2,
        unread: 1,
        correct: 1,
        debatable: 0,
        false: 1,
        falsePercent: 50,
      },
      {
        code: "VUE0037",
        findings: 2,
        read: 2,
        unread: 0,
        correct: 1,
        debatable: 1,
        false: 0,
        falsePercent: 0,
      },
    ]);
    expect(unread).toEqual([finding("VUE0036", 6)]);
    expect(stale).toEqual([{ ...verdict, line: 99 }]);
  });

  it("tells findings at one position apart by message, and a reworded finding is unread", () => {
    const { rows, stale } = joinVerdicts(
      {
        corpora: [corpus],
        findings: [finding("VUE0036", 4), { ...finding("VUE0036", 4), message: "reworded" }],
      },
      [verdict, { ...verdict, column: 8 }],
    );
    expect(rows[0]).toMatchObject({ read: 1, unread: 1 });
    expect(stale).toEqual([{ ...verdict, column: 8 }]);
  });

  it("reuses verdicts across builds and site ordering, not across changes in evidence", () => {
    const sites = [
      { file: "b.vue", line: 2, message: "site" },
      { file: "c.vue", line: 3, message: "another site" },
    ];
    const grouped = { ...key, code: "DS0002", severity: "warn", confidence: "proven", sites };
    const read = { ...verdict, code: grouped.code, evidence: findingEvidence(grouped, sha) };
    const join = (finding: typeof grouped, pin = sha, stored = read) =>
      joinVerdicts({ corpora: [{ ...corpus, sha: pin }], findings: [finding] }, [stored]);

    expect(
      join({ ...grouped, sites: sites.toReversed() }, sha, { ...read, doctor: "1234567" }).unread,
    ).toEqual([]);
    for (const change of [
      { severity: "error" },
      { confidence: "heuristic-high" },
      { sites: [...sites, { file: "d.vue", line: 7, message: "new site" }] },
    ]) {
      const changed = { ...grouped, ...change };
      expect(join(changed)).toMatchObject({ unread: [changed], stale: [read] });
    }
    expect(join(grouped, "b".repeat(40))).toMatchObject({ unread: [grouped], stale: [read] });
    const migrated = { ...read, evidence: undefined };
    expect(join(grouped, sha, migrated)).toMatchObject({ unread: [grouped], stale: [migrated] });
  });

  it("flags codes over the false rate and prints one row per code", () => {
    const { rows } = joinVerdicts(inventory, verdicts);
    expect(overMaxFalse(rows, 2).map((row) => row.code)).toEqual(["VUE0036"]);
    expect(auditTable(rows)).toContain("| VUE0036 | 3 | 2 | 1 | 1 | 0 | 1 | 50.0% |");
  });

  it("gives a reader the source line with one line around it and each grouped site's line", () => {
    const sources: Record<string, string> = { "a.vue": "one\ntwo\nthree", "b.vue": "x\ny" };
    const entry = todoEntry(
      {
        corpus: "elk",
        code: "DS0002",
        file: "a.vue",
        line: 1,
        column: 1,
        message: "m",
        sites: [{ file: "b.vue", line: 2, column: 1, message: "site" }],
      },
      "349f58c",
      (file) => sources[file],
      sha,
    );
    expect(entry).toMatchObject({
      doctor: "349f58c",
      source: [
        { line: 1, text: "one" },
        { line: 2, text: "two" },
      ],
      sites: [{ file: "b.vue", line: 2, text: "y" }],
    });
  });
});

describe("audit and verdicts CLI", () => {
  let lab: string;
  let checkout: string;
  let pin: string;
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: checkout,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const commitSource = (source: string) => {
    writeFileSync(join(checkout, "app", "a.vue"), source);
    git("add", "app/a.vue");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--quiet",
      "-m",
      "Source",
    );
    return git("rev-parse", "HEAD");
  };
  const run = (args: string[], input?: string) => {
    const stdin = join(lab, "stdin.txt");
    if (input !== undefined) writeFileSync(stdin, input);
    const output = join(lab, "stdout.txt");
    const fd = openSync(output, "w");
    const inputFd = input === undefined ? undefined : openSync(stdin, "r");
    try {
      const { status, stderr } = spawnSync(
        process.execPath,
        [join(lab, "perf", "lab.mjs"), ...args],
        {
          encoding: "utf8",
          env: { ...process.env, PERF_LAB_DIR: lab },
          stdio: [inputFd ?? "ignore", fd, "pipe"],
        },
      );
      return { status, stderr, stdout: readFileSync(output, "utf8") };
    } finally {
      if (inputFd !== undefined) closeSync(inputFd);
      closeSync(fd);
    }
  };
  const findings = [
    { corpus: "elk", code: "VUE0036", file: "app/a.vue", line: 4, column: 7, message: "m" },
    { corpus: "elk", code: "VUE0036", file: "app/a.vue", line: 5, column: 1, message: "n" },
  ];
  let inventory: string;

  beforeEach(() => {
    lab = mkdtempSync(join(tmpdir(), "doctor-audit-"));
    mkdirSync(join(lab, "perf", "labels"), { recursive: true });
    for (const file of [
      "verdicts.mjs",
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
    checkout = join(lab, "corpora", "elk");
    mkdirSync(join(checkout, "app"), { recursive: true });
    git("init", "--quiet");
    pin = commitSource("1\n2\n3\n4\n5\n6\n");
    inventory = join(lab, "inventory.json");
    writeFileSync(
      inventory,
      JSON.stringify({
        label: "test",
        doctor: "1234567",
        preset: "auto",
        corpora: [{ ...corpus, sha: pin }],
        findings,
      }),
    );
  });
  afterEach(() => rmSync(lab, { recursive: true, force: true }));

  it("lists unread findings, records verdicts for them, and passes once every finding is read", () => {
    const before = run(["audit", "--inventory", inventory]);
    expect(before.status, before.stderr).toBe(1);
    expect(before.stdout).toContain("2 findings in 1 codes have no verdict");
    expect(run(["audit", "--inventory", inventory, "--allow-unread"]).status).toBe(0);

    const todo = run(["verdicts", "todo", "--inventory", inventory, "--code", "VUE0036"]);
    const entries = todo.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      file: "app/a.vue",
      line: 4,
      doctor: "1234567",
      evidence: findingEvidence(findings[0], pin),
      source: [
        { line: 3, text: "3" },
        { line: 4, text: "4" },
        { line: 5, text: "5" },
      ],
    });
    const read = entries
      .map((entry) =>
        JSON.stringify({ ...entry, verdict: "correct", cluster: "c", reason: "r", reader: "t" }),
      )
      .join("\n");
    const added = run(["verdicts", "add"], read);
    expect(added.status, added.stderr).toBe(0);
    const file = join(lab, "perf", "verdicts", "elk", "VUE0036.jsonl");
    expect(
      readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual(
      findings.map((key) => ({
        ...key,
        evidence: findingEvidence(key, pin),
        verdict: "correct",
        cluster: "c",
        reason: "r",
        reader: "t",
        doctor: "1234567",
      })),
    );
    expect(run(["verdicts", "todo", "--inventory", inventory]).stdout).toBe("");
    const after = run(["audit", "--inventory", inventory]);
    expect(after.status, after.stderr).toBe(0);
    expect(after.stdout).toContain("| VUE0036 | 2 | 2 | 0 | 2 | 0 | 0 | 0.0% |");

    const changed = { ...findings[0], severity: "error" };
    const original = JSON.parse(readFileSync(inventory, "utf8"));
    writeFileSync(inventory, JSON.stringify({ ...original, findings: [changed, findings[1]] }));
    const changedAudit = run(["audit", "--inventory", inventory]);
    expect(changedAudit.status, changedAudit.stderr).toBe(1);
    expect(changedAudit.stdout).toContain("| VUE0036 | 2 | 1 | 1 | 1 | 0 | 0 | 0.0% |");
    const reread = run(["verdicts", "todo", "--inventory", inventory]);
    expect(JSON.parse(reread.stdout)).toMatchObject({
      ...changed,
      evidence: findingEvidence(changed, pin),
    });
  });

  it("shows source from the saved inventory pin after the lab checkout is repinned", () => {
    expect(commitSource("1\n2\n3\nnew source\n5\n6\n")).not.toBe(pin);
    const { status, stderr, stdout } = run(["verdicts", "todo", "--inventory", inventory]);
    expect(status, stderr).toBe(0);
    expect(JSON.parse(stdout.trim().split("\n")[0])).toMatchObject({
      evidence: findingEvidence(findings[0], pin),
      source: [
        { line: 3, text: "3" },
        { line: 4, text: "4" },
        { line: 5, text: "5" },
      ],
    });
  });

  it("refuses to emit a todo entry when the inventory pin is unavailable", () => {
    const original = JSON.parse(readFileSync(inventory, "utf8"));
    writeFileSync(inventory, JSON.stringify({ ...original, corpora: [corpus] }));
    const { status, stderr, stdout } = run(["verdicts", "todo", "--inventory", inventory]);
    expect(status).toBe(1);
    expect(stderr).toContain(`elk: inventory pin ${sha} is not available`);
    expect(stdout).toBe("");
  });

  it("shows snippets from pinned files larger than one MiB", () => {
    const largePin = commitSource(`1\n2\n3\n4\n5\n6\n${"padding\n".repeat(150_000)}`);
    const saved = JSON.parse(readFileSync(inventory, "utf8"));
    saved.corpora[0].sha = largePin;
    writeFileSync(inventory, JSON.stringify(saved));

    const { status, stderr, stdout } = run(["verdicts", "todo", "--inventory", inventory]);
    expect(status, stderr).toBe(0);
    const entries = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      evidence: findingEvidence(findings[0], largePin),
      source: [
        { line: 3, text: "3" },
        { line: 4, text: "4" },
        { line: 5, text: "5" },
      ],
    });
  });

  it("fails over the false rate and lists stale verdicts on request", () => {
    const record = { ...verdict, evidence: findingEvidence(verdict, pin) };
    mkdirSync(join(lab, "perf", "verdicts", "elk"), { recursive: true });
    writeFileSync(
      join(lab, "perf", "verdicts", "elk", "VUE0036.jsonl"),
      [
        { ...record, verdict: "false" },
        { ...record, line: 5, column: 1, message: "n" },
        { ...record, file: "app/gone.vue" },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    );
    const { status, stdout } = run(["audit", "--inventory", inventory, "--stale"]);
    expect(status).toBe(1);
    expect(stdout).toContain("FAIL: Over 2% false: VUE0036 50%.");
    expect(stdout).toContain("1 stale verdicts have no matching finding and evidence");
    expect(stdout).toContain(JSON.stringify({ ...record, file: "app/gone.vue" }));
  });

  it("prunes stale verdicts, keeps the others and removes an emptied file", () => {
    const record = { ...verdict, evidence: findingEvidence(verdict, pin) };
    const dir = join(lab, "perf", "verdicts", "elk");
    mkdirSync(dir, { recursive: true });
    const write = (code: string, lines: object[]) =>
      writeFileSync(
        join(dir, `${code}.jsonl`),
        lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
      );
    write("VUE0036", [record, { ...record, file: "app/gone.vue" }]);
    write("VUE0037", [{ ...record, code: "VUE0037" }]);
    const pruned = run(["verdicts", "prune", "--inventory", inventory]);
    expect(pruned.status, pruned.stderr).toBe(0);
    expect(pruned.stdout).toContain("Pruned 2 stale verdicts from 2 files.");
    expect(readFileSync(join(dir, "VUE0036.jsonl"), "utf8")).toBe(`${JSON.stringify(record)}\n`);
    expect(existsSync(join(dir, "VUE0037.jsonl"))).toBe(false);
    const audit = run(["audit", "--inventory", inventory, "--allow-unread"]);
    expect(audit.stdout).not.toContain("stale");
  });

  it("previews and prunes unmatched verdicts only from corpora with complete coverage", () => {
    const records = findings.map((finding) => ({
      ...verdict,
      ...finding,
      evidence: findingEvidence(finding, pin),
    }));
    const stale = { ...records[0], corpus: "nuxt-com", file: "app/gone.vue" };
    const added = run(
      ["verdicts", "add"],
      [...records, stale].map((record) => JSON.stringify(record)).join("\n"),
    );
    expect(added.status, added.stderr).toBe(0);
    const complete = readFileSync(inventory, "utf8");
    const original = JSON.parse(complete);
    writeFileSync(
      inventory,
      JSON.stringify({
        ...original,
        corpora: [
          { ...original.corpora[0], coverage: "incomplete", gaps: ["Nuxt evidence unavailable"] },
          { ...corpus, name: "nuxt-com" },
        ],
        findings: [findings[0]],
      }),
    );
    const elkFile = join(lab, "perf", "verdicts", "elk", "VUE0036.jsonl");
    const elkBefore = readFileSync(elkFile, "utf8");
    const staleFile = join(lab, "perf", "verdicts", "nuxt-com", "VUE0036.jsonl");
    const preview = run(["audit", "--inventory", inventory, "--stale"]);
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain(
      `Prune would remove 1 stale verdicts:\n${readFileSync(staleFile, "utf8")}`,
    );
    expect(preview.stdout).toContain(
      `Prune would keep 1 stale verdicts without complete coverage:\n${elkBefore.split("\n")[1]}`,
    );
    const pruned = run(["verdicts", "prune", "--inventory", inventory]);
    expect(pruned.status, pruned.stderr).toBe(0);
    expect(readFileSync(elkFile, "utf8")).toBe(elkBefore);
    expect(pruned.stdout).toContain("Pruned 1 stale verdicts from 1 files.");
    expect(existsSync(staleFile)).toBe(false);

    writeFileSync(inventory, complete);
    const audit = run(["audit", "--inventory", inventory]);
    expect(audit.status, audit.stdout).toBe(0);
  });

  it("qualifies a pass and lists evidence gaps even with no observed findings", () => {
    const original = JSON.parse(readFileSync(inventory, "utf8"));
    writeFileSync(
      inventory,
      JSON.stringify({
        ...original,
        corpora: [{ ...corpus, coverage: "incomplete", gaps: ["Nuxt evidence unavailable"] }],
        findings: [],
      }),
    );
    const { status, stdout, stderr } = run(["audit", "--inventory", inventory]);
    expect(status, stderr).toBe(0);
    expect(stdout).toContain("Incomplete corpus coverage:\n- elk: Nuxt evidence unavailable");
    expect(stdout).toContain("PASS (observed findings only):");
    expect(stdout).not.toContain("\nPASS:");
  });

  it("rejects new verdicts without evidence", () => {
    const { status, stderr } = run(
      ["verdicts", "add"],
      JSON.stringify({ ...verdict, evidence: undefined }),
    );
    expect(status).toBe(1);
    expect(stderr).toContain("evidence is required; copy it from todo");
    expect(existsSync(join(lab, "perf", "verdicts"))).toBe(false);
  });

  it("rejects a verdict for an unknown corpus without writing anything", () => {
    const { status, stderr } = run(
      ["verdicts", "add"],
      JSON.stringify({ ...verdict, corpus: "elkk" }),
    );
    expect(status).toBe(1);
    expect(stderr).toContain("elkk is not a precision corpus");
    expect(existsSync(join(lab, "perf", "verdicts"))).toBe(false);
  });

  it("validates every label shape and verdict file without corpora", () => {
    rmSync(checkout, { recursive: true });
    rmSync(inventory);
    const labels = join(lab, "perf", "labels", "VUE0036");
    mkdirSync(labels, { recursive: true });
    writeFileSync(
      join(labels, "initial.json"),
      JSON.stringify({
        rule: "vue/props/x",
        positives: [
          { corpus: "elk", file: "a.vue", line: 1 },
          { corpus: "elk", file: "", messagePrefix: "Project finding" },
        ],
        controls: [{ corpus: "elk", file: "" }],
        declarations: { elk: { guards: [] } },
      }),
    );
    const valid = run(["validate"]);
    expect(valid.status, valid.stderr).toBe(0);
    expect(valid.stdout).toContain("1 labeled codes and 0 verdicts are valid.");

    const verdicts = join(lab, "perf", "verdicts", "elk");
    mkdirSync(verdicts, { recursive: true });
    writeFileSync(join(verdicts, "VUE0036.jsonl"), '{"corpus":"elk",\n');
    const malformed = run(["validate"]);
    expect(malformed.status).toBe(1);
    expect(malformed.stderr).toContain("VUE0036.jsonl:1: not a JSON object");
  });

  it.each([
    [{ controls: [{ corpus: "elk" }] }, "controls[0].file must be a string"],
    [
      { positives: [{ corpus: "elk", file: "a.vue" }] },
      "positives[0].line must be a positive integer",
    ],
    [{ controls: "not an array" }, "controls must be an array"],
    [
      { declarations: { elk: { guards: "not an array" } } },
      "declarations.elk.guards must be an array",
    ],
    [{ positives: [{ corpus: "elkk", file: "a.vue", line: 1 }] }, "name unknown corpus elkk"],
    [{ declarations: { elkk: { guards: [] } } }, "name unknown corpus elkk"],
  ])("rejects malformed or unknown-corpus labels %j", (shape, message) => {
    const labels = join(lab, "perf", "labels", "VUE0036");
    mkdirSync(labels, { recursive: true });
    writeFileSync(join(labels, "initial.json"), JSON.stringify({ rule: "vue/props/x", ...shape }));
    const { status, stderr } = run(["validate"]);
    expect(status).toBe(1);
    expect(stderr).toContain(message);
  });

  it("reads a gzipped inventory", () => {
    const zipped = `${inventory}.gz`;
    writeFileSync(zipped, gzipSync(readFileSync(inventory)));
    const { status, stdout } = run(["audit", "--inventory", zipped, "--allow-unread"]);
    expect(status).toBe(0);
    expect(stdout).toContain("| VUE0036 | 2 | 0 | 2 |");
  });

  it("requires an inventory", () => {
    const { status, stderr } = run(["audit"]);
    expect(status).toBe(1);
    expect(stderr).toContain("Expected --inventory <file>");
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
