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
 * A corpus without a lockfile has nothing to freeze, so it is not installed. A version pinned in
 * `packageManager` or `devEngines.packageManager` runs through corepack, which otherwise picks its
 * own default and pnpm refuses to switch. npm can bootstrap Corepack if it isn't on PATH.
 * Bun comes from `pnpm dlx` if the local binary is missing or doesn't match the pin.
 * @param {string[]} files tracked files of the corpus, relative to its root
 * @param {any} manifest the corpus root's package.json
 * @param {{ bunVersion?: string, corepackPrefix?: string }} available Corepack's bootstrap prefix when it isn't on PATH, and the local Bun version
 * @returns {{ name: string, command: string[], env?: Record<string, string> } | undefined}
 */
export function installPlan(files, manifest = {}, { bunVersion, corepackPrefix } = {}) {
  const has = (file) => files.includes(file);
  const pinned = pinnedPackageManager(manifest);
  const plan = (name, args) => {
    const version = pinned?.name === name ? pinned.version : undefined;
    if (name === "bun" && (!bunVersion || (version && bunVersion !== version)))
      return {
        name,
        command: ["pnpm", "dlx", `bun@${version ?? "latest"}`, ...args],
        env: { COREPACK_ENABLE_PROJECT_SPEC: "0" },
      };
    const launcher =
      version && (name === "pnpm" || name === "yarn")
        ? [
            ...(corepackPrefix
              ? [
                  "npm",
                  "exec",
                  "--prefix",
                  corepackPrefix,
                  "--yes",
                  "--ignore-scripts",
                  "--package=corepack",
                  "--",
                ]
              : []),
            "corepack",
            `${name}@${version}`,
          ]
        : [name];
    return { name, command: [...launcher, ...args] };
  };
  // Without a workspace file of its own, pnpm adopts the nearest one above, such as Doctor's own
  // when the lab sits in this checkout, and installs that workspace instead of the corpus.
  if (has("pnpm-lock.yaml"))
    return plan("pnpm", [
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
      ...(has("pnpm-workspace.yaml") ? [] : ["--ignore-workspace"]),
    ]);
  if (has("package-lock.json")) return plan("npm", ["ci", "--ignore-scripts"]);
  if (has("bun.lock") || has("bun.lockb"))
    return plan("bun", ["install", "--frozen-lockfile", "--ignore-scripts"]);
  if (has("yarn.lock"))
    return has(".yarnrc.yml")
      ? plan("yarn", ["install", "--immutable", "--mode=skip-build"])
      : plan("yarn", ["install", "--frozen-lockfile", "--ignore-scripts"]);
  return undefined;
}

function pinnedPackageManager(manifest) {
  const spec = /^(\w+)@(\d+\.\d+\.\d+[^+]*)/.exec(manifest?.packageManager ?? "");
  if (spec) return { name: spec[1], version: spec[2] };
  const engines = [manifest?.devEngines?.packageManager].flat();
  const exact = engines.find((entry) => /^\d+\.\d+\.\d+/.test(entry?.version ?? ""));
  return exact && { name: exact.name, version: exact.version };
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
 * Whether a prepared copy can stand for the corpus: installed and every Nuxt app prepared, or
 * skipped by the Doctor module as incompatible. A copy that stopped halfway is read bare, so a
 * missing manifest never passes for a clean app.
 * @param {PreparedState} state
 * @returns {{ status: "ok" } | { status: "failed", reason: string }}
 */
export function preparedStatus(state) {
  if (state.install.status !== "ok")
    return {
      status: "failed",
      reason: `install ${state.install.status}: ${state.install.reason ?? "no reason recorded"}`,
    };
  const count = (status) => {
    const apps = state.nuxtApps.filter((app) => app.status === status);
    return (
      apps.length &&
      `nuxt prepare ${status} in ${apps.length} of ${state.nuxtApps.length} apps, first ${apps[0].dir}: ${apps[0].reason ?? "no reason recorded"}`
    );
  };
  const failed = count("failed");
  if (failed) return { status: "failed", reason: failed };
  // An app the Doctor module can't run in has no manifest to wait for; Doctor reports that gap.
  const unsupported = count("unsupported");
  return unsupported ? { status: "ok", reason: unsupported } : { status: "ok" };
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
  return preparedStatus(state).status === "ok"
    ? { summary, notes }
    : { summary: `read bare: ${summary}`, notes };
}

/**
 * @typedef {{ dir: string, status: "ok" | "failed" | "unsupported", registration: "corpus" | "lab", reason?: string, manifestDigest?: string }} PreparedApp
 * @typedef {{
 *   name: string,
 *   sha: string,
 *   doctor: string,
 *   doctorBuild?: string,
 *   preparedAt: string,
 *   status?: "ok" | "failed",
 *   reason?: string,
 *   install: { status: "ok" | "failed" | "skipped", packageManager?: string, seconds?: number, reason?: string },
 *   nuxtApps: PreparedApp[],
 * }} PreparedState
 */
