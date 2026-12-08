#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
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
} from "./prepare.mjs";
import { codeTable, findingSites, inventoryFinding, tallyCodes } from "./inventory.mjs";
import {
  auditTable,
  findingKey,
  joinVerdicts,
  mergeVerdicts,
  overMaxFalse,
  parseVerdict,
  parseVerdictFile,
  todoEntry,
} from "./verdicts.mjs";
import {
  checkLabels,
  labelsInPreset,
  mergeLabels,
  precisionConfig,
  precisionRules,
  precisionTable,
  unmeasuredReason,
  sampleFindings,
} from "./precision.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const labDir = resolve(process.env.PERF_LAB_DIR ?? join(repoRoot, ".perf-lab"));
const corporaDir = join(labDir, "corpora");
const labelsDir = join(here, "labels");
const verdictsDir = join(here, "verdicts");
const resultsDir = join(labDir, "results");
const preparedDir = join(labDir, "prepared");
const preparedRoot = (corpus) => join(preparedDir, corpus.name);
const preparedStateFile = (corpus) => join(preparedDir, `${corpus.name}.json`);
const probe = join(here, "probe.mjs");
const allCorpora = JSON.parse(readFileSync(join(here, "corpora.json"), "utf8"));
// Precision corpora are pinned for labels, not for timing, so measurements skip them.
const corpora = allCorpora.filter((corpus) => !corpus.precision);
const precisionCorpora = allCorpora.filter((corpus) => corpus.precision);
const allScenarios = [
  "nocache",
  "cold",
  "warm",
  "changed",
  "profile",
  "startup",
  "hook-cold",
  "hook-warm",
];

const [command, ...rest] = process.argv.slice(2);
const { values, positionals } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: {
    doctor: { type: "string", default: repoRoot },
    label: { type: "string" },
    corpus: { type: "string" },
    "corpus-path": { type: "string", multiple: true },
    runs: { type: "string", default: "3" },
    scenarios: { type: "string", default: allScenarios.join(",") },
    markdown: { type: "boolean", default: false },
    "allow-diff": { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    code: { type: "string" },
    preset: { type: "string" },
    "max-false": { type: "string", default: "2" },
    "allow-unread": { type: "boolean", default: false },
    stale: { type: "boolean", default: false },
    inventory: { type: "string" },
    seed: { type: "string", default: "precision" },
    timeout: { type: "string" },
    help: { type: "boolean", default: false },
  },
});

const commands = {
  prepare,
  install,
  run: locked(run),
  compare,
  trace: locked(trace),
  report,
  precision: locked(precision),
  inventory: locked(inventory),
  audit,
  verdicts,
  validate,
};
const installHelp = `install [--corpus a,b] [--timeout minutes] [--doctor path]
    Installs corpora and runs nuxt prepare so precision sees complete evidence. Run it through
    heavy, after pnpm build: HEAVY_MAX=3600 heavy pnpm perf install
    Trust boundary: this runs third-party install and Nuxt config code from the pinned corpora, with
    your ordinary filesystem and network permissions. The prepared directory is not a sandbox.
    Install scripts are disabled. This command is never part of precision, run or CI.`;
if (!commands[command] || values.help) {
  console.error(
    `Usage: node perf/lab.mjs <prepare|install|run|compare|trace|report|precision|inventory|audit|verdicts|validate> [options]\nSee perf/README.md.\n\n${installHelp}`,
  );
  process.exit(commands[command] && values.help ? 0 : 1);
}
// Nuxt CLIs before `--extends` ignore the flag, so their apps run nuxi's prepare steps with the
// layer as an override, importing the app's own Nuxt Kit.
const prepareWithLayerScript = `
const { loadNuxt, buildNuxt, writeTypes } = await import("nuxt/kit");
const nuxt = await loadNuxt({ cwd: process.cwd(), dotenv: { cwd: process.cwd() }, overrides: { _prepare: true, extends: [process.argv[1]] } });
await buildNuxt(nuxt);
await writeTypes(nuxt);
await nuxt.close();
process.exit(0);
`;

await commands[command]();

// Measurements edit corpus files and compete for CPU, so concurrent agents queue here.
function locked(fn) {
  return () => withLock("lock", fn);
}

