import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "pathe";
import { expect, test } from "vite-plus/test";
import type { ProjectInfo } from "../../src/core/index.ts";
import {
  owningWorkspacePackage,
  workspacePackageOfFile,
} from "../../src/core/internal/workspace-packages.ts";
import { runViteDoctor } from "../../src/doctor.ts";
import { createMigrationReport } from "../../src/migration.ts";

const packages = [".", "a", "a/n", "a/nested", "ab"].map((root) => ({ root }));

test.each([
  ["a", "a"],
  ["a/x.ts", "a"],
  ["a/n/x.ts", "a/n"],
  ["a/nested/x.ts", "a/nested"],
  ["a/next/x.ts", "a"],
  ["ab/x.ts", "ab"],
  ["abc/x.ts", "."],
  ["a.ts", "."],
  ["src/a/x.ts", "."],
  ["../a/x.ts", "."],
])("%s belongs to %s", (path, owner) => {
  expect(owningWorkspacePackage(packages, path)).toBe(owner);
  expect(owningWorkspacePackage(packages.toReversed(), path)).toBe(owner);
});

test("reads the workspace packages once for each file of a run", () => {
  let reads = 0;
  const counted = packages.map(({ root }) => ({
    get root() {
      reads++;
      return root;
    },
  }));
  const project = (workspacePackages: unknown) =>
    ({ root: "/repo", workspacePackages }) as ProjectInfo;

  expect(workspacePackageOfFile(project(counted), "/repo/a/n/x.ts")).toBe("a/n");
  const first = reads;
  // Another view of the same run shares its packages.
  expect(workspacePackageOfFile(project(counted), "/repo/a/n/x.ts")).toBe("a/n");
  expect(reads).toBe(first);

  expect(workspacePackageOfFile(project(counted), "/repo/ab/x.ts")).toBe("ab");
  expect(workspacePackageOfFile(project([{ root: "." }]), "/repo/a/n/x.ts")).toBe(".");
  expect(workspacePackageOfFile(project(undefined), "/repo/a/n/x.ts")).toBe(".");
});

const vueManifest = JSON.stringify({ dependencies: { vue: "^3.5.0" } });
const viteManifest = JSON.stringify({ devDependencies: { vite: "^8.0.0" } });
const mutatesProps = "<script setup>\nconst props = defineProps(['n'])\nprops.n = 1\n</script>";
const ruleId = "vue/props/no-mutating-props";

async function withWorkspace(files: Record<string, string>, run: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "doctor-package-owner-"));
  try {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Vue packages `a` and `a/v`, with Vite packages `a/n` and `ab` and a root without Vue. */
const vueWorkspace = {
  "package.json": JSON.stringify({ private: true, workspaces: ["a", "a/n", "a/v", "ab"] }),
  "node_modules/vue/package.json": JSON.stringify({ name: "vue", version: "3.5.35" }),
  "a/package.json": vueManifest,
  "a/n/package.json": viteManifest,
  "a/v/package.json": vueManifest,
  "ab/package.json": viteManifest,
};

test("Vue Rules cover a one-character Vue package, not its siblings or the root", async () => {
  const files: Record<string, string> = { ...vueWorkspace };
  for (const owner of [".", "a", "a/n", "a/v", "ab"])
    files[join(owner, "src/List.vue")] = mutatesProps;
  await withWorkspace(files, async (root) => {
    const { diagnostics } = await runViteDoctor({ root, cache: false });
    const reported = diagnostics.filter((item) => item.ruleId === ruleId);
    expect(reported.map(({ file }) => relative(root, file)).sort()).toEqual([
      "a/src/List.vue",
      "a/v/src/List.vue",
    ]);
  });
});

test("config suppressions apply and go stale only in packages the Rule covers", async () => {
  const files: Record<string, string> = { ...vueWorkspace };
  const owners = ["a", "a/n", "a/v", "ab"];
  for (const owner of owners) {
    files[`${owner}/src/List.vue`] = mutatesProps;
    files[`${owner}/src/Clean.vue`] = "<template><p>Clean</p></template>";
  }
  const suppressions = owners.flatMap((owner) =>
    ["List", "Clean"].map((name) => ({
      ruleId,
      file: `${owner}/src/${name}.vue`,
      reason: "Accepted.",
    })),
  );
  await withWorkspace(files, async (root) => {
    const result = await runViteDoctor({ root, cache: false, config: { suppressions } });
    expect(result.diagnostics.filter((item) => item.ruleId === ruleId)).toEqual([]);
    expect(result.suppressedDiagnostics?.map(({ file }) => relative(root, file)).sort()).toEqual([
      "a/src/List.vue",
      "a/v/src/List.vue",
    ]);
    const unused = result.diagnostics.filter((item) => item.code === "DOC0031");
    expect(unused.map(({ why }) => String(/[\w/]+\.vue/.exec(why ?? ""))).sort()).toEqual([
      "a/src/Clean.vue",
      "a/v/src/Clean.vue",
    ]);
  });
});

test("migrate stages H3 changes by the package that owns each file", async () => {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      private: true,
      workspaces: ["a", "a/n", "a/v", "ab"],
      dependencies: { h3: "2.0.8" },
    }),
  };
  const versions = { ".": "2.0.8", a: "1.15.4", "a/n": "1.15.4", "a/v": "2.0.8", ab: "1.15.4" };
  for (const [owner, version] of Object.entries(versions)) {
    files[join(owner, "package.json")] ??= JSON.stringify({ dependencies: { h3: version } });
    files[join(owner, "node_modules/h3/package.json")] = JSON.stringify({ name: "h3", version });
    files[join(owner, "src/server.ts")] = 'import { send } from "h3"; export { send };';
  }
  await withWorkspace(files, async (root) => {
    const { stages } = await createMigrationReport(root, ["h3@2"]);
    const staged = (diagnostics: readonly { code: string; file: string }[]) =>
      diagnostics
        .filter(({ code }) => code === "H30001")
        .map(({ file }) => file)
        .sort();
    expect(staged(stages[0].diagnostics)).toEqual(["a/v/src/server.ts", "src/server.ts"]);
    expect(staged(stages[1].diagnostics)).toEqual([
      "a/n/src/server.ts",
      "a/src/server.ts",
      "ab/src/server.ts",
    ]);
  });
});
