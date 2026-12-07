import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { globSync } from "tinyglobby";

export const manifestPath = ".nuxt/doctor.manifest.json";

export function stepTimeout(minutes) {
  const ms = Number(minutes) * 60_000;
  if (!Number.isInteger(ms) || ms < 1 || ms > 0xffff_ffff)
    throw new Error(
      "--timeout must specify a positive duration representable in whole milliseconds.",
    );
  return ms;
}

export function doctorBuild(dist) {
  const hash = createHash("sha256");
  for (const file of globSync("**/*.mjs", { cwd: dist }).sort()) {
    hash.update(JSON.stringify([file, manifestDigest(readFileSync(join(dist, file)))]));
  }
  return hash.digest("hex");
}

function manifestDigest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function manifestSnapshot(file) {
  try {
    const stat = statSync(file, { bigint: true });
    const bytes = readFileSync(file);
    const digest = manifestDigest(bytes);
    return {
      stamp: `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${digest}`,
      digest,
      nonce: JSON.parse(bytes.toString())?.perfManifestNonce,
    };
  } catch {
    return undefined;
  }
}

export function preparedManifest(before, after, nonce) {
  if (!after || after.stamp === before?.stamp) return undefined;
  return nonce && after.nonce === nonce ? { manifestDigest: after.digest } : {};
}

export function manifestProvenance(root, state, doctorCommit, build) {
  const notes = [];
  const verified = new Map(
    state.nuxtApps
      .filter((app) => app.status === "ok" && app.manifestDigest)
      .map((app) => [posix.join(app.dir, manifestPath), app.manifestDigest]),
  );
  const paths = new Set([
    ...verified.keys(),
    ...globSync([manifestPath, `**/${manifestPath}`], {
      cwd: root,
      dot: true,
      followSymbolicLinks: false,
      ignore: [...fixtureSegments, ".git"].map((segment) => `**/${segment}/**`),
    }),
  ]);
  for (const file of paths) {
    const digest = verified.get(file);
    if (!digest)
      notes.push(`${file}: unverified producer (not written by the lab's Doctor registration).`);
    else if (state.doctor !== doctorCommit || state.doctorBuild !== build)
      notes.push(`${file}: prepared with a different Doctor build; rerun install.`);
    else if (manifestSnapshot(join(root, file))?.digest !== digest)
      notes.push(`${file}: manifest changed or is missing; rerun install.`);
  }
  return notes;
}

export function precisionIncomplete(report, exitCode, provenanceNotes) {
  return report.status === "incomplete" || exitCode === 3 || provenanceNotes.length > 0;
}

// Paths that hold fixtures for someone's tests, not an app a developer runs.
const fixtureSegments = new Set(["test", "tests", "fixtures", "__fixtures__", "node_modules"]);
const nuxtConfig = /^nuxt\.config\.(?:ts|js|mjs|mts|cjs|cts)$/;

/**
 * The lab layer one Nuxt app extends. Each app gets its own: the manifest records the layer config's
 * mtime, so rewriting a shared config for the next app would mark every earlier manifest stale.
 * @param {string} labDir
 * @param {string} corpus
 * @param {string} appDir the app's directory relative to the corpus root, "." for the root
 */
export function labLayerDir(labDir, corpus, appDir) {
  const appId = createHash("sha256")
    .update(JSON.stringify([corpus, appDir]))
    .digest("hex");
  return join(labDir, "doctor-layer", `${corpus}--${appId}`);
}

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
    .map((file) => ({ dir: posix.dirname(file), config: file }))
    .filter(({ dir }) => !dir.split("/").some((segment) => fixtureSegments.has(segment)))
    .filter(({ dir }) => set.has(posix.join(dir, "package.json")))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

/**
 * What a precision table says about a corpus's preparation, and why coverage may still be partial.
 * @param {PreparedState | undefined} state
 * @returns {{ summary: string, notes: string[] }}
 */
export function describePrepared(state) {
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
  const summary = [
    installed ? `installed (${state.install.packageManager})` : `install ${state.install.status}`,
    apps.length ? `nuxt ${ready}/${apps.length}` : undefined,
  ]
    .filter(Boolean)
    .join(", ");
  return { summary, notes };
}

/**
 * @typedef {{ dir: string, status: "ok" | "failed", registration: "corpus" | "lab", reason?: string, manifestDigest?: string }} PreparedApp
 * @typedef {{
 *   name: string,
 *   sha: string,
 *   doctor: string,
 *   doctorBuild?: string,
 *   preparedAt: string,
 *   install: { status: "ok" | "failed" | "skipped", packageManager?: string, seconds?: number, reason?: string },
 *   nuxtApps: PreparedApp[],
 * }} PreparedState
 */