async function withLock(name, fn) {
  const lock = join(labDir, name);
  mkdirSync(labDir, { recursive: true });
  let waited = false;
  for (;;) {
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, "pid"), String(process.pid));
      break;
    } catch {
      let owner = 0;
      try {
        owner = Number(readFileSync(join(lock, "pid"), "utf8").trim());
      } catch {}
      if (owner && !isAlive(owner)) {
        rmSync(lock, { recursive: true, force: true });
        continue;
      }
      if (!waited) console.error(`Waiting for another perf-lab run (pid ${owner})...`);
      waited = true;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function selectedCorpora() {
  const local = (values["corpus-path"] ?? []).map((entry) => {
    const [name, path, changeFile] = entry.split("=")[1]
      ? [entry.split("=")[0], ...entry.split("=")[1].split(":")]
      : [];
    if (!name || !path)
      throw new Error(`Expected --corpus-path name=/abs/path[:change/file.ts], got ${entry}`);
    return { name, local: resolve(path), changeFile };
  });
  // A local corpus is usually supplied to measure that checkout alone. Keep
  // the pinned corpora as the default when no local paths are provided, while
  // an explicit --corpus selection can combine either kind of input.
  const all = local.length ? [...corpora, ...local] : corpora;
  const wanted = values.corpus?.split(",").filter(Boolean);
  return wanted
    ? all.filter((corpus) => wanted.includes(corpus.name))
    : local.length
      ? local
      : corpora;
}

function cloneRoot(corpus) {
  return corpus.local ?? join(corporaDir, corpus.name);
}

// A corpus whose app sits in a subfolder of its repository (`root`) is measured there.
function projectRoot(corpus, clone) {
  return corpus.root ? join(clone, corpus.root) : clone;
}

function corpusRoot(corpus) {
  return projectRoot(corpus, cloneRoot(corpus));
}

async function prepare() {
  for (const corpus of selectedCorpora()) prepareCorpus(corpus);
}

// A prepared copy keeps the files its install wrote, so it is reset to the pin but never cleaned.
function prepareCorpus(corpus, root = cloneRoot(corpus), { keepIgnored = false } = {}) {
  if (corpus.local) return;
  mkdirSync(dirname(root), { recursive: true });
  if (existsSync(join(root, ".git"))) {
    const head = git(root, ["rev-parse", "HEAD"]).trim();
    if (head === corpus.sha) {
      git(root, ["checkout", "--quiet", "--", "."]);
      if (!keepIgnored) git(root, ["clean", "-fdxq"]);
      console.log(`${corpus.name}: ready at ${corpus.sha.slice(0, 12)}`);
      return;
    }
    rmSync(root, { recursive: true, force: true });
  }
  mkdirSync(root, { recursive: true });
  git(root, ["init", "--quiet"]);
  git(root, ["remote", "add", "origin", corpus.repo]);
  git(root, ["fetch", "--quiet", "--depth", "1", "origin", corpus.sha]);
  git(root, ["checkout", "--quiet", "FETCH_HEAD"]);
  console.log(`${corpus.name}: cloned ${corpus.repo} at ${corpus.sha.slice(0, 12)}`);
}

function readPreparedState(corpus) {
  const file = preparedStateFile(corpus);
  if (!existsSync(file) || !existsSync(preparedRoot(corpus))) return undefined;
  const state = JSON.parse(readFileSync(file, "utf8"));
  return state?.sha === corpus.sha && (state.status === "ok" || state.status === "failed")
    ? state
    : undefined;
}

// Installs a corpus's dependencies and runs `nuxt prepare` in its apps, so Doctor sees resolved
// packages and Nuxt's own manifest. It runs third-party install and config code, so it is never part
// of `precision` or `run`: the copy lives in .perf-lab/prepared and only `precision` reads it.
async function install() {
  const wanted = values.corpus?.split(",").map((name) => name.trim());
  const unknown = wanted?.filter((name) => !allCorpora.some((corpus) => corpus.name === name));
  if (unknown?.length)
    throw new Error(`Unknown corpus: ${unknown.map((name) => JSON.stringify(name)).join(", ")}`);
  const selected = wanted
    ? allCorpora.filter((corpus) => wanted.includes(corpus.name))
    : precisionCorpora.filter((corpus) => !corpus.optIn);
  if (!selected.length) throw new Error("No corpora selected.");
  const doctor = resolve(values.doctor);
  const distEntry = join(doctor, "dist/nuxt.mjs");
  if (!existsSync(distEntry))
    throw new Error(`No built Doctor at ${distEntry}. Run pnpm build first.`);
  const commit = git(doctor, ["rev-parse", "HEAD"]).trim();
  const build = doctorBuild(dirname(distEntry));
  const version = (command) => {
    const result = spawnSync(command, ["--version"], { encoding: "utf8", timeout: 5000 });
    return result.status === 0 ? result.stdout.trim() : undefined;
  };
  const corepackPrefix = version("corepack") ? undefined : join(labDir, "corepack-bootstrap");
  if (corepackPrefix) mkdirSync(corepackPrefix, { recursive: true });
  const available = { bunVersion: version("bun"), corepackPrefix };
  mkdirSync(preparedDir, { recursive: true });
  // Each corpus locks alone, so one job per corpus installs in parallel.
  for (const corpus of selected)
    await withLock(`install-${corpus.name}.lock`, () =>
      installCorpus(corpus, { distEntry, commit, build, available }),
    );
}

function installCorpus(corpus, { distEntry, commit, build, available }) {
  const timeoutMs = stepTimeout(values.timeout ?? corpus.installTimeout ?? 10);
  const clone = preparedRoot(corpus);
  rmSync(preparedStateFile(corpus), { force: true });
  prepareCorpus(corpus, clone, { keepIgnored: true });
  const root = projectRoot(corpus, clone);
  const files = git(root, ["ls-files"]).split("\n").filter(Boolean);
  const state = {
    name: corpus.name,
    sha: corpus.sha,
    doctor: commit,
    doctorBuild: build,
    preparedAt: new Date().toISOString(),
    install: { status: "skipped", reason: "no lockfile, so nothing to install frozen" },
    nuxtApps: [],
  };
  const pkg = existsSync(join(root, "package.json"))
    ? JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    : {};
  const plan = installPlan(files, pkg, available);
  if (plan) {
    console.log(`${corpus.name}: ${plan.command.join(" ")}`);
    const step = runStep(plan.command, root, timeoutMs, plan.env);
    // A workspace whose apps load sibling packages from `dist`, or sit in a project of their own,
    // names the commands that build or install them.
    let failure = step.ok ? undefined : step.reason;
    let seconds = step.seconds;
    for (const command of step.ok ? (corpus.prepareCommands ?? []) : []) {
      console.log(`${corpus.name}: ${command.join(" ")}`);
      const setup = runStep(command, root, timeoutMs);
      seconds += setup.seconds;
      if (setup.ok) continue;
      failure = `${command.join(" ")}: ${setup.reason}`;
      break;
    }
    state.install = {
      status: failure ? "failed" : "ok",
      packageManager: plan.name,
      seconds,
      ...(failure ? { reason: failure } : {}),
    };
  }
  if (state.install.status === "ok") {
    for (const app of nuxtApps(files)) {
      const dir = join(root, app.dir);
      const own = readFileSync(join(root, app.config), "utf8").includes("vite-doctor");
      const nonce = own ? undefined : randomUUID();
      // An app whose config does not register vite-doctor/nuxt gets the local build through a layer.
      const layer = labLayerDir(labDir, corpus.name, app.dir);
      if (nonce) {
        mkdirSync(layer, { recursive: true });
        writeFileSync(
          join(layer, "nuxt.config.mjs"),
          `export default { modules: ${JSON.stringify([[distEntry, { __perfManifestNonce: nonce }]])} }\n`,
        );
      }
      const manifest = join(dir, manifestPath);
      const before = manifestSnapshot(manifest);
      const bin = findBin(dir, root, "nuxt");
      const command =
        own || !bin
          ? [bin ?? "nuxt", "prepare"]
          : nuxiHasExtends(bin, dir)
            ? [bin, "prepare", "--extends", layer]
            : [process.execPath, "--input-type=module", "-e", prepareWithLayerScript, layer];
      console.log(`${corpus.name}: nuxt prepare in ${app.dir}${own ? "" : " (lab layer)"}`);
      const step = bin
        ? runStep(command, dir, timeoutMs)
        : { ok: false, reason: "nuxt is not installed for this app" };
      const output = step.ok && preparedManifest(before, manifestSnapshot(manifest), nonce);
      const unsupported = step.ok && !output && incompatibleModule(step.output);
      state.nuxtApps.push({
        dir: app.dir,
        status: output ? "ok" : unsupported ? "unsupported" : "failed",
        registration: own ? "corpus" : "lab",
        seconds: step.seconds,
        ...(output
          ? output
          : {
              reason:
                unsupported ||
                (step.ok ? "nuxt prepare did not write a fresh doctor.manifest.json" : step.reason),
            }),
      });
    }
  }
  Object.assign(state, preparedStatus(state));
  writeFileSync(preparedStateFile(corpus), `${JSON.stringify(state, null, 2)}\n`);
  const { summary, notes } = describePrepared(state);
  console.log(`${corpus.name}: ${state.status}, ${summary}`);
  for (const note of [...notes, ...manifestProvenance(root, state, commit, build)])
    console.log(`  ${note}`);
}

// Nuxt skips a module whose compatibility range excludes the app, and says why in a warning.
function incompatibleModule(output) {
  const match = /Module `vite-doctor` is disabled due to incompatibility issues:\s*-\s*(.+)/.exec(
    output ?? "",
  );
  return match && `Doctor's Nuxt module does not run here: ${match[1].trim()}`;
}

function nuxiHasExtends(bin, cwd) {
  const help = spawnSync(bin, ["prepare", "--help"], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  return `${help.stdout}${help.stderr}`.includes("--extends");
}

function findBin(from, stop, name) {
  for (let dir = from; ; dir = dirname(dir)) {
    const bin = join(dir, "node_modules/.bin", name);
    if (existsSync(bin)) return bin;
    if (dir === stop || dir === dirname(dir)) return undefined;
  }
}

// A step that fails or runs past the limit is recorded and skipped, never retried.
function runStep(command, cwd, timeoutMs, env = {}) {
  const started = performance.now();
  const child = spawnSync(command[0], command.slice(1), {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024 * 64,
    env: { ...process.env, CI: "1", NO_COLOR: "1", NUXT_TELEMETRY_DISABLED: "1", ...env },
  });
  const seconds = Math.round((performance.now() - started) / 1000);
  const output = `${child.stderr ?? ""}\n${child.stdout ?? ""}`;
  if (child.status === 0) return { ok: true, seconds, output };
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    // Node's deprecation and module-type warnings precede the real error and say "error" too.
    .filter((line) => line && !/Warning:|--trace-(deprecation|warnings)/.test(line));
  // The first error line names the cause; the tail of a stack trace does not.
  const first = lines.findIndex((line) => /error|ERR_/i.test(line));
  const tail = lines
    .slice(Math.max(first, 0), Math.max(first, 0) + 3)
    .join(" | ")
    .slice(0, 500);
  const reason =
    child.error?.code === "ETIMEDOUT"
      ? `timed out after ${timeoutMs / 60_000} minutes`
      : `exit ${child.status ?? child.signal ?? child.error?.message}: ${tail}`;
  return { ok: false, seconds, reason };
}

// A new Rule is judged on the same pinned projects every time: labeled positives must be reported,
// labeled controls must not, and the rest of the findings are there for the author to read.
// `--all` checks every labels file in one Doctor run per corpus; `--preset` runs the preset alone,
// so a code that left it stops firing instead of being forced back on.
async function precision() {
  const preset = values.preset;
  if (preset !== undefined && !["auto", "strict"].includes(preset))
    throw new Error(`Unknown preset ${preset}: use auto or strict.`);
  if (values.all && values.code) throw new Error("Pass --all or --code <CODE>, not both.");
  if (!values.all && !values.code)
    throw new Error("Expected --code <CODE> or --all. See perf/README.md.");
  const loaded = values.all ? loadAllLabels() : [loadLabels(values.code)];
  const wanted = values.corpus?.split(",").map((name) => name.trim());
  const unknown = wanted?.filter(
    (name) => !precisionCorpora.some((corpus) => corpus.name === name),
  );
  if (unknown?.length)
    throw new Error(
      `Unknown precision corpus: ${unknown.map((name) => JSON.stringify(name)).join(", ")}`,
    );
  const selected = wanted
    ? precisionCorpora.filter((corpus) => wanted.includes(corpus.name))
    : precisionCorpora.filter((corpus) => !corpus.optIn || (values.all && corpus.campaign));
  if (!selected.length) throw new Error("No precision corpora selected.");
  checkLabelCorpora(loaded);

  const doctor = resolve(values.doctor);
  const cli = join(doctor, "dist/cli.mjs");
  if (!existsSync(cli)) throw new Error(`No built CLI at ${cli}. Run pnpm build first.`);
  const { checked: labelsList, skipped } = preset
    ? labelsInPreset(loaded, await doctorRulePacks(doctor), preset)
    : { checked: loaded, skipped: [] };
  // An explicit config keeps each corpus's own doctor.config.json out of the run, and naming the
  // Rule runs it even when no preset includes it. A workspace Rule also needs its analysis.
  const name = values.all ? "all" : values.code;
  const rules = precisionRules(labelsList, preset);
  // A corpus a label declares something for gets its own config; the others share the base one.
  const argsFor = (corpus) => {
    const declares = labelsList.some((labels) => labels.declarations?.[corpus]);
    const configFile = join(
      labDir,
      "precision",
      `${name}${preset ? `.${preset}` : ""}${declares ? `.${corpus}` : ""}.config.json`,
    );
    mkdirSync(dirname(configFile), { recursive: true });
    writeFileSync(
      configFile,
      `${JSON.stringify(precisionConfig(labelsList, preset, corpus), null, 2)}\n`,
    );
    return [
      "--no-cache",
      "--config",
      configFile,
      ...(rules.length ? ["--rules", rules.join(",")] : []),
    ];
  };
  const args = argsFor(undefined);
  const doctorShort = git(doctor, ["rev-parse", "--short", "HEAD"]).trim();
  console.log(
    values.all
      ? `${labelsList.length} labeled codes${preset ? `, preset ${preset}` : ""} on Doctor ${doctorShort}`
      : `${values.code} (${loaded[0].rule})${preset ? `, preset ${preset}` : ""} on Doctor ${doctorShort}`,
  );
  console.log(`Invocation: node dist/cli.mjs <corpus> --format json ${args.join(" ")}\n`);
  if (skipped.length)
    console.log(
      `Not in preset ${preset}, skipped: ${skipped.map((labels) => `${labels.code} (${labels.rule})`).join(", ")}`,
    );
  if (!labelsList.length) {
    console.log(`\nSKIP: no labeled code runs under preset ${preset}.`);
    return;
  }
  const corpusArgs = new Map(selected.map(({ name }) => [name, argsFor(name)]));
  const omitted = precisionCorpora.filter((corpus) => corpus.optIn && !selected.includes(corpus));
  if (omitted.length)
    console.log(`Opt-in corpora not checked: ${omitted.map((corpus) => corpus.name).join(", ")}`);

  // A corpus prepared by `perf install` is read where it was installed; the others stay bare.
  const preparation = new Map(selected.map((corpus) => [corpus.name, readPreparedState(corpus)]));
  for (const corpus of selected)
    if (preparation.get(corpus.name)?.status !== "ok") prepareCorpus(corpus);
  const doctorCommit = git(doctor, ["rev-parse", "HEAD"]).trim();
  const build = doctorBuild(dirname(cli));
  const codes = new Set(labelsList.map((labels) => labels.code));
  const findings = [];
  const incomplete = [];
  const preparationFailures = [];
  const crashed = new Set();
  console.log("\n| Corpus | Pin | Prepared | Files | Findings | Coverage |");
  console.log("|---|---|---|---:|---:|---|");
  for (const corpus of selected) {
    const recorded = preparation.get(corpus.name);
    const state = recorded?.status === "ok" ? recorded : undefined;
    const { summary, notes } = describePrepared(recorded);
    if (recorded?.status === "failed")
      preparationFailures.push(...notes.map((note) => `  ${corpus.name}: ${note}`));
    const root = projectRoot(corpus, state ? preparedRoot(corpus) : cloneRoot(corpus));
    let sample;
    try {
      sample = runDoctor(cli, doctor, root, corpusArgs.get(corpus.name));
    } catch (error) {
      if (!values.all) throw error;
      crashed.add(corpus.name);
      console.log(
        `| ${corpus.name} | ${corpus.sha.slice(0, 8)} | - | - | - | FAILED: ${String(error.message).split("\n")[0]} |`,
      );
      continue;
    }
    const own = sample.report.diagnostics
      .filter((diagnostic) => codes.has(diagnostic.code))
      .flatMap((diagnostic) => findingSites(inventoryFinding(corpus.name, diagnostic)))
      .map(({ code, file, line, message }) => ({
        corpus: corpus.name,
        code,
        file,
        line,
        message,
      }));
    findings.push(...own);
    const provenance = state ? manifestProvenance(root, state, doctorCommit, build) : [];
    const partial = precisionIncomplete(sample.report, sample.exitCode, provenance);
    if (partial)
      incomplete.push({
        name: corpus.name,
        gaps: sample.report.evidenceGaps ?? [],
        notes: recorded?.status === "failed" ? [] : notes,
        provenance,
      });
    console.log(
      `| ${corpus.name} | ${corpus.sha.slice(0, 8)} | ${summary} | ${sample.files} | ${own.length} | ${partial ? "incomplete" : "complete"} |`,
    );
  }
  if (preparationFailures.length)
    console.log(`\nPreparation failures:\n${preparationFailures.join("\n")}`);
  if (incomplete.length) {
    console.log("\nIncomplete coverage: counts and label results reflect available evidence only.");
    for (const { name, gaps, notes, provenance } of incomplete) {
      if (!gaps.length && !provenance.length)
        console.log(`  ${name}: Doctor reported incomplete evidence.`);
      for (const gap of gaps) console.log(`  ${name}: ${gap.message}`);
      for (const note of notes) console.log(`  ${name}: ${note}`);
      for (const note of provenance) console.log(`  ${name}: ${note}`);
    }
  }

  const inScope = (label) => selected.some((corpus) => corpus.name === label.corpus);
  const results = labelsList.map((labels) => {
    const own = findings.filter((finding) => finding.code === labels.code);
    const positives = (labels.positives ?? []).filter(inScope);
    const controls = (labels.controls ?? []).filter(inScope);
    const unchecked = [...positives, ...controls].filter((label) => crashed.has(label.corpus));
    const available = (label) => !crashed.has(label.corpus);
    const checked = checkLabels(
      { positives: positives.filter(available), controls: controls.filter(available) },
      own,
    );
    return { labels, findings: own, checked, unchecked };
  });
  const where = (label) => `${label.corpus} ${label.file}${label.line ? `:${label.line}` : ""}`;
  const note = (label) => (label.note ? `: ${label.note}` : "");
  if (values.all) {
    console.log(`\n${precisionTable(results)}`);
    for (const { labels, checked, unchecked } of results) {
      for (const { label } of checked.positives.filter((entry) => !entry.reported))
        console.log(`  ${labels.code} MISSED ${where(label)}${note(label)}`);
      for (const { label } of checked.controls.filter((entry) => entry.reported.length))
        console.log(`  ${labels.code} REPORTED ${where(label)}${note(label)}`);
      for (const label of unchecked)
        console.log(`  ${labels.code} UNCHECKED ${where(label)}${note(label)}`);
    }
  } else {
    const [{ checked, findings: own }] = results;
    console.log(
      `\nPositives reported: ${checked.positives.filter((entry) => entry.reported).length}/${checked.positives.length}`,
    );
    for (const { label, reported } of checked.positives)
      console.log(`  ${reported ? "ok     " : "MISSED "} ${where(label)}${note(label)}`);
    console.log(
      `Controls reported: ${checked.controls.filter((entry) => entry.reported.length).length}/${checked.controls.length}`,
    );
    for (const { label, reported } of checked.controls)
      console.log(`  ${reported.length ? "REPORTED" : "ok      "} ${where(label)}${note(label)}`);
    const shown = sampleFindings(own, `${values.seed}:${values.code}`);
    console.log(
      `\n${shown.length === own.length ? `All ${own.length} findings` : `Seeded sample (${values.seed}) of ${shown.length} of ${own.length} findings`}:`,
    );
    for (const finding of shown)
      console.log(`  ${where(finding)}  ${finding.message.split(/(?<=\.)\s/)[0]}`);
  }
  const failed = results.filter((result) => !result.checked.ok);
  // A code named with --code that measures nothing fails; under --all it shows as "unmeasured" in the
  // table, so a code whose labels are still to come doesn't block the codes that have them.
  const unmeasured = values.all
    ? undefined
    : unmeasuredReason(results[0].checked) &&
      `${values.code} is unmeasured: ${unmeasuredReason(results[0].checked)} in the selected corpora`;
  if (failed.length || crashed.size || unmeasured) {
    const reasons = [];
    if (failed.length)
      reasons.push(
        `${failed.map((result) => result.labels.code).join(", ")} missed a positive or reported a control`,
      );
    if (crashed.size) reasons.push(`Doctor failed on ${[...crashed].join(", ")}`);
    if (unmeasured) reasons.push(unmeasured);
    console.log(`\nFAIL: ${reasons.join("; ")}.`);
    process.exitCode = 1;
  } else {
    const label = values.all ? `${labelsList.length} codes` : values.code;
    console.log(
      incomplete.length
        ? `\nPASS: ${label} (labels only; coverage incomplete)`
        : `\nPASS: ${label}`,
    );
  }
}

// The Rule Packs a Doctor build ships, read from its public `rule-packs/*` exports. Nuxt's packs
// come from a factory, the others are exported values.
async function doctorRulePacks(doctor) {
  const { exports } = JSON.parse(readFileSync(join(doctor, "package.json"), "utf8"));
  const packs = new Map();
  for (const [key, target] of Object.entries(exports)) {
    if (!key.startsWith("./rule-packs/")) continue;
    const entry = await import(pathToFileURL(join(doctor, target)).href);
    for (const value of [...Object.values(entry), ...(entry.nuxtRulePacks?.() ?? [])])
      if (Array.isArray(value?.rules) && value.presets) packs.set(value.name, value);
  }
  return [...packs.values()];
}

function loadAllLabels() {
  return readdirSync(labelsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map(loadLabels);
}

function checkLabelCorpora(loaded) {
  for (const labels of loaded) {
    const names = [
      ...labels.positives.map((label) => label.corpus),
      ...labels.controls.map((label) => label.corpus),
      ...Object.keys(labels.declarations ?? {}),
    ];
    for (const name of names) {
      if (!precisionCorpora.some((corpus) => corpus.name === name))
        throw new Error(`Labels of ${labels.code} name unknown corpus ${name}`);
    }
  }
}

// Parses every label shape file and verdict line with the validators precision and audit use, so a
// malformed one fails without a corpus or an inventory.
function validate() {
  const labels = loadAllLabels();
  checkLabelCorpora(labels);
  const verdicts = loadVerdicts();
  console.log(`${labels.length} labeled codes and ${verdicts.length} verdicts are valid.`);
}

function loadLabels(code) {
  const dir = join(labelsDir, code);
  if (!existsSync(dir))
    throw new Error(`No labels at ${relative(process.cwd(), dir)}. See perf/README.md.`);
  const files = readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => {
      const path = join(dir, file);
      try {
        return {
          shape: file.slice(0, -".json".length),
          labels: JSON.parse(readFileSync(path, "utf8")),
        };
      } catch (error) {
        throw new Error(`${relative(process.cwd(), path)}: ${error.message}`);
      }
    });
  return mergeLabels(code, files);
}

function readInventory() {
  if (!values.inventory) throw new Error("Expected --inventory <file>. See perf/README.md.");
  const file = resolve(values.inventory);
  const bytes = readFileSync(file);
  return JSON.parse((file.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8"));
}

// Every verdict line under perf/verdicts/<corpus>/<CODE>.jsonl.
function loadVerdicts() {
  if (!existsSync(verdictsDir)) return [];
  return readdirSync(verdictsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap(({ name: corpus }) => {
      if (!precisionCorpora.some((entry) => entry.name === corpus))
        throw new Error(`perf/verdicts/${corpus} is not a precision corpus.`);
      return readdirSync(join(verdictsDir, corpus))
        .filter((file) => file.endsWith(".jsonl"))
        .flatMap((file) =>
          parseVerdictFile(readFileSync(join(verdictsDir, corpus, file), "utf8"), {
            corpus,
            code: file.slice(0, -".jsonl".length),
            where: `perf/verdicts/${corpus}/${file}`,
          }),
        );
    });
}

function partitionStaleVerdicts(inventory, stale) {
  const complete = new Set(
    inventory.corpora
      .filter((entry) => !entry.error && entry.coverage === "complete")
      .map((entry) => entry.name),
  );
  const byCoverage = Map.groupBy(stale, (verdict) => complete.has(verdict.corpus));
  return { prunable: byCoverage.get(true) ?? [], retained: byCoverage.get(false) ?? [] };
}

// The false rate of every code an inventory reports, joined from the verdicts read on its findings.
// It fails when a code is over `--max-false` percent of its read findings, when a code has findings
// nobody read (unless `--allow-unread`), or when a corpus failed in the inventory.
async function audit() {
  const inventory = readInventory();
  const maxFalse = Number(values["max-false"]);
  if (!Number.isFinite(maxFalse) || maxFalse < 0)
    throw new Error(`--max-false must be a percentage, got ${values["max-false"]}.`);
  const verdicts = loadVerdicts();
  const { rows, stale } = joinVerdicts(inventory, verdicts);
  const name = `inventory ${inventory.label} (Doctor ${inventory.doctor.slice(0, 7)}, preset ${inventory.preset})`;
  console.log(`${verdicts.length} verdicts joined with the ${name}\n`);
  console.log(auditTable(rows));
  const failed = inventory.corpora.filter((entry) => entry.error);
  if (failed.length)
    console.log(
      `\nCorpora the ${name} could not run, so their findings are not counted:\n${failed.map((entry) => `- ${entry.name}: ${entry.error.split("\n")[0]}`).join("\n")}`,
    );
  const incomplete = inventory.corpora.filter(
    (entry) => !entry.error && entry.coverage === "incomplete",
  );
  if (incomplete.length)
    console.log(
      `\nIncomplete corpus coverage:\n${incomplete
        .map(({ name, gaps }) => `- ${name}: ${gaps?.join("; ") || "no evidence gaps recorded"}`)
        .join("\n")}`,
    );
  if (stale.length) {
    console.log(
      `\n${stale.length} stale verdicts have no matching finding and evidence and count for nothing.${values.stale ? "" : " List them with --stale."}`,
    );
    if (values.stale) {
      const { prunable, retained } = partitionStaleVerdicts(inventory, stale);
      console.log(`Prune would remove ${prunable.length} stale verdicts:`);
      for (const verdict of prunable) console.log(JSON.stringify(verdict));
      if (retained.length) {
        console.log(
          `Prune would keep ${retained.length} stale verdicts without complete coverage:`,
        );
        for (const verdict of retained) console.log(JSON.stringify(verdict));
      }
    }
  }
  const failures = [];
  const over = overMaxFalse(rows, maxFalse);
  if (over.length) {
    const summary = over.map((row) => {
      const rounded = Number(row.falsePercent.toFixed(1));
      return `${row.code} ${rounded > maxFalse ? rounded : row.falsePercent}%`;
    });
    failures.push(`Over ${maxFalse}% false: ${summary.join(", ")}.`);
  }
  const unread = rows.filter((row) => row.unread);
  if (unread.length && !values["allow-unread"])
    failures.push(
      `${unread.reduce((sum, row) => sum + row.unread, 0)} findings in ${unread.length} codes have no verdict; list them with perf verdicts todo.`,
    );
  if (failed.length) failures.push(`${failed.length} corpora failed in the ${name}.`);
  if (!failures.length) {
    console.log(
      `\nPASS${incomplete.length ? " (observed findings only)" : ""}: every code is at most ${maxFalse}% false over its read findings${unread.length ? ", with unread findings allowed" : " and every observed finding has a verdict"}.`,
    );
    return;
  }
  console.log(`\nFAIL: ${failures.join(" ")}`);
  process.exitCode = 1;
}

// `todo` prints the inventory's findings that have no verdict as JSONL, with source lines, for a
// reader. `add` records verdict lines read from a file or stdin.
async function verdicts() {
  const [action, file] = positionals;
  if (action === "todo") return verdictsTodo();
  if (action === "add") return verdictsAdd(file);
  if (action === "prune") return verdictsPrune();
  throw new Error(
    "Expected perf verdicts todo, perf verdicts add or perf verdicts prune. See perf/README.md.",
  );
}

function verdictsTodo() {
  const inventory = readInventory();
  const wanted = (value) => value?.split(",").map((entry) => entry.trim());
  const corpora = wanted(values.corpus);
  const codes = wanted(values.code);
  const { unread } = joinVerdicts(inventory, loadVerdicts());
  const corporaByName = new Map(inventory.corpora.map((entry) => [entry.name, entry]));
  const readers = new Map();
  for (const finding of unread) {
    if (corpora && !corpora.includes(finding.corpus)) continue;
    if (codes && !codes.includes(finding.code)) continue;
    const entry = corporaByName.get(finding.corpus);
    if (!readers.has(entry.name)) readers.set(entry.name, inventorySourceReader(entry));
    const readSource = readers.get(entry.name);
    console.log(JSON.stringify(todoEntry(finding, inventory.doctor, readSource, entry.sha)));
  }
}

function inventorySourceReader({ name, prepared, sha }) {
  const corpus = precisionCorpora.find((candidate) => candidate.name === name);
  const clone = join(prepared ? preparedDir : corporaDir, name);
  const readGit = (args) => {
    const result = spawnSync("git", ["--no-replace-objects", ...args], {
      cwd: clone,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    return result.status === 0 ? result.stdout : undefined;
  };
  if (
    typeof sha !== "string" ||
    !/^[0-9a-f]{40}$/.test(sha) ||
    !existsSync(join(clone, ".git")) ||
    readGit(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`])?.trim() !== sha
  ) {
    throw new Error(
      `${name}: inventory pin ${sha ?? "(missing)"} is not available in ${clone}. Restore that corpus pin or run a new inventory.`,
    );
  }
  const sources = new Map();
  return (file) => {
    if (!sources.has(file)) {
      const path = corpus?.root ? `${corpus.root}/${file}` : file;
      sources.set(file, readGit(["cat-file", "blob", `${sha}:${path}`]));
    }
    return sources.get(file);
  };
}

function verdictsAdd(file) {
  const text = readFileSync(file ?? 0, "utf8");
  const added = text
    .split("\n")
    .map((line, index) => ({ line, at: `${file ?? "stdin"}:${index + 1}` }))
    .filter(({ line }) => line.trim())
    .map(({ line, at }) => {
      const verdict = parseVerdict(JSON.parse(line), at);
      if (!precisionCorpora.some((corpus) => corpus.name === verdict.corpus))
        throw new Error(`${at}: ${verdict.corpus} is not a precision corpus`);
      if (!verdict.evidence) throw new Error(`${at}: evidence is required; copy it from todo`);
      return verdict;
    });
  const byFile = Map.groupBy(added, (verdict) => join(verdict.corpus, `${verdict.code}.jsonl`));
  let replaced = 0;
  for (const [path, list] of byFile) {
    const target = join(verdictsDir, path);
    const [{ corpus, code }] = list;
    const existing = existsSync(target)
      ? parseVerdictFile(readFileSync(target, "utf8"), { corpus, code, where: path })
      : [];
    const merged = mergeVerdicts(existing, list);
    replaced += merged.replaced;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, merged.text);
  }
  console.log(
    `Recorded ${added.length} verdicts in ${byFile.size} files${replaced ? `, replacing ${replaced}` : ""}.`,
  );
}

function verdictsPrune() {
  const inventory = readInventory();
  const { stale } = joinVerdicts(inventory, loadVerdicts());
  const { prunable } = partitionStaleVerdicts(inventory, stale);
  const files = Map.groupBy(prunable, ({ corpus, code }) => join(corpus, `${code}.jsonl`));
  for (const [path, list] of files) {
    const target = join(verdictsDir, path);
    const [{ corpus, code }] = list;
    const drop = new Set(list.map(findingKey));
    const kept = parseVerdictFile(readFileSync(target, "utf8"), {
      corpus,
      code,
      where: path,
    }).filter((verdict) => !drop.has(findingKey(verdict)));
    if (kept.length) writeFileSync(target, mergeVerdicts([], kept).text);
    else rmSync(target);
  }
  console.log(`Pruned ${prunable.length} stale verdicts from ${files.size} files.`);
}

// Every finding of every code on the selected corpora, for labeling. Each corpus runs under a config
// that only extends a preset, so its own doctor.config.json stays out.
async function inventory() {
  const preset = values.preset ?? "auto";
  if (!["auto", "strict"].includes(preset))
    throw new Error(`Unknown preset ${preset}: use auto or strict.`);
  const wanted = values.corpus?.split(",").map((name) => name.trim());
  const unknown = wanted?.filter(
    (name) => !precisionCorpora.some((corpus) => corpus.name === name),
  );
  if (unknown?.length)
    throw new Error(
      `Unknown precision corpus: ${unknown.map((name) => JSON.stringify(name)).join(", ")}`,
    );
  const selected = wanted
    ? precisionCorpora.filter((corpus) => wanted.includes(corpus.name))
    : precisionCorpora.filter((corpus) => corpus.campaign);
  if (!selected.length) throw new Error("No precision corpora selected.");

  const doctor = resolve(values.doctor);
  const cli = join(doctor, "dist/cli.mjs");
  if (!existsSync(cli)) throw new Error(`No built CLI at ${cli}. Run pnpm build first.`);
  const doctorCommit = git(doctor, ["rev-parse", "HEAD"]).trim();
  const label = values.label ?? `${preset}-${doctorCommit.slice(0, 7)}`;
  const dir = join(labDir, "inventory");
  const configFile = join(dir, `${label}.config.json`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(configFile, `${JSON.stringify({ extends: preset }, null, 2)}\n`);

  const build = doctorBuild(dirname(cli));
  const findings = [];
  const results = [];
  for (const corpus of selected) {
    const entry = {
      name: corpus.name,
      sha: corpus.sha,
      prepared: false,
      install: { status: "not installed" },
    };
    results.push(entry);
    try {
      const recorded = readPreparedState(corpus);
      if (recorded) entry.install = { status: recorded.status, reason: recorded.reason };
      const state = recorded?.status === "ok" ? recorded : undefined;
      if (!state) prepareCorpus(corpus);
      const clone = state ? preparedRoot(corpus) : cloneRoot(corpus);
      const root = projectRoot(corpus, clone);
      if (state) {
        const head = existsSync(join(clone, ".git"))
          ? git(clone, ["rev-parse", "HEAD"]).trim()
          : "missing";
        if (head !== corpus.sha)
          throw new Error(
            `Prepared checkout HEAD is ${head}; expected ${corpus.sha}. Rerun perf install.`,
          );
        entry.prepared = true;
      }
      const sample = runDoctor(
        cli,
        doctor,
        root,
        ["--no-cache", "--config", configFile],
        {},
        15 * 60_000,
      );
      const provenance = state ? manifestProvenance(root, state, doctorCommit, build) : [];
      const partial = precisionIncomplete(sample.report, sample.exitCode, provenance);
      const own = sample.report.diagnostics.map((diagnostic) =>
        inventoryFinding(corpus.name, diagnostic),
      );
      Object.assign(entry, {
        files: sample.files,
        coverage: partial ? "incomplete" : "complete",
        gaps: [...(sample.report.evidenceGaps ?? []).map((gap) => gap.message), ...provenance],
        findings: own.length,
      });
      findings.push(...own);
    } catch (error) {
      entry.error = error instanceof Error ? error.message.slice(0, 500) : String(error);
    }
  }

  const file = join(dir, `${label}.json`);
  writeFileSync(
    file,
    `${JSON.stringify({ label, doctor: doctorCommit, preset, corpora: results, findings }, null, 2)}\n`,
  );
  console.log(`Doctor ${doctorCommit.slice(0, 7)}, preset ${preset}, ${findings.length} findings`);
  console.log(`Written to ${relative(process.cwd(), file)}\n`);
  console.log(codeTable(tallyCodes(findings)));
  console.log("\n| Corpus | Pin | Install | Files | Findings | Coverage |");
  console.log("|---|---|---|---:|---:|---|");
  for (const entry of results)
    console.log(
      `| ${entry.name} | ${entry.sha.slice(0, 8)} | ${entry.install.status}${entry.install.reason ? `: ${entry.install.reason.slice(0, 160)}` : ""} | ${entry.files ?? "-"} | ${entry.findings ?? "-"} | ${entry.error ? `FAILED: ${entry.error.split("\n")[0]}` : entry.coverage} |`,
    );
  const failed = results.filter((entry) => entry.error);
  if (failed.length) process.exitCode = 1;
}

async function run() {
  const doctor = resolve(values.doctor);
  const cli = join(doctor, "dist/cli.mjs");
  if (!existsSync(cli)) throw new Error(`No built CLI at ${cli}. Run pnpm build first.`);
  const label = values.label ?? `${git(doctor, ["rev-parse", "--short", "HEAD"]).trim()}`;
  const runs = Number(values.runs);
  const scenarios = values.scenarios.split(",");
  const results = {
    label,
    doctor,
    commit: git(doctor, ["rev-parse", "HEAD"]).trim(),
    node: process.version,
    date: new Date().toISOString(),
    corpora: {},
  };

  if (scenarios.includes("startup")) results.startup = measureStartup(doctor, runs);

  for (const corpus of selectedCorpora()) {
    const root = corpusRoot(corpus);
    if (!existsSync(root))
      throw new Error(`Missing corpus ${corpus.name}. Run the prepare command.`);
    const entry = (results.corpora[corpus.name] = {});
    for (const scenario of scenarios) {
      if (scenario === "startup") continue;
      if ((scenario === "changed" || scenario.startsWith("hook-")) && !corpus.changeFile) continue;
      const samples = [];
      const count = scenario === "profile" ? 1 : runs;
      if (scenario === "warm" || scenario === "hook-cold") runDoctor(cli, doctor, root, []);
      if (scenario === "hook-warm") runHook(cli, doctor, root, corpus, ["--server"]);
      try {
        for (let index = 0; index < count; index++) {
          if (scenario === "cold") clearCache(root);
          samples.push(runScenario(scenario, cli, doctor, root, corpus));
        }
      } finally {
        if (scenario === "hook-warm")
          spawnSync(process.execPath, [cli, "server", "stop"], { cwd: root, stdio: "ignore" });
      }
      entry[scenario] = summarize(samples);
      log(corpus.name, scenario, entry[scenario]);
    }
  }

  mkdirSync(resultsDir, { recursive: true });
  const file = join(resultsDir, `${label}.json`);
  writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
  console.log(`\nWrote ${relative(process.cwd(), file)}`);
}

function runScenario(scenario, cli, doctor, root, corpus) {
  if (scenario === "nocache") return runDoctor(cli, doctor, root, ["--no-cache"]);
  if (scenario === "cold" || scenario === "warm") return runDoctor(cli, doctor, root, []);
  if (scenario === "profile") return runDoctor(cli, doctor, root, ["--no-cache", "--profile"]);
  if (scenario === "changed") {
    const target = join(root, corpus.changeFile);
    const original = readFileSync(target, "utf8");
    try {
      appendFileSync(target, "\nexport const __perfLabEdit = 1\n");
      return runDoctor(cli, doctor, root, ["--changed"]);
    } finally {
      writeFileSync(target, original);
    }
  }
  if (scenario === "hook-cold") return runHook(cli, doctor, root, corpus, ["--no-server"]);
  if (scenario === "hook-warm") return runHook(cli, doctor, root, corpus, ["--server"]);
  throw new Error(`Unknown scenario ${scenario}`);
}

// Times one PostToolUse event for corpus.changeFile, as an agent host sends it after an edit.
function runHook(cli, doctor, root, corpus, args) {
  const target = join(root, corpus.changeFile);
  const original = readFileSync(target, "utf8");
  const event = {
    session_id: randomUUID(),
    cwd: root,
    hook_event_name: "PostToolUse",
    tool_name: "Edit",
    tool_input: { file_path: target },
  };
  const probeOut = join(labDir, `probe-${process.pid}.json`);
  mkdirSync(labDir, { recursive: true });
  rmSync(probeOut, { force: true });
  try {
    appendFileSync(target, "\nexport const __perfLabEdit = 1\n");
    const started = performance.now();
    const child = spawnSync(
      process.execPath,
      ["--import", pathToFileURL(probe).href, cli, "hook", "--timeout", "600", ...args],
      {
        cwd: root,
        input: JSON.stringify(event),
        encoding: "utf8",
        env: {
          ...process.env,
          NO_COLOR: "1",
          PERF_LAB_PROBE_OUT: probeOut,
          PERF_LAB_DOCTOR: doctor,
          PERF_LAB_DOCTOR_DIST: pathToFileURL(join(doctor, "dist")).href,
          PERF_LAB_CORPUS: root,
        },
      },
    );
    const wallMs = Math.round(performance.now() - started);
    if (child.status !== 0 || child.stderr.includes("continues without Doctor"))
      throw new Error(`The hook failed for ${root} (exit ${child.status}).\n${child.stderr}`);
    const usage = existsSync(probeOut) ? JSON.parse(readFileSync(probeOut, "utf8")) : {};
    return {
      wallMs,
      ...usage,
      exitCode: child.status,
      diagnostics: child.stdout.match(/^- /gm)?.length ?? 0,
      digest: createHash("sha256").update(child.stdout).digest("hex").slice(0, 16),
    };
  } finally {
    writeFileSync(target, original);
    rmSync(probeOut, { force: true });
  }
}

function runDoctor(cli, doctor, root, args, extraEnv = {}, timeout) {
  const probeOut = join(labDir, `probe-${process.pid}.json`);
  mkdirSync(labDir, { recursive: true });
  rmSync(probeOut, { force: true });
  const started = performance.now();
  const child = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(probe).href, cli, root, "--format", "json", ...args],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 1024 * 1024 * 512,
      timeout,
      env: {
        ...process.env,
        NO_COLOR: "1",
        PERF_LAB_PROBE_OUT: probeOut,
        PERF_LAB_DOCTOR: doctor,
        PERF_LAB_DOCTOR_DIST: pathToFileURL(join(doctor, "dist")).href,
        PERF_LAB_CORPUS: root,
        ...extraEnv,
      },
    },
  );
  const wallMs = Math.round(performance.now() - started);
  try {
    if (child.error?.code === "ETIMEDOUT")
      throw new Error(`Doctor timed out after ${timeout} ms for ${root}.`);
    if (child.error) throw child.error;
    if (child.signal) throw new Error(`Doctor was terminated by ${child.signal} for ${root}.`);

    let report;
    try {
      report = JSON.parse(child.stdout);
    } catch {
      throw new Error(
        `Doctor did not print a JSON report for ${root} (exit ${child.status}).\n${child.stderr.slice(0, 2000)}`,
      );
    }
    if (report?.status === "failed")
      throw new Error(report.error?.message || `Doctor failed for ${root} (exit ${child.status}).`);
    if (![0, 1, 3].includes(child.status) || !Array.isArray(report?.diagnostics))
      throw new Error(
        `Doctor did not produce a findings report for ${root} (exit ${child.status}).`,
      );

    const usage = existsSync(probeOut) ? JSON.parse(readFileSync(probeOut, "utf8")) : {};
    const diagnostics = normalizeDiagnostics(report, root);
    return {
      wallMs,
      ...usage,
      exitCode: child.status,
      files: report.scope?.files,
      diagnostics: diagnostics.length,
      digest: createHash("sha256").update(JSON.stringify(diagnostics)).digest("hex").slice(0, 16),
      normalized: diagnostics,
      timings: report.timings,
      phases: report.phases,
      ruleTimings: report.ruleTimings,
      report,
    };
  } finally {
    rmSync(probeOut, { force: true });
  }
}

function normalizeDiagnostics(report, root) {
  const rel = (file) => (typeof file === "string" ? relative(root, resolve(root, file)) : file);
  return [
    ...(report.diagnostics ?? []),
    ...(report.suppressedDiagnostics ?? []).map((d) => ({ ...d, suppressed: true })),
  ]
    .map((diagnostic) =>
      JSON.stringify([
        diagnostic.code,
        diagnostic.ruleId ?? diagnostic.rule,
        rel(diagnostic.file ?? diagnostic.location?.file),
        diagnostic.range ?? diagnostic.location,
        diagnostic.fingerprint,
        diagnostic.severity,
        Boolean(diagnostic.suppressed),
      ]),
    )
    .sort();
}

function summarize(samples) {
  const pick = (key) => samples.map((sample) => sample[key]).filter((value) => value !== undefined);
  const digests = new Set(pick("digest"));
  const last = samples.at(-1);
  return {
    runs: samples.length,
    wallMs: median(pick("wallMs")),
    wallMsAll: pick("wallMs"),
    userMs: median(pick("userMs")),
    maxRssMb: Math.max(...pick("maxRssMb")),
    exitCode: last.exitCode,
    files: last.files,
    diagnostics: last.diagnostics,
    digest: digests.size === 1 ? last.digest : `unstable:${[...digests].join(",")}`,
    normalized: last.normalized,
    timings: last.timings,
    phases: last.phases,
    ruleTimings: last.ruleTimings,
    parsers: last.parsers,
  };
}

function measureStartup(doctor, runs) {
  const time = (args) => {
    const samples = [];
    for (let index = 0; index < Math.max(runs, 5); index++) {
      const started = performance.now();
      const child = spawnSync(process.execPath, args, { encoding: "utf8" });
      if (child.status !== 0) throw new Error(child.stderr);
      samples.push(Math.round(performance.now() - started));
    }
    return median(samples);
  };
  const startup = {
    cliVersionMs: time([join(doctor, "dist/cli.mjs"), "--version"]),
    pluginImportMs: time([
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(pathToFileURL(join(doctor, "dist/plugin.mjs")).href)})`,
    ]),
    nodeBaselineMs: time(["-e", "0"]),
  };
  log("startup", "", startup);
  return startup;
}

function clearCache(root) {
  for (const dir of [".vite-doctor/cache", ".nuxt/doctor/cache"])
    rmSync(join(root, dir), { recursive: true, force: true });
}

async function trace() {
  const doctor = resolve(values.doctor);
  const cli = join(doctor, "dist/cli.mjs");
  for (const corpus of selectedCorpora()) {
    const root = corpusRoot(corpus);
    const sample = runDoctor(cli, doctor, root, ["--no-cache"], { PERF_LAB_TRACE_PARSERS: "1" });
    console.log(`\n## ${corpus.name} (${sample.files} files, ${sample.wallMs}ms traced)`);
    console.log("| Parser | Calls | ms | Max calls on one file |");
    console.log("|---|---:|---:|---|");
    for (const [parser, entry] of Object.entries(sample.parsers ?? {})) {
      const [worst, count] = Object.entries(entry.files).sort((a, b) => b[1] - a[1])[0] ?? [];
      console.log(
        `| ${parser} | ${entry.count} | ${Math.round(entry.ms)} | ${count ?? 0} ${worst ? relative(root, worst) : ""} |`,
      );
    }
  }
}

function report() {
  const result = loadResult(positionals[0]);
  for (const [name, entry] of Object.entries(result.corpora)) {
    const profile = entry.profile;
    console.log(`\n## ${name}`);
    for (const [scenario, value] of Object.entries(entry))
      console.log(
        `${scenario.padEnd(8)} ${value.wallMs}ms  ${value.maxRssMb}MB  ${value.diagnostics} diagnostics`,
      );
    if (!profile) continue;
    console.log("phases", JSON.stringify(profile.phases));
    const rules = profile.ruleTimings ?? [];
    const packs = {};
    for (const timing of rules) {
      const pack = timing.rule.split("/")[0];
      packs[pack] = (packs[pack] ?? 0) + timing.ms;
    }
    console.log(
      "rule packs",
      JSON.stringify(Object.fromEntries(Object.entries(packs).sort((a, b) => b[1] - a[1]))),
    );
    console.log("slowest rules:");
    for (const timing of rules.slice(0, 20))
      console.log(`  ${String(timing.ms).padStart(7)}ms  ${timing.rule}`);
  }
}

function compare() {
  const [baseName, headName] = positionals;
  const base = loadResult(baseName);
  const head = loadResult(headName);
  const rows = [];
  const mismatches = [];
  for (const [name, entry] of Object.entries(head.corpora)) {
    for (const [scenario, value] of Object.entries(entry)) {
      const before = base.corpora[name]?.[scenario];
      if (!before) continue;
      const same = before.digest === value.digest;
      if (!same) mismatches.push({ name, scenario, before, value });
      rows.push([
        name,
        scenario,
        `${before.wallMs} → ${value.wallMs}ms`,
        delta(before.wallMs, value.wallMs),
        `${before.maxRssMb} → ${value.maxRssMb}MB`,
        `${before.diagnostics} → ${value.diagnostics}`,
        same ? "identical" : "DIFFERENT",
      ]);
    }
  }
  if (base.startup && head.startup) {
    for (const key of ["cliVersionMs", "pluginImportMs"])
      rows.push([
        "startup",
        key,
        `${base.startup[key]} → ${head.startup[key]}ms`,
        delta(base.startup[key], head.startup[key]),
        "",
        "",
        "",
      ]);
  }
  console.log(
    `Base \`${base.label}\` (${base.commit.slice(0, 7)}) vs head \`${head.label}\` (${head.commit.slice(0, 7)}), Node ${head.node}\n`,
  );
  console.log("| Corpus | Scenario | Wall (median) | Δ | Peak RSS | Diagnostics | Output |");
  console.log("|---|---|---|---:|---|---|---|");
  for (const row of rows) console.log(`| ${row.join(" | ")} |`);
  for (const mismatch of mismatches) {
    const before = new Set(mismatch.before.normalized);
    const after = new Set(mismatch.value.normalized);
    console.log(`\n${mismatch.name}/${mismatch.scenario} diagnostics differ:`);
    for (const item of before) if (!after.has(item)) console.log(`  - ${item}`);
    for (const item of after) if (!before.has(item)) console.log(`  + ${item}`);
  }
  if (mismatches.length && !values["allow-diff"]) process.exitCode = 1;
}

function loadResult(name) {
  if (!name) throw new Error("Expected a result label or path");
  const file = existsSync(name) ? name : join(resultsDir, `${name}.json`);
  return JSON.parse(readFileSync(file, "utf8"));
}

function delta(before, after) {
  if (!before) return "";
  const percent = ((after - before) / before) * 100;
  return `${percent > 0 ? "+" : ""}${percent.toFixed(0)}%`;
}

function median(values) {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function log(name, scenario, value) {
  const {
    normalized: _normalized,
    ruleTimings: _rules,
    timings: _timings,
    phases,
    parsers: _parsers,
    ...rest
  } = value;
  console.log(
    `${name} ${scenario}`.trim(),
    JSON.stringify(rest),
    phases ? JSON.stringify(phases) : "",
  );
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}
