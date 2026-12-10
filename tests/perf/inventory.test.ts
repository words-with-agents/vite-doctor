import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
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
import { expect, it } from "vite-plus/test";
import { findingSites, inventoryFinding } from "../../perf/inventory.mjs";
import { createReport } from "../../src/core/index.ts";
import { runProjectFixture } from "../../src/core/testkit.ts";
import { noFixedColors, noRawColors } from "../../src/rule-packs/design-system/index.ts";

it("keeps a grouped diagnostic as one finding with its sites, and ignores contextual related locations", async () => {
  const result = await runProjectFixture({
    framework: "vue",
    dependencies: { tailwindcss: "^4.0.0" },
    rules: [noRawColors, noFixedColors],
    files: {
      "src/styles.css": '@import "tailwindcss";',
      "src/App.vue":
        '<template>\n<p class="bg-blue-500" />\n<p class="text-blue-500" />\n</template>',
    },
  });
  expect(result.diagnostics).toHaveLength(1);
  const json = JSON.parse(createReport(result, "json"));
  const finding = inventoryFinding("fixture", json.diagnostics[0]);
  expect(finding).toMatchObject({
    file: "src/App.vue",
    line: 2,
    column: expect.any(Number),
    sites: [{ file: "src/App.vue", line: 3, column: expect.any(Number) }],
  });
  expect(findingSites(finding).map(({ file, line }) => [file, line])).toEqual([
    ["src/App.vue", 2],
    ["src/App.vue", 3],
  ]);
  const stores = ["a.ts", "b.ts"].map((path, index, paths) => ({
    code: "PINIA0001",
    location: { path, line: 1 },
    related: [{ path: paths[1 - index], range: { line: 1 }, message: "Other store" }],
  }));
  expect(
    stores
      .map((store) => inventoryFinding("fixture", store))
      .map(({ file, sites }) => [file, sites]),
  ).toEqual([
    ["a.ts", undefined],
    ["b.ts", undefined],
  ]);
});

it.each([false, true])("preserves per-corpus outcomes (corrupt state: %s)", (corrupt) => {
  const lab = mkdtempSync(join(tmpdir(), "doctor-inventory-"));
  const perf = fileURLToPath(new URL("../../perf/", import.meta.url));
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const head = "1".repeat(40);
  const names = [
    "failed",
    "timeout",
    "wrong-pin",
    ...(corrupt ? ["corrupt"] : []),
    "legacy",
    "install-failed",
    "findings",
    "partial",
  ];
  try {
    cpSync(perf, join(lab, "perf"), { recursive: true });
    symlinkSync(join(repo, "node_modules"), join(lab, "node_modules"), "junction");
    writeFileSync(
      join(lab, "perf", "corpora.json"),
      JSON.stringify(
        names.map((name) => ({
          name,
          sha: name === "wrong-pin" ? "0".repeat(40) : head,
          precision: true,
          campaign: true,
          ...(["legacy", "install-failed"].includes(name)
            ? { local: join(lab, "corpora", name) }
            : {}),
        })),
      ),
    );
    for (const name of names) {
      if (["legacy", "install-failed"].includes(name))
        mkdirSync(join(lab, "corpora", name), { recursive: true });
      const root = join(lab, "prepared", name);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, ".git"), "");
      writeFileSync(
        `${root}.json`,
        name === "corrupt"
          ? "{"
          : JSON.stringify({
              sha: name === "wrong-pin" ? "0".repeat(40) : head,
              ...(name === "legacy" ? {} : { status: name === "install-failed" ? "failed" : "ok" }),
              ...(name === "install-failed"
                ? { reason: "install failed: registry unavailable" }
                : {}),
              install:
                name === "install-failed"
                  ? { status: "failed", reason: "registry unavailable" }
                  : { status: "ok" },
              nuxtApps: [],
            }),
      );
    }
    mkdirSync(join(lab, "dist"));
    writeFileSync(join(lab, "dist", "cli.mjs"), "");
    const preload = join(lab, "fixture.mjs");
    writeFileSync(
      preload,
      `
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      import { basename } from 'node:path';
      childProcess.execFileSync = (command, args) => {
        if (command !== 'git' || args.join(' ') !== 'rev-parse HEAD')
          throw new Error('Expected git rev-parse HEAD');
        return '${head}';
      };
      childProcess.spawnSync = (_command, _args, { cwd }) => {
        const name = basename(cwd);
        if (name === 'timeout') return { error: { code: 'ETIMEDOUT' } };
        const report = name === 'failed'
          ? { status: 'failed', error: { message: 'invalid config' } }
          : { diagnostics: [{ code: 'TEST0001', rule: 'test/rule' }] };
        return { stderr: '', stdout: JSON.stringify(report), status: name === 'partial' ? 3 : 1 };
      };
      syncBuiltinESMExports();
    `,
    );
    const { status, stderr } = spawnSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(preload).href,
        join(lab, "perf", "lab.mjs"),
        "inventory",
        "--label",
        "test",
      ],
      { encoding: "utf8", env: { ...process.env, PERF_LAB_DIR: lab }, timeout: 10_000 },
    );
    expect(status, stderr).toBe(1);
    const artifact = join(lab, "inventory", "test.json");
    expect(existsSync(artifact), stderr).toBe(true);
    const report = JSON.parse(readFileSync(artifact, "utf8"));
    expect(report.corpora.map((entry: { name: string }) => entry.name)).toEqual(names);
    expect(report.corpora[0]).toMatchObject({ error: "invalid config" });
    expect(report.corpora[1]).toMatchObject({ error: expect.stringMatching(/timed out/i) });
    expect(report.corpora[2]).toMatchObject({ error: expect.stringContaining("expected") });
    if (corrupt) expect(report.corpora[3]).toHaveProperty("error");
    for (const entry of report.corpora.slice(0, -4)) expect(entry).not.toHaveProperty("coverage");
    expect(report.corpora.slice(-4)).toMatchObject([
      { prepared: false, coverage: "complete", install: { status: "not installed" } },
      {
        prepared: false,
        coverage: "complete",
        install: { status: "failed", reason: "install failed: registry unavailable" },
      },
      { prepared: true, coverage: "complete", findings: 1, install: { status: "ok" } },
      { prepared: true, coverage: "incomplete", findings: 1, install: { status: "ok" } },
    ]);
    expect(report.findings).toMatchObject(names.slice(-4).map((corpus) => ({ corpus })));
  } finally {
    rmSync(lab, { recursive: true, force: true });
  }
});
