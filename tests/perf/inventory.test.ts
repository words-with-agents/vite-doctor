import { execFileSync, spawnSync } from "node:child_process";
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

it.each([false, true])("preserves per-corpus outcomes (corrupt state: %s)", (corrupt) => {
  const lab = mkdtempSync(join(tmpdir(), "doctor-inventory-"));
  const perf = fileURLToPath(new URL("../../perf/", import.meta.url));
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const head = git("rev-parse", "HEAD");
  const gitFile = `gitdir: ${git("rev-parse", "--absolute-git-dir")}\n`;
  const names = [
    "failed",
    "timeout",
    "wrong-pin",
    ...(corrupt ? ["corrupt"] : []),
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
        })),
      ),
    );
    for (const name of names) {
      const root = join(lab, "prepared", name);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, ".git"), gitFile);
      writeFileSync(
        `${root}.json`,
        name === "corrupt"
          ? "{"
          : JSON.stringify({
              sha: name === "wrong-pin" ? "0".repeat(40) : head,
              install: { status: "ok" },
              nuxtApps: [],
            }),
      );
    }
    mkdirSync(join(lab, "dist"));
    writeFileSync(join(lab, ".git"), gitFile);
    writeFileSync(
      join(lab, "dist", "cli.mjs"),
      `
      import { writeFileSync } from 'node:fs';
      import { basename } from 'node:path';
      const name = basename(process.cwd());
      if (name === 'timeout') setInterval(() => {}, 1000);
      else if (name === 'failed') {
        writeFileSync(1, JSON.stringify({ status: 'failed', error: { message: 'invalid config' } }));
        process.exitCode = 2;
      } else {
        writeFileSync(1, JSON.stringify({ diagnostics: [{ code: 'TEST0001', rule: 'test/rule' }] }));
        process.exitCode = name === 'partial' ? 3 : 1;
      }
    `,
    );
    const preload = join(lab, "short-timeout.mjs");
    writeFileSync(
      preload,
      `
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      import { basename } from 'node:path';
      const { spawnSync } = childProcess;
      childProcess.spawnSync = (command, args, options) => spawnSync(command, args,
        basename(options.cwd) === 'timeout' ? { ...options, timeout: 500 } : options);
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
    for (const entry of report.corpora.slice(0, -2)) expect(entry).not.toHaveProperty("coverage");
    expect(report.corpora.slice(-2)).toMatchObject([
      { coverage: "complete", findings: 1, install: { status: "ok" } },
      { coverage: "incomplete", findings: 1, install: { status: "ok" } },
    ]);
    expect(report.findings).toMatchObject([{ corpus: "findings" }, { corpus: "partial" }]);
  } finally {
    rmSync(lab, { recursive: true, force: true });
  }
});
