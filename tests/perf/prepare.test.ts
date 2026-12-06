import { describe, expect, it } from "vite-plus/test";
import { describePrepared, installPlan, nuxtApps } from "../../perf/prepare.mjs";
import type { PreparedState } from "../../perf/prepare.mjs";

describe("corpus install plan", () => {
  it("freezes the lockfile and skips scripts for each package manager", () => {
    expect(installPlan(["package.json", "pnpm-lock.yaml"])?.command).toEqual([
      "pnpm",
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
    ]);
    expect(installPlan(["package-lock.json"])?.command).toEqual(["npm", "ci", "--ignore-scripts"]);
    expect(installPlan(["yarn.lock", ".yarnrc.yml"])?.command).toContain("--immutable");
    expect(installPlan(["yarn.lock"])?.command).toContain("--frozen-lockfile");
  });

  it("does not install a corpus that has no lockfile", () => {
    expect(installPlan(["package.json"])).toBeUndefined();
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
    expect(describePrepared(undefined, "abc").notes[0]).toContain("perf install");
  });

  it("names the apps nuxt prepare failed in", () => {
    const { summary, notes } = describePrepared(state, state.doctor);
    expect(summary).toBe("installed (pnpm), nuxt 1/2");
    expect(notes).toEqual(["nuxt prepare failed in docs: exit 1: boom"]);
  });

  it("flags manifests written by another Doctor build", () => {
    expect(describePrepared(state, "fedcba9876543210").notes.join("\n")).toContain("rerun install");
  });

  it("records a failed install without listing apps", () => {
    const failed: PreparedState = {
      ...state,
      install: { status: "failed", reason: "timed out after 10 minutes" },
      nuxtApps: [],
    };
    expect(describePrepared(failed, state.doctor)).toEqual({
      summary: "install failed",
      notes: ["install failed: timed out after 10 minutes"],
    });
  });
});
