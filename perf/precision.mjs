import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { findingKey } from "./verdicts.mjs";

export const sampleSize = 20;

/**
 * @typedef {{ corpus: string, code?: string, file: string, line?: number, column?: number, message?: string }} Finding
 * @typedef {{ corpus: string, file: string, line?: number, messagePrefix?: string, note?: string }} Label
 */

/**
 * A label matches a finding in the same corpus and file. A label without a line matches any line of
 * that file, which is how a control says "nothing in this file". A message prefix can distinguish
 * findings that share a location, including project diagnostics with no source location.
 * @param {Label} label
 * @param {Finding} finding
 */
function matches(label, finding) {
  return (
    label.corpus === finding.corpus &&
    label.file === finding.file &&
    (label.line === undefined || label.line === finding.line) &&
    (label.messagePrefix === undefined || finding.message?.startsWith(label.messagePrefix) === true)
  );
}

/**
 * @param {{ positives?: Label[], controls?: Label[] }} labels
 * @param {Finding[]} findings
 */
export function checkLabels(labels, findings) {
  const positives = (labels.positives ?? []).map((label) => ({
    label,
    reported: findings.some((finding) => matches(label, finding)),
  }));
  const controls = (labels.controls ?? []).map((label) => ({
    label,
    reported: findings.filter((finding) => matches(label, finding)),
  }));
  return {
    positives,
    controls,
    ok:
      positives.every((entry) => entry.reported) &&
      controls.every((entry) => !entry.reported.length),
  };
}

/**
 * Every finding below the limit; otherwise a sample that depends only on the seed and the findings,
 * so two runs of one build show the same 20.
 * @param {Finding[]} findings
 */
export function sampleFindings(findings, seed, limit = sampleSize) {
  const key = (finding) => `${finding.corpus}\0${finding.file}\0${finding.line ?? 0}`;
  // localeCompare ties canonically equivalent strings, so findings that share a line fall back to
  // code-unit order of their full key.
  const ordinal = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const byPosition = (a, b) =>
    key(a).localeCompare(key(b)) || ordinal(findingKey(a), findingKey(b));
  const ordered = [...findings].sort(byPosition);
  if (ordered.length < limit) return ordered;
  const rank = (value) => createHash("sha256").update(`${seed}\0${value}`).digest("hex");
  return ordered
    .map((finding) => ({ finding, rank: rank(key(finding)), tie: rank(findingKey(finding)) }))
    .sort((a, b) => ordinal(a.rank, b.rank) || ordinal(a.tie, b.tie))
    .slice(0, limit)
    .map((entry) => entry.finding)
    .sort(byPosition);
}

/**
 * One code's labels from its shape files (`perf/labels/<CODE>/<shape>.json`), so a change that
 * labels a new shape adds a file instead of editing a shared one. Every file names the same Rule
 * and analysis; declarations for one corpus join their guards and must agree on options.
 * @param {string} code
 * @param {{ shape: string, labels: any }[]} files
 */
