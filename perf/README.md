# Doctor Perf Lab

A repeatable place to measure Doctor Runs before and after a change, and to prove a change keeps
Diagnostics identical.

The lab runs a built `dist/cli.mjs` against pinned public corpora:

| Corpus     | Project                                                             | Why                                      |
| ---------- | ------------------------------------------------------------------- | ---------------------------------------- |
| `small`    | [vitesse-lite](https://github.com/antfu-collective/vitesse-lite)    | Vite + Vue starter                       |
| `tailwind` | [nuxt-ui-templates/saas](https://github.com/nuxt-ui-templates/saas) | Nuxt + Tailwind, design-system Rule Pack |
| `medium`   | [npmx.dev](https://github.com/npmx-dev/npmx.dev)                    | Real Nuxt app, ~800 source files         |
| `large`    | [vitehub](https://github.com/vite-hub/vitehub)                      | Monorepo, ~1,500 source files            |

Corpora are cloned without `node_modules`, so Runtime Evidence that depends on installed packages
reports as unknown. That keeps runs deterministic; use `--corpus-path` to measure an installed local
project. `pnpm perf install` prepares a separate copy for precision checks and leaves these alone.

## Usage

```sh
pnpm build
pnpm perf prepare                     # clone corpora into .perf-lab/corpora
pnpm perf run --label base            # measure this build
# ...change code, pnpm build...
pnpm perf run --label head
pnpm perf compare base head           # markdown table, exits 1 if Diagnostics differ
pnpm perf report head                 # phases, Rule Pack totals, slowest 20 Rules
pnpm perf trace --corpus medium       # parse count and time per parser
```

To measure another checkout without copying the lab, pass its package root:
`node perf/lab.mjs run --doctor ../other-worktree --label other`.

Options:

- `--corpus small,medium` limits corpora.
- `--corpus-path name=/abs/path[:path/to/changed-file.ts]` measures a local project; when used
  without `--corpus`, local projects are selected instead of the pinned corpora.
- `--runs 3` sets samples per scenario. Results report the median.
- `--scenarios nocache,cold,warm,changed,profile,startup,hook-cold,hook-warm` limits scenarios. `hook-cold` and `hook-warm` time one `vite-doctor hook` PostToolUse event for the corpus `changeFile`, without and with a running Doctor process.
- `PERF_LAB_DIR` moves corpora and results out of the repository, for sharing between worktrees.

## Precision gate

Every new Diagnostic Code passes `pnpm perf precision --code <CODE>` before it merges. The command
runs the built CLI on pinned corpora, checks the findings against labels you wrote, and exits 1 when
a labeled positive is missed or a labeled control is reported.

```sh
pnpm build
heavy pnpm perf precision --code VUE0036   # fetches the corpora on first use
```

The precision corpora are the entries marked `"precision": true` in `corpora.json`. Each is pinned
by SHA and shallow-fetched into `.perf-lab/corpora` (git-ignored). `precision` never installs
anything; [Prepare corpora](#prepare-corpora) does that on request:

| Corpus           | Project                                                                           | SHA        |
| ---------------- | --------------------------------------------------------------------------------- | ---------- |
| `vitehub-before` | [vite-hub/vitehub](https://github.com/vite-hub/vitehub)                           | `6c91e3d3` |
| `vitehub`        | [vite-hub/vitehub](https://github.com/vite-hub/vitehub)                           | `777e8d7e` |
| `doctor`         | [words-with-agents/vite-doctor](https://github.com/words-with-agents/vite-doctor) | `418a57d3` |
| `loadsheet`      | [words-with-agents/loadsheet](https://github.com/words-with-agents/loadsheet)     | `56346571` |
| `glosslint`      | [words-with-agents/glosslint](https://github.com/words-with-agents/glosslint)     | `177156bd` |
| `calories`       | [vite-hub/calories](https://github.com/vite-hub/calories)                         | `a7db4e47` |
| `vitest`         | [vitest-dev/vitest](https://github.com/vitest-dev/vitest)                         | `fa853023` |
| `strata`         | [vite-hub/strata](https://github.com/vite-hub/strata)                             | `ad980b1c` |

The campaign corpora below are public Vue, Nuxt, and Vite apps. They are included by default with
`precision --all` but opt-in with `precision --code`. Select them with `--corpus <name>`.

| Corpus              | Project                                                                       | SHA        |
| ------------------- | ----------------------------------------------------------------------------- | ---------- |
| `elk`               | [elk-zone/elk](https://github.com/elk-zone/elk)                               | `8b6ffc77` |
| `nuxt-com`          | [nuxt/nuxt.com](https://github.com/nuxt/nuxt.com)                             | `027dd2dc` |
| `nuxt-ui-dashboard` | [nuxt-ui-templates/dashboard](https://github.com/nuxt-ui-templates/dashboard) | `65379edf` |
| `nuxt-ui-landing`   | [nuxt-ui-templates/landing](https://github.com/nuxt-ui-templates/landing)     | `180cdd3f` |
| `nuxt-ui-docs`      | [nuxt-ui-templates/docs](https://github.com/nuxt-ui-templates/docs)           | `b71d1fcd` |
| `nuxt-ui-chat`      | [nuxt-ui-templates/chat](https://github.com/nuxt-ui-templates/chat)           | `b9404c01` |
| `nuxt-ui-portfolio` | [nuxt-ui-templates/portfolio](https://github.com/nuxt-ui-templates/portfolio) | `bf5b592e` |
| `vitesse`           | [antfu-collective/vitesse](https://github.com/antfu-collective/vitesse)       | `a8785264` |
| `slidev`            | [slidevjs/slidev](https://github.com/slidevjs/slidev)                         | `dd05e1d9` |
| `nuxt-devtools`     | [nuxt/devtools](https://github.com/nuxt/devtools)                             | `ee09f7dd` |
| `vue-vben-admin`    | [vbenjs/vue-vben-admin](https://github.com/vbenjs/vue-vben-admin)             | `1b46346f` |
| `soybean-admin`     | [soybeanjs/soybean-admin](https://github.com/soybeanjs/soybean-admin)         | `61f2e7ff` |
| `hoppscotch`        | [hoppscotch/hoppscotch](https://github.com/hoppscotch/hoppscotch)             | `f690151d` |
| `koel`              | [koel/koel](https://github.com/koel/koel)                                     | `b5a0069b` |
| `capgo`             | [Cap-go/capgo.app](https://github.com/Cap-go/capgo.app)                       | `a4a9685e` |
| `nuxt-movies`       | [nuxt/movies](https://github.com/nuxt/movies)                                 | `0922223b` |
| `atidone`           | [atinux/atidone](https://github.com/atinux/atidone)                           | `315fd7ab` |
| `sink`              | [miantiao-me/Sink](https://github.com/miantiao-me/Sink)                       | `ca157b2f` |
| `activist`          | [activist-org/activist](https://github.com/activist-org/activist)             | `83eeda1b` |
| `v3-admin-vite`     | [un-pany/v3-admin-vite](https://github.com/un-pany/v3-admin-vite)             | `9d781ad3` |
| `shadcn-vue-admin`  | [Whbbit1999/shadcn-vue-admin](https://github.com/Whbbit1999/shadcn-vue-admin) | `52942ca5` |
| `kun-galgame`       | [KunMoe/kun-galgame-forum](https://github.com/KunMoe/kun-galgame-forum)       | `27bb9dc8` |
| `vuesion`           | [vuesion/vuesion](https://github.com/vuesion/vuesion)                         | `db9789ac` |
| `artsite`           | [ArthurDanjou/artsite](https://github.com/ArthurDanjou/artsite)               | `bc2ea5fd` |
| `agency-os`         | [directus-labs/agency-os](https://github.com/directus-labs/agency-os)         | `9201dd07` |
| `fantastic-admin`   | [fantastic-admin/basic](https://github.com/fantastic-admin/basic)             | `d5632daf` |
| `vueuse`            | [vueuse/vueuse](https://github.com/vueuse/vueuse)                             | `6680e578` |

The default gate skips opt-in corpora. `strata` requires Git credentials with access to
`vite-hub/strata`; run `pnpm perf precision --code <CODE> --corpus strata` to check it separately.
Only labels for selected corpora are checked, so put the default gate's labels in default corpora.

The invocation per corpus is `node dist/cli.mjs <corpus> --format json --no-cache --config
.perf-lab/precision/<CODE>.config.json --rules <rule>`. The command writes that config: `extends:
"strict"` plus the labeled Rule set to `warn`, so an opt-in Rule runs and the corpus's own
`doctor.config.json` stays out. On a bare corpus, Runtime Evidence reports as unknown; label only
what the Rule can see without it, or prepare the corpus first.

It prints, per code:

- the observed finding count and coverage status for each corpus, with any reported evidence gaps;
- each labeled positive as `ok` or `MISSED`, and each labeled control as `ok` or `REPORTED`;
- every finding when there are fewer than 20, otherwise a seeded sample of 20 (`--seed` changes it,
  `--corpus a,b` limits the corpora).

`--code` fails when the code has no labeled positive or no labeled control in the selected corpora:
a gate over an empty set proves nothing, so the code is "unmeasured", not passing. `--all` lists such
a code as `unmeasured` in its table and still exits 0, so one code without labels doesn't block the
others. A Rule that stays silent until the project declares something (guards, chokepoints,
boundaries) takes `"declarations": { "<corpus>": { "guards": [...], "options": {...} } }` in a shape
file; the lab adds them to the config of that corpus only, since a corpus's own config stays out.
Shape files of one code join their guards and must agree on options. In a combined run, codes that declare options for the same Rule and corpus must agree on those
options; conflicting declarations fail with both code names.

Unknown or empty corpus selectors fail instead of silently narrowing the gate. If coverage is
incomplete, the label verdict only reflects the available evidence: a label pass still exits 0,
but zero observed findings do not establish that the corpus is clean.

### Check every label at once

`pnpm perf precision --all [--preset auto|strict] [--corpus a,b]` reads every code under `perf/labels`
and runs Doctor once per corpus with all labeled Rules, then checks every label against that run. It
defaults to the standard and public campaign precision corpora. The credential-only `strata` corpus
still requires explicit selection with `--corpus strata`. The gate prints one row per code and
lists each missed positive, reported control, and unchecked label. Labels from a failed Doctor Run
do not count toward the reported ratios. A code is `FAIL` if a checked label fails, `unchecked` if
any labels remain unchecked and none failed, or `ok` otherwise. The gate exits 1 on any missed
positive, reported control, or corpus where Doctor failed. `--code` and `--all` exclude each other;
`--code` without `--preset` behaves as described above.

Without `--preset`, the config is the one `--code` writes: `extends: "strict"` with every labeled
Rule set to `warn`, and `--rules` naming them. A control stays reported there even after its code
moves to `strict`. With `--preset auto`, the config is `extends: "auto"` and nothing else, with no
forced Rule and no `--rules`. A code whose Rule the preset leaves off, read from the Rule Packs the
Doctor build exports, is listed as skipped and not checked. This includes Rules in explicit-only
packs, which neither global preset activates. A code that moves to `strict` drops out of the `auto`
gate instead of failing it with `MISSED` positives. A label that names an
`analysis` adds it to the config either way, because workspace analyses are opt-in, and is always
checked. `--preset` also works with `--code`; a skipped code prints `SKIP` and exits 0.

### Validate without corpora

`pnpm perf validate` reads every shape file under `perf/labels` and every verdict line under
`perf/verdicts` with the validators `precision` and `audit` use, and exits 1 on the first malformed
file, a label that names an unknown corpus, or a verdict in the wrong file. It needs no corpus,
inventory or build. The `perf` job in `.github/workflows/ci.yml` runs it on pull requests that change
`perf/`, `tests/perf/`, `src/rule-packs/` or `.github/workflows/ci.yml`, followed by
`precision --all --preset auto` on `calories`, `glosslint` and `loadsheet`, the small precision
corpora, so a rule change that contradicts a label there fails the pull request.

The same job runs `audit --inventory perf/inventory/r17-0de9348.json.gz` and copies the table to the
job summary. That file is the round 17 inventory (main `0de9348`, 28 corpora, preset auto), gzipped;
`--inventory` unzips a `.gz` file itself. The step fails the job on an unread finding, a code over
2 % false or a corpus that failed in the inventory. CI audits this committed snapshot; it does not
rerun the rules, so a rule change can pass CI against an inventory it no longer produces. After a
rule change, run `pnpm build` and then `perf inventory` (it scans with `dist/`, whatever commit built
it), read the new findings, prune stale verdicts, `gzip -9n` the inventory and replace the committed
file, so the audit reads the findings of the current build.

### Verdicts

A verdict records one read of one finding. Verdicts live in `perf/verdicts/<corpus>/<CODE>.jsonl`, one
JSON object per line:

```json
{
  "corpus": "elk",
  "code": "VUE0036",
  "file": "app/components/A.vue",
  "line": 12,
  "column": 7,
  "message": "`size` is destructured from defineProps with a default ...",
  "evidence": "9f56ebc4a6833cf1bc6e84ef10e6aef70e61e652c30c3d6c77846d2109d6c84c",
  "verdict": "debatable",
  "cluster": "props destructured with a default",
  "reason": "true, but the project documents this pattern",
  "reader": "r11-elk",
  "doctor": "349f58c"
}
```

- `corpus`, `code`, `file`, `line`, `column` and `message` are the finding's key, copied from the
  inventory: its primary position and what it says. Corpora are pinned, so the key only changes
  when Doctor changes where a finding points or what it says, and a verdict judges what it says, so
  a reworded finding needs a new read. The message also tells apart design-system findings that
  share one class attribute's position. The fingerprint stays out of the key, so a fingerprint
  scheme change doesn't discard reads.
- A finding is a diagnostic, not a site: a grouped diagnostic (DS0002 groups sites per file and kind)
  gets one verdict on its primary position, judged across its sites.
- `evidence` is the hash from `todo` of the corpus pin, Rule, severity, confidence and grouped sites.
  Neither reordering sites nor changing the Doctor commit invalidates a read on its own. Migrated
  historical reads without recorded evidence are preserved but do not count toward the audit.
- `verdict` is `correct` (true, and a maintainer would change the code), `debatable` (true, but a
  project convention makes the change unwanted) or `false` (a stated fact, the severity or the
  confidence is wrong, or the project documents the value).
- `cluster` names the shape the finding shares with others, `reason` says why in one sentence,
  `reader` names who read it, and `doctor` is the Doctor commit of the inventory the finding came from.

`pnpm perf verdicts todo --inventory <file> [--corpus a,b] [--code X,Y]` prints every finding of the
inventory without a matching verdict as JSONL: the inventory fields, `evidence`, `doctor`, the source line with one line
around it (`source`), and each grouped site's line. It reads tracked source at the inventory's
commit, not from the current working tree. Pass the same `PERF_LAB_DIR`; if the saved commit is
unavailable, restore that corpus pin or run a new inventory. Generated files absent from that
commit have no snippets. Read each finding in its corpus, then add `verdict`,
`cluster`, `reason` and `reader` to its line and record the lines:

```sh
pnpm perf verdicts todo --inventory .perf-lab/inventory/auto-abc1234.json --corpus elk > todo.jsonl
# read, then write read.jsonl: each todo line plus verdict, cluster, reason and reader
pnpm perf verdicts add read.jsonl        # or pipe the lines on stdin
```

`add` validates every line before writing any, keeps only the verdict fields, replaces an earlier
verdict for the same finding, and keeps each file sorted by position. Never write a verdict from the
message alone, and never give a finding the verdict of a cluster you sampled: a finding nobody read
stays unread.

`pnpm perf verdicts prune --inventory <file>` deletes stale verdicts only from corpora with complete
coverage and removes any verdict file it empties. Verdicts from corpora that failed, were not run,
or lack complete coverage stay. Run `audit --inventory <file> --stale` first to see what prune would
remove and what it would keep.

### Audit a code's false rate

`pnpm perf audit --inventory .perf-lab/inventory/<label>.json [--max-false <pct>] [--allow-unread]
[--stale]` joins the verdicts with an inventory and prints one row per code the inventory reports:
findings, read, unread, correct, debatable, false, and `false %`, which is false over read findings.
Every count comes from the join; nothing is typed by hand.

- A finding without a verdict matching its key and evidence is unread. The command exits 1 when any code has unread findings,
  unless `--allow-unread`.
- It exits 1 when a code is over `--max-false` percent false (default 2), compared unrounded. Every
  code the inventory reports ran under the inventory's preset, so every code is gated.
- It exits 1 when a corpus failed in the inventory; that corpus's findings and verdicts are left
  out.
- Incomplete corpora and their evidence gaps are listed, even when they produced no findings. A pass
  in this case applies only to the observed findings.
- A verdict without a matching finding and evidence is stale and counts for nothing. The command
  prints how many; `--stale` lists them separately by whether prune would remove or keep them.

### Inventory

`pnpm perf inventory [--corpus a,b] [--preset auto|strict] [--label name]` lists every finding of every
code, for reading. It defaults to the campaign corpora and the `auto` preset (what a user gets with
no config), and runs `node dist/cli.mjs <corpus> --format json --no-cache --config
.perf-lab/inventory/<label>.config.json`, so a corpus's own config stays out. It reads the prepared
copy when there is one, else the bare clone. A corpus whose setup or scan fails (including a
mismatched prepared checkout or a 15-minute timeout) is recorded with its error and no coverage.
The run continues with the remaining corpora, then exits 1.

It writes `.perf-lab/inventory/<label>.json` (default label `<preset>-<short sha>`) with the Doctor
commit, per corpus pin, files, coverage, gaps and error, and every finding with its corpus, code,
rule, severity, confidence, file, line, column, and message. A finding is one diagnostic: a grouped
diagnostic keeps its primary location and lists its other sites in `sites`. It prints a table of code, rule, findings, and
corpora with hits, then the corpus table.

### Corpus root

A corpus entry may set `root`, a folder relative to the clone, when the app sits in a subfolder
(`activist` uses `frontend`, `agency-os` uses `nuxt`). `inventory`, `precision` and `install` run
Doctor, the install and `nuxt prepare` there, and `install` reads the lockfile and finds Nuxt apps
inside it. Labels name files relative to that root, as Doctor reports them. Without `root`, the
clone is the project.

### Prepare corpora

A bare corpus has no `node_modules` and no `.nuxt/doctor.manifest.json`, so auto-import edges, the
export usage index and cross-file caller sets stay open and a zero-hit count proves little.
`install` closes those gaps:

```sh
pnpm build
HEAVY_MAX=3600 heavy pnpm perf install                      # the default precision corpora
HEAVY_MAX=3600 heavy pnpm perf install --corpus loadsheet,medium --timeout 10
```

Per corpus, in a copy under `.perf-lab/prepared/<name>` (the bare clone and `run` stay untouched):

1. Installs with the package manager its lockfile names, frozen and with scripts off (`pnpm install
   --frozen-lockfile --ignore-scripts`, `npm ci --ignore-scripts`, and the Yarn and Bun
   equivalents). A corpus without a lockfile is skipped. An exact pnpm or Yarn version in
   `packageManager` or `devEngines.packageManager` runs through `corepack <pm>@<version>`. If
   Corepack isn't on `PATH`, the lab fetches it with `npm exec` using a separate npm prefix so npm
   doesn't validate the corpus's `devEngines`. The pinned install still runs from the corpus root.
   Bun runs through `pnpm dlx bun@<version>` when the local binary is missing or doesn't match the
   pin. A pnpm corpus without its own `pnpm-workspace.yaml` installs with `--ignore-workspace`, so
   pnpm doesn't adopt Doctor's workspace above the lab. A corpus entry's `prepareCommands` (argv arrays, run in order from the
   corpus root) follow the install, for apps that load a sibling package's `dist` or sit in a
   project with its own lockfile (`nuxt-devtools` stubs its packages and installs
   `playgrounds-ecosystem/modules`; `vueuse` builds `@vueuse/nuxt`).
2. Runs `nuxt prepare` in every Nuxt app, meaning a `nuxt.config.*` beside a `package.json` outside
   `test`, `tests` and `fixtures` folders. An app whose config already registers `vite-doctor` uses
   its own registration; every other app gets the local `dist/nuxt.mjs` through its own layer
   (`nuxt prepare --extends .perf-lab/doctor-layer/<corpus>--<app hash>`; a Nuxt CLI without
   `--extends` runs the same steps through the app's `nuxt/kit`). The hash includes the
   corpus name and relative app directory. The manifest records the layer config's mtime, so one
   layer shared by every app would mark each manifest stale as soon as the next app is prepared.
   The lab registration tags the manifest with a per-invocation marker so the lab can verify
   which build wrote it.
3. Writes `.perf-lab/prepared/<name>.json`: package manager, seconds, for each step `ok` or
   `failed` with the reason, and the corpus `status`, `ok` or `failed` with a `reason`. A step that
   fails or passes `--timeout` minutes (default: the entry's `installTimeout`, else 10) is recorded
   and skipped; nothing is retried. An unchanged manifest doesn't count as a successful prepare. An
   app whose Nuxt version the Doctor module doesn't support (it needs Nuxt 4.1) is `unsupported`,
   not failed: it has no manifest to wait for, and Doctor reports the gap. `--timeout` must be
   positive and convert to a whole number of milliseconds.

A corpus is prepared only when its status is `ok`: the install, its `prepareCommands` and every
`nuxt prepare` passed. `precision` and `inventory` read any other corpus bare, and say why. Rerun
`install` if the record predates the corpus `status` field. Each corpus takes its own lock, so one
install job per corpus runs in parallel; don't run `inventory` or `precision` on a corpus while it
installs.

Known limits: the install does not build workspace packages, so a Nuxt app that loads a sibling
package's `dist` fails `nuxt prepare` (vitehub's apps, glosslint's `examples/nuxt`), and a pin whose
dependency has vanished from the registry fails the install (npmx.dev: a `pkg.pr.new` tarball
returns 404). Both are recorded, not retried.

`precision` uses a prepared copy when its pin matches and its status is `ok`, and prints a
`Prepared` column. `inventory` records each corpus's `install` status and reason in its JSON and
prints it in the corpus table. Prepared Nuxt
manifests count as complete evidence only when the lab verified a fresh write by its Doctor
registration and the build and manifest still match. An unverified manifest (including one from a
corpus's own registration or a manifest without the marker) gives a labels-only verdict even if
the CLI reports complete coverage. Rerun `install` after rebuilding Doctor to refresh lab manifests.

**Trust boundary.** This runs third-party package managers and Nuxt config code from the pinned
corpora with your ordinary filesystem and network permissions. The prepared directory is not a
sandbox, and disabling install scripts does not restrict what Nuxt config code can do. `precision`,
`run` and CI never call it.

### Add labels for a new code

Labels live in `perf/labels/<CODE>/<shape>.json`, one file per shape, so a PR that fixes or labels a
new shape adds a file instead of editing a shared one. `precision` reads every file of the code.
Write the first one in the same PR as the Rule:

```json
{
  "rule": "vue/component/max-props",
  "positives": [
    {
      "corpus": "vitehub",
      "file": "packages/x/App.vue",
      "line": 12,
      "note": "why this is a real hit"
    }
  ],
  "controls": [
    { "corpus": "doctor", "file": "docs/app/components/Y.vue", "note": "why this is not a hit" }
  ]
}
```

- `rule` is the Rule id from the Rule Pack's `diagnostics.ts`; every shape file of a code names the
  same one. Name the file after the shape it covers, such as `gradient-stops.json`. Labels from
  before the split sit in `initial.json`.
- `analysis` is optional and must agree across a code's shape files. A code from a workspace analysis (`dead-code`, `graph`, `dupes`,
  `health`) names it here, and the lab runs only that analysis through the config's `analyses`.
- A positive needs `corpus`, `file` and `line`, where `line` is the line of the finding's range. The
  lab reports a positive as missed unless a finding of the code sits on that file and line. For
  project-level positives, use `file: ""` without `line`, and set `messagePrefix` to the opening
  text that identifies the expected declaration.
- A control needs `corpus` and `file`. Add `line` to guard one spot; leave it out to say the whole
  file must stay clean. A control is code that looks like the bug but is correct: the near misses
  you built the Rule's guards for.
- Find candidates by running the command with an empty label list: it prints every finding (or 20),
  and you read each one in its corpus at the pinned SHA. Label by reading the source, never by
  copying the output. A finding you cannot classify is a reason to tighten the Rule.
- Aim for at least two positives and three controls from different corpora. A code with no hit on
  any corpus has nothing to label; report the zero count in the PR instead.
- One reported control, or one finding you read and judge wrong, means fix the Rule or demote the
  code before merge. Paste the command's output in the PR body.

Labels and verdicts hold lines, so they only stay true because the corpora are pinned. Moving a pin
means relabeling and re-reading.

## Scenarios

- `nocache`: full Doctor Run with `--no-cache`.
- `cold`: cache cleared, then a cached run.
- `warm`: a second cached run after a priming run.
- `changed`: appends one line to the corpus `changeFile` and runs `--changed`.
- `profile`: `--profile`, recording phases and per-Rule time (`ruleTimings`).
- `startup`: `vite-doctor --version` and importing `vite-doctor/plugin`.

Each sample records wall time, CPU time, and peak RSS (via `probe.mjs`), plus a digest of the
normalized Diagnostics: code, Rule, file, range, fingerprint, severity, and suppression state.
`compare` treats a digest change as a failure and prints the added and removed Diagnostics.

Runs take a lock in the lab directory, so concurrent agents queue instead of skewing each other's
timings or editing the same corpus files.
