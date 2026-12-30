import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "pathe";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));
const fixture = fileURLToPath(
  new URL("../../fixtures/apps/package-migration-arrows", import.meta.url),
);
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(root: string, ...args: string[]) {
  const run = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd: root, encoding: "utf8" },
  );
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
}

function commit(root: string, message: string) {
  git(root, "add", "-A");
  git(root, "commit", "-m", message);
}

function swap(root: string, files: string[], from = "lodash", to = "lodash-es") {
  for (const file of files) {
    const path = join(root, "src", `${file}.ts`);
    writeFileSync(path, readFileSync(path, "utf8").replace(`"${from}"`, `"${to}"`));
  }
}

/** The fixture with a, b and c migrated in two commits; d still imports lodash. */
function project(migrate: (root: string) => void = defaultHistory) {
  const root = mkdtempSync(join(tmpdir(), "doctor-migration-"));
  roots.push(root);
  cpSync(fixture, root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  commit(root, "feat: start on lodash");
  migrate(root);
  return root;
}

function defaultHistory(root: string) {
  swap(root, ["a", "b"]);
  commit(root, "refactor: move a and b to lodash-es");
  swap(root, ["c"]);
  commit(root, "refactor: move c to lodash-es");
}

function run(root: string, ...args: string[]) {
  const result = spawnSync(
    process.execPath,
    [cli, root, "--extends", "auto,package/strict", "--format", "json", "--no-cache", ...args],
    { encoding: "utf8", env: { ...process.env, VITE_DOCTOR_SERVER: "0" } },
  );
  if (result.error) throw result.error;
  const report = JSON.parse(result.stdout) as {
    diagnostics: Array<{
      code: string;
      location: { path: string };
      message: string;
      confidence: string;
    }>;
  };
  return report.diagnostics.filter((item) => item.code === "PKG0018");
}

const lodash = (name: string) =>
  `import { debounce } from "lodash";\n\nexport const ${name} = debounce(() => "${name}", 10);\n`;

describe.skipIf(!existsSync(cli))("PKG0018", { timeout: 60_000 }, () => {
  test("reports a new import of the module the commits moved away from", () => {
    const root = project();
    writeFileSync(join(root, "src/e.ts"), lodash("e"));
    const [report, ...rest] = run(root, "--changed");
    expect(rest).toEqual([]);
    expect(report.location.path.endsWith("src/e.ts")).toBe(true);
    expect(report.confidence).toBe("heuristic-medium");
    expect(report.message).toContain('"lodash"');
    expect(report.message).toContain('"lodash-es"');
    expect(report.message).toContain("3 files");
    expect(report.message).toContain("2 commits");
  });

  test("works against a ref with --since", () => {
    const root = project();
    const base = git(root, "rev-parse", "HEAD");
    writeFileSync(join(root, "src/e.ts"), lodash("e"));
    commit(root, "feat: add e");
    expect(run(root, "--since", base).map((item) => item.location.path.split("/").at(-1))).toEqual([
      "e.ts",
    ]);
  });

  test("counts non-source commits toward the 300-commit history window", () => {
    const root = project();
    const readme = join(root, "README.md");
    writeFileSync(readme, "Revision 1\n");
    git(root, "add", "README.md");
    const updateReadme = (revision: number) => {
      writeFileSync(readme, `Revision ${revision}\n`);
      git(root, "commit", "-am", `docs: revision ${revision}`);
    };
    for (let revision = 1; revision <= 298; revision++) updateReadme(revision);
    writeFileSync(join(root, "src/e.ts"), lodash("e"));
    expect(run(root, "--changed")).toHaveLength(1);
    updateReadme(299);
    expect(run(root, "--changed")).toEqual([]);
  });

  test("keeps ancestors before swaps in a merged history with tied timestamps", () => {
    vi.stubEnv("GIT_AUTHOR_DATE", "2026-01-01T00:00:00Z");
    vi.stubEnv("GIT_COMMITTER_DATE", "2026-01-01T00:00:00Z");
    try {
      const root = project((dir) => {
        git(dir, "switch", "-c", "migration");
        defaultHistory(dir);
        git(dir, "switch", "main");
        writeFileSync(join(dir, "README.md"), "Docs only\n");
        commit(dir, "docs: add a readme");
        git(dir, "merge", "--no-ff", "-m", "Merge migration", "migration");
      });
      writeFileSync(join(root, "src/e.ts"), lodash("e"));
      expect(run(root, "--changed")).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("stays silent in a full run", () => {
    const root = project();
    writeFileSync(join(root, "src/e.ts"), lodash("e"));
    expect(run(root)).toEqual([]);
  });

  test("stays silent on an edit to a file that already imported the module", () => {
    const root = project((dir) => {
      writeFileSync(join(dir, "src/e.ts"), 'import "lodash";\n');
      commit(dir, "feat: import lodash for side effects");
      defaultHistory(dir);
    });
    writeFileSync(join(root, "src/d.ts"), `${lodash("d")}export const more = 1;\n`);
    writeFileSync(join(root, "src/e.ts"), lodash("e"));
    expect(run(root, "--changed")).toEqual([]);
  });

  test("stays silent on a type-only import and in a test file", () => {
    const root = project();
    writeFileSync(
      join(root, "src/e.ts"),
      `import type { DebouncedFunc } from "lodash";\nexport type E = DebouncedFunc<() => void>;\n`,
    );
    writeFileSync(join(root, "src/e.test.ts"), lodash("t"));
    expect(run(root, "--changed")).toEqual([]);
  });

  test("needs three files over two commits", () => {
    const twoFiles = project((root) => {
      swap(root, ["a"]);
      commit(root, "refactor: a");
      swap(root, ["b"]);
      commit(root, "refactor: b");
    });
    writeFileSync(join(twoFiles, "src/e.ts"), lodash("e"));
    expect(run(twoFiles, "--changed")).toEqual([]);

    const oneCommit = project((root) => {
      swap(root, ["a", "b", "c"]);
      commit(root, "refactor: all at once");
    });
    writeFileSync(join(oneCommit, "src/e.ts"), lodash("e"));
    expect(run(oneCommit, "--changed")).toEqual([]);
  });

  test("reads no historical files for swaps below the thresholds", () => {
    const readsHistory = (root: string) => {
      writeFileSync(join(root, "src/e.ts"), lodash("e"));
      const trace = join(root, ".git", "trace.log");
      vi.stubEnv("GIT_TRACE", trace);
      try {
        run(root, "--changed");
      } finally {
        vi.unstubAllEnvs();
      }
      const log = readFileSync(trace, "utf8");
      expect(log).toContain("git log --no-walk=unsorted");
      return log.includes("git show ");
    };
    const below = project((root) => {
      swap(root, ["a"]);
      commit(root, "refactor: a");
      swap(root, ["b"]);
      commit(root, "refactor: b");
    });
    expect(readsHistory(below)).toBe(false);
    expect(readsHistory(project())).toBe(true);
  });

  test("finds a migration beside generated files that quote thousands of strings", () => {
    const root = project((dir) => {
      const generate = (revision: number) => {
        for (const file of [0, 1, 2]) {
          const suffix = (revision + file) % 4;
          const keys = Array.from({ length: 1000 }, (_, key) => `  "key${key}-${suffix}",\n`);
          writeFileSync(
            join(dir, `src/generated${file}.ts`),
            `export default [\n${keys.join("")}];\n`,
          );
        }
        commit(dir, `chore: generate ${revision}`);
      };
      generate(0);
      defaultHistory(dir);
      for (const revision of [1, 2, 3]) generate(revision);
    });
    writeFileSync(join(root, "src/e.ts"), lodash("e"));
    expect(run(root, "--changed")).toHaveLength(1);
  });

  test("stays silent when a swap went back or a later commit added an importer", () => {
    const reversed = project((root) => {
      defaultHistory(root);
      swap(root, ["d"]);
      commit(root, "refactor: d to lodash-es");
      swap(root, ["d"], "lodash-es", "lodash");
      commit(root, "revert: d back to lodash");
    });
    writeFileSync(join(reversed, "src/e.ts"), lodash("e"));
    expect(run(reversed, "--changed")).toEqual([]);

    const regrown = project((root) => {
      defaultHistory(root);
      writeFileSync(join(root, "src/f.ts"), lodash("f"));
      commit(root, "feat: add f on lodash");
    });
    writeFileSync(join(regrown, "src/e.ts"), lodash("e"));
    expect(run(regrown, "--changed")).toEqual([]);
  });

  test.each(["new importer.ts", "café.ts", "new café.ts"])("counts regrowth in %s", (file) => {
    const root = project();
    writeFileSync(join(root, "src", file), lodash("regrown"));
    commit(root, "feat: add a new lodash importer");
    writeFileSync(join(root, "src/e.ts"), lodash("e"));
    expect(run(root, "--changed")).toEqual([]);
  });

  test("reads whole files: a multi-line import counts, a comment or string does not", () => {
    const multiline = project((root) => {
      for (const [names, files] of [
        [["a"], "refactor: a"],
        [["b", "c"], "refactor: b and c"],
      ] as const) {
        for (const name of names) {
          const path = join(root, "src", `${name}.ts`);
          writeFileSync(
            path,
            `import {\n  debounce,\n} from\n  "lodash";\n\nexport const ${name} = debounce(() => 1, 10);\n`,
          );
        }
        commit(root, `${files} (multi-line)`);
      }
      for (const name of ["a", "b", "c"]) {
        const path = join(root, "src", `${name}.ts`);
        writeFileSync(path, readFileSync(path, "utf8").replace('"lodash"', '"lodash-es"'));
        commit(root, `refactor: ${name} to lodash-es`);
      }
    });
    writeFileSync(join(multiline, "src/e.ts"), lodash("e"));
    expect(run(multiline, "--changed")).toHaveLength(1);

    const comments = project((root) => {
      for (const name of ["a", "b", "c"]) {
        const path = join(root, "src", `${name}.ts`);
        writeFileSync(
          path,
          `export const ${name} = \`import { debounce } from "lodash";\`; // import { debounce } from "lodash";\n`,
        );
        commit(root, `docs: mention lodash in ${name}`);
        writeFileSync(path, readFileSync(path, "utf8").replaceAll('"lodash"', '"lodash-es"'));
        commit(root, `docs: mention lodash-es in ${name}`);
      }
    });
    writeFileSync(join(comments, "src/e.ts"), lodash("e"));
    expect(run(comments, "--changed")).toEqual([]);

    const mentioned = project();
    const example = 'export const expected = `import { debounce } from "lodash";`;\n';
    writeFileSync(join(mentioned, "src/e.ts"), example);
    commit(mentioned, "feat: name the package in e");
    writeFileSync(join(mentioned, "src/e.ts"), `${lodash("e")}${example}`);
    expect(run(mentioned, "--changed")).toHaveLength(1);
  });

  test("a second import in a file that already imported the module is not a new importer", () => {
    const root = project((dir) => {
      defaultHistory(dir);
      writeFileSync(
        join(dir, "src/d.ts"),
        `${lodash("d")}import { merge } from "lodash";\nexport const m = merge;\n`,
      );
      commit(dir, "feat: d uses merge too");
    });
    writeFileSync(join(root, "src/e.ts"), lodash("e"));
    expect(run(root, "--changed")).toHaveLength(1);
  });

  test("finds a swap into a module the file already imported, and node: built-ins", () => {
    const existing = project((root) => {
      for (const name of ["a", "b", "c"]) {
        const path = join(root, "src", `${name}.ts`);
        writeFileSync(path, `import { merge } from "lodash-es";\n${readFileSync(path, "utf8")}`);
      }
      commit(root, "feat: use merge");
      swap(root, ["a", "b"]);
      commit(root, "refactor: a and b to lodash-es");
      swap(root, ["c"]);
      commit(root, "refactor: c to lodash-es");
    });
    writeFileSync(join(existing, "src/e.ts"), lodash("e"));
    expect(run(existing, "--changed")).toHaveLength(1);

    const builtin = project((root) => {
      for (const name of ["a", "b", "c"]) {
        writeFileSync(
          join(root, "src", `${name}.ts`),
          `import { join } from "node:path";\nexport const ${name} = join("x");\n`,
        );
      }
      commit(root, "feat: use node:path");
      for (const names of [["a"], ["b", "c"]]) {
        for (const name of names) {
          const path = join(root, "src", `${name}.ts`);
          writeFileSync(path, readFileSync(path, "utf8").replace("node:path", "node:path/posix"));
        }
        commit(root, `refactor: ${names.join(" and ")} to node:path/posix`);
      }
    });
    writeFileSync(
      join(builtin, "src/e.ts"),
      'import { join } from "node:path";\nexport const e = join("y");\n',
    );
    expect(run(builtin, "--changed")).toHaveLength(1);
  });

  test("stays silent on a name the swaps never moved", () => {
    const root = project();
    writeFileSync(
      join(root, "src/e.ts"),
      'import { merge } from "lodash";\nexport const e = merge({}, {});\n',
    );
    expect(run(root, "--changed")).toEqual([]);
  });

  test("does not infer default or namespace support from a matching named export", () => {
    const root = project();
    writeFileSync(join(root, "src/e.ts"), 'import debounce from "lodash";\nexport { debounce };\n');
    writeFileSync(
      join(root, "src/f.ts"),
      'import * as debounce from "lodash";\nexport { debounce };\n',
    );
    expect(run(root, "--changed")).toEqual([]);
  });

  test("stays silent in a shallow clone", () => {
    const origin = project();
    const clone = mkdtempSync(join(tmpdir(), "doctor-migration-clone-"));
    roots.push(clone);
    git(clone, "clone", "-q", "--depth", "1", `file://${origin}`, ".");
    writeFileSync(join(clone, "src/e.ts"), lodash("e"));
    expect(run(clone, "--changed")).toEqual([]);
  });
});
