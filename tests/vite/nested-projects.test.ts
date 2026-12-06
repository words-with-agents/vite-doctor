import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { runViteDoctor } from "../../src/doctor.ts";
import { detectProject } from "../../src/core/internal/project.ts";
import {
  selectHtmlPaths,
  selectSourceInventory,
} from "../../src/core/internal/source-inventory.ts";
import type { DoctorRunOptions } from "../../src/core/config.ts";
import { listGitIgnoredPaths } from "../../src/core/internal/git-change-ranges.ts";

vi.mock(import("../../src/core/internal/git-change-ranges.ts"), async (original) => ({
  ...(await original()),
  listGitIgnoredPaths: vi.fn(async () => undefined),
}));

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

const button = "<template><form><button>Save</button></form></template>\n";
const buttonRule = "vue/template/html-button-has-type";
const vueApp = JSON.stringify({ name: "app", dependencies: { vue: "^3.5.0" } });

async function buttonFiles(root: string, config?: DoctorRunOptions["config"]) {
  const result = await runViteDoctor({ root, cache: false, config });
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
    "meta/package.json": JSON.stringify({ type: "commonjs" }),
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
    "packages/app/fixtures/demo/yarn.lock": "",
    "packages/app/fixtures/demo/Save.vue": button,
    "packages/lib/package.json": JSON.stringify({ name: "lib", dependencies: { vue: "^3.5.0" } }),
    "packages/lib/src/Save.vue": button,
  });

  const { files, result } = await buttonFiles(root);

  expect(files).toEqual(["packages/app/src/Save.vue", "packages/lib/src/Save.vue"]);
  expect(result.project.nestedProjects).toBeUndefined();
  expect(result.project.evidenceGaps).toBeUndefined();
});

test("declared workspace descendants stay in scope below an undeclared project", async () => {
  const root = fixture({
    "package.json": JSON.stringify({ workspaces: ["tools/lab/packages/*"] }),
    "tools/lab/package.json": "{}",
    "tools/lab/vite.config.ts": "export default {};\n",
    "tools/lab/Save.vue": button,
    "tools/lab/packages/ui/package.json": vueApp,
    "tools/lab/packages/ui/Save.vue": button,
    "tools/lab/packages/ui/demo/package.json": "{}",
    "tools/lab/packages/ui/demo/yarn.lock": "",
    "tools/lab/packages/ui/demo/Save.vue": button,
  });

  const { files, result } = await buttonFiles(root);
  expect(files).toEqual(["tools/lab/packages/ui/Save.vue"]);
  expect(result.project.nestedProjects).toEqual(["tools/lab", "tools/lab/packages/ui/demo"]);
});

test("nested directories are literal boundaries for app, test and HTML sources", async () => {
  const root = fixture({
    "package.json": vueApp,
    "src/[lab]/package.json": "{}",
    "src/[lab]/yarn.lock": "",
    "src/[lab]/Save.vue": button,
    "src/[lab]/Save.test.ts": "export {};\n",
    "src/[lab]/index.html": "<button>Save</button>",
    "src/l/Save.vue": button,
    "src/l/Save.test.ts": "export {};\n",
    "src/l/index.html": "<button>Save</button>",
  });

  const { files, result } = await buttonFiles(root);
  expect(files).toEqual(["src/l/Save.vue"]);
  expect(result.project.nestedProjects).toEqual(["src/[lab]"]);
  const selected = await selectSourceInventory(root, {}, {}, result.project, { testFiles: true });
  expect(selected.testFiles.map(({ displayPath }) => displayPath)).toEqual(["src/l/Save.test.ts"]);
  expect(await selectHtmlPaths(root, {}, result.project)).toEqual([join(root, "src/l/index.html")]);
});

test("reports only boundaries that remove eligible files", async () => {
  const root = fixture({
    "package.json": vueApp,
    "sandbox/package.json": "{}",
    "sandbox/yarn.lock": "",
    "sandbox/Save.vue": button,
    "excluded/package.json": "{}",
    "excluded/yarn.lock": "",
    "excluded/Save.vue": button,
    "src/Save.vue": button,
    ".storybook/example/package.json": "{}",
    ".storybook/example/yarn.lock": "",
    ".storybook/example/Save.vue": button,
  });
  vi.mocked(listGitIgnoredPaths).mockResolvedValueOnce(["sandbox/"]);

  const narrow = await buttonFiles(root, { exclude: ["excluded/**"] });
  expect(narrow.files).toEqual(["src/Save.vue"]);
  expect(narrow.result.project.evidenceGaps).toBeUndefined();
  expect(narrow.result.project.nestedProjects).toBeUndefined();

  const explicit = await buttonFiles(root, { include: ["src/**/*.vue", ".storybook/**/*.vue"] });
  expect(explicit.files).toEqual(["src/Save.vue"]);
  expect(explicit.result.project.nestedProjects).toEqual([".storybook/example"]);
});

test("nested boundaries also apply to opted-in tests", async () => {
  const root = fixture({
    "package.json": vueApp,
    "tests/example/package.json": "{}",
    "tests/example/yarn.lock": "",
    "tests/example/index.ts": "export {};\n",
    "tests/root.test.ts": "export {};\n",
  });
  const project = await detectProject(root);
  const selected = await selectSourceInventory(root, {}, {}, project, {
    testFiles: true,
    recordNestedProjects: true,
  });
  expect(selected.testFiles.map(({ displayPath }) => displayPath)).toEqual(["tests/root.test.ts"]);
  expect(project.nestedProjects).toEqual(["tests/example"]);
  expect((await buttonFiles(root)).result.project.nestedProjects).toBeUndefined();
});

test("an explicitly registered Nuxt module source inside a nested project stays outside the run", async () => {
  const root = fixture({
    "package.json": JSON.stringify({ dependencies: { nuxt: "^4.1.0" } }),
    "nuxt.config.ts": "export default {};\n",
    "modules/widget/package.json": "{}",
    "modules/widget/yarn.lock": "",
    "modules/widget/index.ts": "export {};\n",
  });
  mkdirSync(join(root, ".nuxt"));
  writeFileSync(
    join(root, ".nuxt/doctor.manifest.json"),
    JSON.stringify({ moduleSources: [{ module: "widget", root: join(root, "modules/widget") }] }),
  );
  const project = await detectProject(root);
  const { files } = await selectSourceInventory(root, {}, {}, project, {
    recordNestedProjects: true,
  });
  expect(files.map(({ displayPath }) => displayPath)).toEqual(["nuxt.config.ts"]);
  expect(project.nestedProjects).toEqual(["modules/widget"]);
});

test("recognizes Nitro config, npm shrinkwrap, and Deno lockfiles as nested project markers", async () => {
  const root = fixture({
    "package.json": vueApp,
    "nitro-app/package.json": "{}",
    "nitro-app/nitro.config.ts": "export default {};\n",
    "nitro-app/Save.vue": button,
    "npm-app/package.json": "{}",
    "npm-app/npm-shrinkwrap.json": "{}",
    "npm-app/Save.vue": button,
    "deno-app/package.json": "{}",
    "deno-app/deno.lock": "{}",
    "deno-app/Save.vue": button,
  });

  const { files, result } = await buttonFiles(root);
  expect(files).toEqual([]);
  expect(result.project.nestedProjects).toEqual(["deno-app", "nitro-app", "npm-app"]);
  const direct = await runViteDoctor({ root: join(root, "nitro-app"), cache: false });
  expect(direct.project.framework).toBe("nitro");
  expect(direct.project.nestedProjects).toBeUndefined();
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
