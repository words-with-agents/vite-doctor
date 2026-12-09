import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  describePrepared,
  doctorBuild,
  installPlan,
  labLayerDir,
  manifestPath,
  manifestProvenance,
  manifestSnapshot,
  nuxtApps,
  precisionIncomplete,
  preparedManifest,
  preparedStatus,
  stepTimeout,
} from "../../perf/prepare.mjs";
import type { PreparedState } from "../../perf/prepare.mjs";

describe("lab layer", () => {
  it("gives every Nuxt app its own layer, so preparing one never rewrites another's", () => {
    const lab = join(tmpdir(), "lab");
    const dirs = [
      labLayerDir(lab, "nuxt-com", "."),
      labLayerDir(lab, "nuxt-com", "layers/nuxi"),
      labLayerDir(lab, "nuxt-com", "layers--nuxi"),
      labLayerDir(lab, "nuxt-com--layers--nuxi", "."),
      labLayerDir(lab, "docus", "."),
    ];
    expect(dirs.map((dir) => dirname(dir))).toEqual(dirs.map(() => join(lab, "doctor-layer")));
    expect(new Set(dirs).size).toBe(dirs.length);
  });
});

describe("corpus install plan", () => {
  it("freezes the lockfile and skips scripts for each package manager", () => {
    expect(installPlan(["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"])?.command).toEqual(
      ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"],
    );
    expect(installPlan(["package-lock.json"])?.command).toEqual(["npm", "ci", "--ignore-scripts"]);
    expect(installPlan(["yarn.lock", ".yarnrc.yml"])?.command).toContain("--immutable");
    expect(installPlan(["yarn.lock"])?.command).toContain("--frozen-lockfile");
  });

  it("keeps pnpm inside a corpus that is not a pnpm workspace", () => {
    expect(installPlan(["package.json", "pnpm-lock.yaml"])?.command).toContain(
      "--ignore-workspace",
    );
  });

  it("does not install a corpus that has no lockfile", () => {
    expect(installPlan(["package.json"])).toBeUndefined();
  });

  it("runs the pinned pnpm or yarn through corepack, from packageManager or devEngines", () => {
    expect(
      installPlan(["pnpm-lock.yaml", "pnpm-workspace.yaml"], {
        packageManager: "pnpm@12.25.1+sha512.abc",
      })?.command,
    ).toEqual(["corepack", "pnpm@12.25.1", "install", "--frozen-lockfile", "--ignore-scripts"]);
    expect(
      installPlan(["pnpm-lock.yaml"], {
        devEngines: { packageManager: { name: "pnpm", version: "11.1.2", onFail: "download" } },
      })?.command.slice(0, 2),
    ).toEqual(["corepack", "pnpm@11.1.2"]);
    expect(
      installPlan(["yarn.lock", ".yarnrc.yml"], { packageManager: "yarn@4.19.0" })?.command[1],
    ).toBe("yarn@4.19.0");
    expect(
      installPlan(["pnpm-lock.yaml"], {
        devEngines: { packageManager: { name: "pnpm", version: "^11" } },
      })?.command[0],
    ).toBe("pnpm");
  });

  it.each([undefined, "1.3.0"])("downloads the Bun pin instead of local %s", (bunVersion) => {
    expect(installPlan(["bun.lock"], { packageManager: "bun@1.4.4" }, { bunVersion })).toEqual({
      name: "bun",
      command: ["pnpm", "dlx", "bun@1.4.4", "install", "--frozen-lockfile", "--ignore-scripts"],
      env: { COREPACK_ENABLE_PROJECT_SPEC: "0" },
    });
  });

  it("reuses local Bun only for a matching pin or an unpinned corpus", () => {
    const available = { bunVersion: "1.4.4" };
    expect(installPlan(["bun.lock"], { packageManager: "bun@1.4.4" }, available)?.command[0]).toBe(
      "bun",
    );
    expect(installPlan(["bun.lock"], {}, available)?.command[0]).toBe("bun");
    expect(installPlan(["bun.lock"])?.command[2]).toBe("bun@latest");
  });

  it.each([
    ["pnpm-lock.yaml", "pnpm@11.1.2"],
    ["yarn.lock", "yarn@4.19.0"],
  ])("bootstraps Corepack for %s when it is not installed", (lockfile, packageManager) => {
    const corepackPrefix = join(tmpdir(), "corepack-bootstrap");
    expect(
      installPlan([lockfile], { packageManager }, { corepackPrefix })?.command.slice(0, 10),
    ).toEqual([
      "npm",
      "exec",
      "--prefix",
      corepackPrefix,
      "--yes",
      "--ignore-scripts",
      "--package=corepack",
      "--",
      "corepack",
      packageManager,
    ]);
  });

  it("bootstraps Corepack without npm validating the corpus's pnpm devEngines", () => {
    const root = mkdtempSync(join(tmpdir(), "doctor-corepack-"));
    try {
      const corpus = join(root, "corpus");
      const corepackPrefix = join(root, "corepack-bootstrap");
      const fixture = join(root, "corepack");
      for (const dir of [corpus, corepackPrefix, fixture]) mkdirSync(dir);
      const manifest = {
        devEngines: { packageManager: { name: "pnpm", version: "11.1.2", onFail: "download" } },
      };
      writeFileSync(join(corpus, "package.json"), JSON.stringify(manifest));
      writeFileSync(
        join(fixture, "package.json"),
        JSON.stringify({ name: "corepack", version: "0.0.0", bin: "cli.cjs" }),
      );
      writeFileSync(
        join(fixture, "cli.cjs"),
        `#!/usr/bin/env node
require('node:fs').writeFileSync('invocation.json', JSON.stringify([process.cwd(), ...process.argv.slice(2)]));
`,
      );
      const [npm, ...args] = installPlan(["pnpm-lock.yaml"], manifest, { corepackPrefix })!.command;
      const run = spawnSync(
        npm,
        args.map((arg) => (arg === "--package=corepack" ? `--package=${fixture}` : arg)),
        {
          cwd: corpus,
          encoding: "utf8",
          env: {
            ...process.env,
            npm_config_cache: join(root, "cache"),
            npm_config_offline: "true",
          },
        },
      );
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(readFileSync(join(corpus, "invocation.json"), "utf8"))).toEqual([
        realpathSync(corpus),
        "pnpm@11.1.2",
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
        "--ignore-workspace",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("corpus nuxt apps", () => {
  it("keeps apps with a package.json and drops fixture folders", () => {
    const files = [
      "package.json",
      "nuxt.config.ts",
      "docs/package.json",
      "docs/nuxt.config.ts",
      "test/multi/package.json",
      "test/multi/nuxt.config.ts",
      "packages/x/fixtures/app/package.json",
      "packages/x/fixtures/app/nuxt.config.ts",
      "layers/base/nuxt.config.ts",
    ];
    expect(nuxtApps(files).map((app) => app.dir)).toEqual([".", "docs"]);
  });
});

describe("prepared state summary", () => {
  const state: PreparedState = {
    name: "loadsheet",
    sha: "a",
    doctor: "1234567890abcdef",
    preparedAt: "2026-12-06T00:00:00.000Z",
    install: { status: "ok", packageManager: "pnpm" },
    nuxtApps: [
      { dir: "apps/site", status: "ok", registration: "corpus" },
      { dir: "docs", status: "failed", registration: "lab", reason: "exit 1: boom" },
    ],
  };

  it("says why an unprepared corpus is partial", () => {
    expect(describePrepared(undefined).notes[0]).toContain("perf install");
  });

  it("names the apps nuxt prepare failed in, and reads the corpus bare", () => {
    const { summary, notes } = describePrepared(state);
    expect(summary).toBe("read bare: installed (pnpm), nuxt 1/2");
    expect(notes).toEqual(["nuxt prepare failed in docs: exit 1: boom"]);
    expect(preparedStatus(state)).toEqual({
      status: "failed",
      reason: "nuxt prepare failed in 1 of 2 apps, first docs: exit 1: boom",
    });
  });

  it("counts a prepared corpus only when the install and every app succeeded", () => {
    const ok: PreparedState = { ...state, nuxtApps: [state.nuxtApps[0]] };
    expect(preparedStatus(ok)).toEqual({ status: "ok" });
    expect(describePrepared(ok).summary).toBe("installed (pnpm), nuxt 1/1");
    const nuxt3: PreparedState = {
      ...state,
      nuxtApps: [{ dir: ".", status: "unsupported", registration: "lab", reason: "Nuxt 3.17.5" }],
    };
    expect(preparedStatus(nuxt3)).toEqual({
      status: "ok",
      reason: "nuxt prepare unsupported in 1 of 1 apps, first .: Nuxt 3.17.5",
    });
    expect(
      preparedStatus({ ...state, install: { status: "skipped", reason: "no lockfile" } }),
    ).toEqual({ status: "failed", reason: "install skipped: no lockfile" });
  });

  it("records a failed install without listing apps", () => {
    const failed: PreparedState = {
      ...state,
      install: { status: "failed", reason: "timed out after 10 minutes" },
      nuxtApps: [],
    };
    expect(describePrepared(failed)).toEqual({
      summary: "read bare: install failed",
      notes: ["install failed: timed out after 10 minutes"],
    });
  });

  it("does not credit a manifest left behind by a previous prepare", () => {
    const before = { stamp: "before", digest: "old", nonce: "previous" };
    expect(preparedManifest(before, before, "current")).toBeUndefined();
    expect(preparedManifest(before, { stamp: "after", digest: "new" }, "current")).toEqual({});
    expect(
      preparedManifest(before, { stamp: "after", digest: "new", nonce: "current" }, "current"),
    ).toEqual({ manifestDigest: "new" });
  });

  it("requires matching build and manifest provenance even when Doctor reports complete", () => {
    const root = mkdtempSync(join(tmpdir(), "doctor-perf-"));
    try {
      const file = join(root, manifestPath);
      const dist = join(root, "dist");
      mkdirSync(join(root, ".nuxt"));
      mkdirSync(dist);
      writeFileSync(join(dist, "chunk.mjs"), "export {};");
      writeFileSync(file, '{"perfManifestNonce":"current"}');
      const build = doctorBuild(dist);
      const manifest = preparedManifest(undefined, manifestSnapshot(file), "current");
      const prepared: PreparedState = {
        ...state,
        doctorBuild: build,
        nuxtApps: [{ dir: ".", status: "ok", registration: "lab", ...manifest }],
      };
      const report = { status: "complete" };
      expect(
        precisionIncomplete(report, 0, manifestProvenance(root, prepared, state.doctor, build)),
      ).toBe(false);
      const differentCommit = manifestProvenance(root, prepared, "different", build);
      expect(differentCommit.join()).toContain("different Doctor build");
      expect(precisionIncomplete(report, 0, differentCommit)).toBe(true);
      writeFileSync(join(dist, "chunk.mjs"), "export const changed = true;");
      expect(manifestProvenance(root, prepared, state.doctor, doctorBuild(dist)).join()).toContain(
        "different Doctor build",
      );
      expect(manifestProvenance(root, state, state.doctor, build).join()).toContain(
        "unverified producer",
      );
      writeFileSync(file, "{}");
      expect(manifestProvenance(root, prepared, state.doctor, build).join()).toContain(
        "manifest changed",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("checks root and nested manifests but skips fixture directories", () => {
    const root = mkdtempSync(join(tmpdir(), "doctor-perf-"));
    try {
      for (const dir of [
        ".",
        "apps/site",
        "test/example",
        "apps/tests/example",
        "apps/fixtures/example",
        "apps/__fixtures__/example",
        "node_modules/example",
        ".git/example",
      ]) {
        mkdirSync(join(root, dir, ".nuxt"), { recursive: true });
        writeFileSync(join(root, dir, manifestPath), "{}");
      }
      const notes = manifestProvenance(root, state, state.doctor, "build");
      expect(notes.map((note) => note.split(":")[0]).sort()).toEqual([
        manifestPath,
        `apps/site/${manifestPath}`,
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects timeouts that spawnSync cannot enforce", () => {
    expect(stepTimeout("10")).toBe(600_000);
    expect(stepTimeout("0.5")).toBe(30_000);
    for (const timeout of ["0", "0.00001", "-1", "Infinity", "100000", "invalid"])
      expect(() => stepTimeout(timeout)).toThrow("--timeout");
  });
});