export function mergeLabels(code, files) {
  if (!files.length) throw new Error(`${code} has no shape files.`);
  const fail = (shape, message) => {
    throw new Error(`perf/labels/${code}/${shape}.json: ${message}`);
  };
  const [first] = files;
  const merged = { code, rule: first.labels?.rule, positives: [], controls: [] };
  const declarations = new Map();
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  for (const { shape, labels } of files) {
    if (!isObject(labels)) fail(shape, "expected a label object");
    if (typeof labels.rule !== "string" || !labels.rule)
      fail(shape, "rule must be the Rule id that reports the code");
    if (Object.hasOwn(labels, "code") || Object.hasOwn(labels, "audit"))
      fail(shape, "the directory names the code, and verdicts live in perf/verdicts");
    if (labels.rule !== merged.rule)
      fail(shape, `rule ${labels.rule} differs from ${first.shape}.json's ${merged.rule}`);
    if (labels.analysis !== undefined && (typeof labels.analysis !== "string" || !labels.analysis))
      fail(shape, "analysis must be a non-empty string");
    if (labels.analysis !== first.labels.analysis)
      fail(shape, `analysis differs from ${first.shape}.json`);
    if (labels.analysis) merged.analysis = labels.analysis;
    for (const kind of ["positives", "controls"]) {
      const entries = labels[kind];
      if (entries === undefined) continue;
      if (!Array.isArray(entries)) fail(shape, `${kind} must be an array`);
      for (const [index, label] of entries.entries()) {
        const key = `${kind}[${index}]`;
        if (!isObject(label)) fail(shape, `${key} must be an object`);
        if (typeof label.corpus !== "string" || !label.corpus)
          fail(shape, `${key}.corpus must be a non-empty string`);
        if (typeof label.file !== "string") fail(shape, `${key}.file must be a string`);
        if (
          (label.line !== undefined || (kind === "positives" && label.file !== "")) &&
          (!Number.isInteger(label.line) || label.line < 1)
        )
          fail(shape, `${key}.line must be a positive integer`);
        for (const field of ["messagePrefix", "note"])
          if (label[field] !== undefined && typeof label[field] !== "string")
            fail(shape, `${key}.${field} must be a string`);
        merged[kind].push(label);
      }
    }
    if (labels.declarations !== undefined && !isObject(labels.declarations))
      fail(shape, "declarations must be an object");
    for (const [corpus, declaration] of Object.entries(labels.declarations ?? {})) {
      const key = `declarations.${corpus}`;
      if (!isObject(declaration)) fail(shape, `${key} must be an object`);
      if (declaration.guards !== undefined && !Array.isArray(declaration.guards))
        fail(shape, `${key}.guards must be an array`);
      const previous = declarations.get(corpus) ?? {};
      declarations.set(corpus, previous);
      if (declaration.guards) previous.guards = [...(previous.guards ?? []), ...declaration.guards];
      if (declaration.options === undefined) continue;
      if (
        previous.options !== undefined &&
        !isDeepStrictEqual(previous.options, declaration.options)
      )
        fail(shape, `declarations.${corpus}.options differ from another shape file`);
      previous.options = declaration.options;
    }
  }
  if (declarations.size) merged.declarations = Object.fromEntries(declarations);
  return merged;
}

/**
 * The config one Doctor run uses for these labels. Without a preset, every labeled Rule is forced to
 * `warn` on top of `strict`, so an opt-in Rule runs and a control stays reported after its code moves
 * to `strict`. With a preset, the config only extends it: a code the preset dropped stops firing.
 * A workspace analysis is opt-in whichever way, so a label naming one adds it.
 *
 * A Rule that stays silent until the project declares something (guards, chokepoints, boundaries)
 * has its declaration in the labels file under `declarations.<corpus>`, because the corpus's own
 * config stays out of the run. `guards` joins the config's `guards`; `options` become the Rule's
 * options. Pass the corpus to get its declarations.
 * @param {{ code: string, rule: string, analysis?: string, declarations?: Record<string, { guards?: unknown[], options?: unknown }> }[]} labelsList
 * @param {"auto" | "strict" | undefined} preset
 * @param {string} [corpus]
 */
export function precisionConfig(labelsList, preset, corpus) {
  const analyses = [...new Set(labelsList.flatMap((labels) => labels.analysis ?? []))].sort();
  const declared = labelsList.flatMap((labels) => {
    const declaration = corpus === undefined ? undefined : labels.declarations?.[corpus];
    return declaration ? [{ ...declaration, code: labels.code, rule: labels.rule }] : [];
  });
  const guards = declared.flatMap((declaration) => declaration.guards ?? []);
  const options = new Map();
  for (const declaration of declared) {
    if (declaration.options === undefined) continue;
    const previous = options.get(declaration.rule);
    if (previous && !isDeepStrictEqual(previous.options, declaration.options)) {
      throw new Error(
        `Conflicting declarations for ${corpus}, Rule ${declaration.rule}: ${previous.code} and ${declaration.code}.`,
      );
    }
    if (!previous) options.set(declaration.rule, declaration);
  }
  const rules = preset ? labelsList.filter((labels) => options.has(labels.rule)) : labelsList;
  return {
    extends: preset ?? "strict",
    ...(analyses.length && { analyses }),
    ...(guards.length && { guards }),
    ...(rules.length && {
      rules: Object.fromEntries(
        rules.map((labels) => [labels.rule, ruleSetting(options.get(labels.rule))]),
      ),
    }),
  };
}

