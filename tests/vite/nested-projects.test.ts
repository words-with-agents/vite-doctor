import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterEach, expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../src/doctor.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "doctor-nested-projects-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const button = "<template><button>Save</button></template>\n";
const buttonRule = "vue/template/html-button-has-type";
const vueApp = JSON.stringify({ name: "app", dependencies: { vue: "^3.5.0" } });

async function buttonFiles(root: string) {
  const result = await runViteDoctor({ root, cache: false });
  return {
    result,
    files: result.diagnostics
      .filter((diagnostic) => diagnostic.ruleId === buttonRule)
      .map((diagnostic) => diagnostic.file.slice(root.length + 1))
      .sort(),
  };
}

test("a nested project with its own package.json is skipped and named in an evidence gap", async () => {
  const root = fixture({
    "package.json": vueApp,
    "src/Save.vue": button,
    "tools/lab/package.json": JSON.stringify({ name: "lab" }),
    "tools/lab/vite.config.ts": "export default {};\n",
    "tools/lab/src/Save.vue": button,
  });

  const { result, files } = await buttonFiles(root);

  expect(files).toEqual(["src/Save.vue"]);
  expect(result.project.nestedProjects).toEqual(["tools/lab"]);
  expect(result.project.evidenceGaps).toEqual([
    expect.objectContaining({
      source: "vite-doctor/nested-project",
      files: ["tools/lab/package.json"],
      message: expect.stringContaining("Run Doctor from tools/lab"),
    }),
  ]);
});

test("a package.json without its own lockfile or build config stays part of the project", async () => {
  const root = fixture({
    "package.json": vueApp,
    "src/Save.vue": button,
    "meta/package.json": JSON.stringify({ name: "meta" }),
    "meta/Save.vue": button,
  });

  const { result, files } = await buttonFiles(root);

  expect(files).toEqual(["meta/Save.vue", "src/Save.vue"]);
  expect(result.project.nestedProjects).toBeUndefined();
});

test("running Doctor inside the nested project scans it", async () => {
  const root = fixture({
    "package.json": vueApp,
    "tools/lab/package.json": JSON.stringify({ name: "lab", dependencies: { vue: "^3.5.0" } }),
    "tools/lab/src/Save.vue": button,
  });

  const { files, result } = await buttonFiles(join(root, "tools/lab"));

  expect(files).toEqual(["src/Save.vue"]);
  expect(result.project.nestedProjects).toBeUndefined();
});

test("workspace packages and ignored directories are not nested projects", async () => {
  const root = fixture({
    "package.json": JSON.stringify({ name: "ws", private: true, workspaces: ["packages/*"] }),
    "packages/app/package.json": vueApp,
    "packages/app/src/Save.vue": button,
    "packages/app/node_modules/dep/package.json": "{}",
    "packages/app/fixtures/demo/package.json": "{}",
    "packages/lib/package.json": JSON.stringify({ name: "lib", dependencies: { vue: "^3.5.0" } }),
    "packages/lib/src/Save.vue": button,
  });

  const { files, result } = await buttonFiles(root);

  expect(files).toEqual(["packages/app/src/Save.vue", "packages/lib/src/Save.vue"]);
  expect(result.project.nestedProjects).toBeUndefined();
  expect(result.project.evidenceGaps).toBeUndefined();
});

test("a pnpm workspace keeps scanning the packages it declares", async () => {
  const root = fixture({
    "package.json": JSON.stringify({ name: "ws", private: true }),
    "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
    "packages/app/package.json": vueApp,
    "packages/app/src/Save.vue": button,
    "other/package.json": JSON.stringify({ name: "other" }),
    "other/package-lock.json": "{}",
    "other/Save.vue": button,
  });

  const { files, result } = await buttonFiles(root);

  expect(files).toEqual(["packages/app/src/Save.vue"]);
  expect(result.project.nestedProjects).toEqual(["other"]);
});
