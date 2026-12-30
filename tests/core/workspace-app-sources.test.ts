import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { detectWorkspacePackages } from "../../src/core/internal/workspace-packages.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const RENDERS = `import { renderToString } from "vue/server-renderer";
export const render = (app) => renderToString(app);
`;

function workspace(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "vite-doctor-app-sources-"));
  roots.push(root);
  const manifests = {
    "package.json": JSON.stringify({ workspaces: ["packages/*"], dependencies: { vue: "3" } }),
    "packages/lib/package.json": JSON.stringify({ name: "lib" }),
  };
  for (const [file, text] of Object.entries({ ...manifests, ...files })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

async function rootRenders(root: string): Promise<boolean> {
  const [item] = await detectWorkspacePackages(root);
  return item.serverRender !== undefined;
}

describe("which sources say how a package renders", () => {
  it.each([
    "entry.ts",
    "src/entry.mts",
    "src/entry.cts",
    "src/entry.js",
    "src/entry.mjs",
    "src/entry.cjs",
    "src/entry.tsx",
    "src/entry.jsx",
    "coverage/entry.ts",
    "server.ts/entry.ts",
  ])("reads %s", async (file) => {
    expect(await rootRenders(workspace({ [file]: RENDERS }))).toBe(true);
  });

  it.each([
    "entry.txt",
    ".entry.ts",
    ".cache/entry.ts",
    "src/entry.test.ts",
    "src/entry.spec.tsx",
    "entry.test.ts/entry.ts",
    "dist/entry.ts",
    "src/fixtures/entry.ts",
    "node_modules/dep/entry.ts",
    "packages/lib/entry.ts",
  ])("ignores %s", async (file) => {
    expect(await rootRenders(workspace({ [file]: RENDERS }))).toBe(false);
  });

  it.skipIf(process.platform === "win32")(
    "steps one level into a symlinked directory only when it is named like a source",
    async () => {
      const linked = (name: string, file: string) => {
        const root = workspace({ [`dist/real/${file}`]: RENDERS });
        symlinkSync("dist/real", join(root, name));
        return rootRenders(root);
      };
      expect(await linked("server.js", "entry.ts")).toBe(false);
      expect(await linked("server.js", "entry.js")).toBe(true);
      expect(await linked("server.js", "deep/entry.js")).toBe(false);
      expect(await linked("server", "entry.js")).toBe(false);
    },
  );
});