/** @param {{ options?: unknown } | undefined} declaration */
function ruleSetting(declaration) {
  return declaration ? ["warn", declaration.options] : "warn";
}

/**
 * Why a code's labels measure nothing: no positives never shows the Rule can fire, and no controls
 * never shows it can stay silent, so a gate over them would pass on an empty set.
 * @param {{ positives: unknown[], controls: unknown[] }} counts labels in scope and not crashed
 */
export function unmeasuredReason({ positives, controls }) {
  const missing = [!positives.length && "positives", !controls.length && "controls"].filter(
    Boolean,
  );
  return missing.length ? `no ${missing.join(" or ")}` : undefined;
}

/**
 * The `--rules` selectors of that run: every labeled Rule, or none, so a preset run reports whatever
 * the preset enables.
 * @param {{ rule: string }[]} labelsList
 * @param {"auto" | "strict" | undefined} preset
 */
export function precisionRules(labelsList, preset) {
  return preset ? [] : [...new Set(labelsList.map((labels) => labels.rule))];
}

/**
 * One row per code: reported labels, unchecked labels, findings, and verdict.
 * @param {{ labels: { code: string, rule: string }, findings: unknown[], checked: ReturnType<typeof checkLabels>, unchecked: unknown[] }[]} results
 */
export function precisionTable(results) {
  return [
    "| Code | Rule | Positives reported | Controls reported | Unchecked labels | Findings | Result |",
    "|---|---|---:|---:|---:|---:|---|",
    ...results.map(({ labels, findings, checked, unchecked }) => {
      const hit = checked.positives.filter((entry) => entry.reported).length;
      const reported = checked.controls.filter((entry) => entry.reported.length).length;
      const verdict = !checked.ok
        ? "FAIL"
        : unchecked.length
          ? "unchecked"
          : unmeasuredReason(checked)
            ? "unmeasured"
            : "ok";
      return `| ${labels.code} | ${labels.rule} | ${hit}/${checked.positives.length} | ${reported}/${checked.controls.length} | ${unchecked.length} | ${findings.length} | ${verdict} |`;
    }),
  ].join("\n");
}

/**
 * Splits labels by whether a preset turns their Rule on, read from the Rule Packs a Doctor build
 * ships. Global presets cannot activate explicit-only packs, and `strict` falls back to a pack's
 * recommended list. A Rule no pack ships (a workspace analysis) runs whenever its analysis is named,
 * so precision includes its labels.
 * @template {{ rule: string }} L
 * @param {L[]} labelsList
 * @param {{ rules: { meta: { id: string } }[], presets: Record<string, string[] | undefined>, activation?: unknown }[]} packs
 * @param {"auto" | "strict"} preset
 */
export function labelsInPreset(labelsList, packs, preset) {
  const shipped = new Set(packs.flatMap((pack) => pack.rules.map((rule) => rule.meta.id)));
  const enabled = new Set(
    packs
      .filter((pack) => pack.activation !== false)
      .flatMap((pack) =>
        preset === "strict"
          ? (pack.presets.strict ?? pack.presets.recommended ?? [])
          : (pack.presets.recommended ?? []),
      ),
  );
  const checked = labelsList.filter(
    (labels) => enabled.has(labels.rule) || !shipped.has(labels.rule),
  );
  return { checked, skipped: labelsList.filter((labels) => !checked.includes(labels)) };
}
