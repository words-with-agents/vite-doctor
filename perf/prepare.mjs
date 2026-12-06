import { dirname, posix } from "node:path";

// Paths that hold fixtures for someone's tests, not an app a developer runs.
const fixtureSegments = new Set(["test", "tests", "fixtures", "__fixtures__", "node_modules"]);
const nuxtConfig = /^nuxt\.config\.(?:ts|js|mjs|mts|cjs|cts)$/;

/**
 * The package manager a corpus pins, from its lockfile, and the frozen, script-free install for it.
 * A corpus without a lockfile has nothing to freeze, so it is not installed.
 * @param {string[]} files tracked files of the corpus, relative to its root
 * @returns {{ name: string, command: string[] } | undefined}
 */
export function installPlan(files) {
  const has = (file) => files.includes(file);
  if (has("pnpm-lock.yaml"))
    return { name: "pnpm", command: ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"] };
  if (has("package-lock.json")) return { name: "npm", command: ["npm", "ci", "--ignore-scripts"] };
  if (has("bun.lock") || has("bun.lockb"))
    return { name: "bun", command: ["bun", "install", "--frozen-lockfile", "--ignore-scripts"] };
  if (has("yarn.lock"))
    return has(".yarnrc.yml")
      ? { name: "yarn", command: ["yarn", "install", "--immutable", "--mode=skip-build"] }
      : { name: "yarn", command: ["yarn", "install", "--frozen-lockfile", "--ignore-scripts"] };
  return undefined;
}

/**
 * Directories that hold an app: a Nuxt config next to a package.json, outside fixture folders.
 * @param {string[]} files tracked files of the corpus, relative to its root
 * @returns {{ dir: string, config: string }[]}
 */
export function nuxtApps(files) {
  const set = new Set(files);
  return files
    .filter((file) => nuxtConfig.test(posix.basename(file)))
    .map((file) => ({ dir: dirname(file), config: file }))
    .filter(({ dir }) => !dir.split("/").some((segment) => fixtureSegments.has(segment)))
    .filter(({ dir }) => set.has(posix.join(dir, "package.json")))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

/**
 * What a precision table says about a corpus's preparation, and why coverage may still be partial.
 * @param {PreparedState | undefined} state
 * @param {string} doctorCommit
 * @returns {{ summary: string, notes: string[] }}
 */
export function describePrepared(state, doctorCommit) {
  if (!state)
    return {
      summary: "not prepared",
      notes: ["not prepared: run `heavy pnpm perf install` to install it and run nuxt prepare."],
    };
  const notes = [];
  const installed = state.install.status === "ok";
  if (!installed)
    notes.push(`install ${state.install.status}: ${state.install.reason ?? "no reason recorded"}`);
  const apps = state.nuxtApps;
  const ready = apps.filter((app) => app.status === "ok").length;
  for (const app of apps.filter((entry) => entry.status !== "ok"))
    notes.push(
      `nuxt prepare ${app.status} in ${app.dir}: ${(app.reason ?? "no reason recorded").slice(0, 240)}`,
    );
  if (state.doctor !== doctorCommit)
    notes.push(
      `prepared with Doctor ${state.doctor.slice(0, 9)}, run with ${doctorCommit.slice(0, 9)}: rerun install to refresh the manifests.`,
    );
  const summary = [
    installed ? `installed (${state.install.packageManager})` : `install ${state.install.status}`,
    apps.length ? `nuxt ${ready}/${apps.length}` : undefined,
  ]
    .filter(Boolean)
    .join(", ");
  return { summary, notes };
}

/**
 * @typedef {{ dir: string, status: "ok" | "failed", registration: "corpus" | "lab", reason?: string }} PreparedApp
 * @typedef {{
 *   name: string,
 *   sha: string,
 *   doctor: string,
 *   preparedAt: string,
 *   install: { status: "ok" | "failed" | "skipped", packageManager?: string, seconds?: number, reason?: string },
 *   nuxtApps: PreparedApp[],
 * }} PreparedState
 */
