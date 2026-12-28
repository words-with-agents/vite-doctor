import { createHash } from "node:crypto";

/**
 * @typedef {"correct" | "debatable" | "false"} Judgment
 * @typedef {{ corpus: string, code: string, file: string, line?: number, column?: number, message: string }} FindingKey
 * @typedef {FindingKey & { evidence?: string, verdict: Judgment, cluster: string, reason: string, reader: string, doctor: string }} Verdict
 * @typedef {Pick<FindingKey, "file" | "line" | "column" | "message">} Site
 * @typedef {FindingKey & { rule?: string, severity?: string, confidence?: string, sites?: Site[] }} Finding
 */

export const judgments = ["correct", "debatable", "false"];
const fields = [
  "corpus",
  "code",
  "file",
  "line",
  "column",
  "message",
  "evidence",
  "verdict",
  "cluster",
  "reason",
  "reader",
  "doctor",
];

/**
 * A finding is keyed by its corpus, code, primary position and message. The message separates
 * design-system findings that share one class attribute's position.
 * @param {FindingKey} finding
 */
export function findingKey({ corpus, code, file, line, column, message }) {
  return JSON.stringify([corpus, code, file, line ?? null, column ?? null, message]);
}

/**
 * Evidence a verdict judges beyond the finding key. Site order and Doctor commit are not evidence.
 * @param {Finding} finding
 * @param {string | undefined} sha
 */
export function findingEvidence({ rule, severity, confidence, sites = [] }, sha) {
  if (!sha) return undefined;
  const locations = sites
    .map(({ file, line, column, message }) => JSON.stringify([file, line, column, message]))
    .sort();
  return createHash("sha256")
    .update(JSON.stringify([sha, rule, severity, confidence, locations]))
    .digest("hex");
}

/**
 * The verdict fields of an entry, in file order. Extra fields such as source are dropped.
 * @param {any} entry
 * @param {string} where names the entry in the error
 * @returns {Verdict}
 */
export function parseVerdict(entry, where) {
  const fail = (message) => {
    throw new Error(`${where}: ${message}`);
  };
  const text = (key, what) => {
    if (typeof entry?.[key] !== "string" || !entry[key].trim()) fail(`${key} must be ${what}`);
  };
  text("corpus", "the corpus name");
  if (typeof entry.code !== "string" || !/^[A-Z][A-Z0-9]*\d{4}$/.test(entry.code))
    fail("code must be a Diagnostic Code");
  if (typeof entry.file !== "string") fail("file must be the finding's path");
  for (const key of ["line", "column"])
    if (entry[key] != null && (!Number.isInteger(entry[key]) || entry[key] < 0))
      fail(`${key} must be the finding's ${key} as Doctor reports it`);
  text("message", "the finding's message as the inventory reports it");
  if (
    entry.evidence !== undefined &&
    (typeof entry.evidence !== "string" || !/^[0-9a-f]{64}$/.test(entry.evidence))
  )
    fail("evidence must be the hash from the todo entry");
  if (!judgments.includes(entry.verdict)) fail(`verdict must be ${judgments.join(", ")}`);
  text("cluster", "the shape the finding shares with others");
  text("reason", "why the finding is judged so");
  text("reader", "who read the finding");
  if (typeof entry.doctor !== "string" || !/^[0-9a-f]{7,40}$/.test(entry.doctor))
    fail("doctor must be the Doctor commit SHA the finding was read on");
  const verdict = {};
  for (const key of fields) if (entry[key] != null) verdict[key] = entry[key];
  return verdict;
}

/**
 * The verdicts of one `perf/verdicts/<corpus>/<CODE>.jsonl` file. Every line must belong to that
 * corpus and code, and a finding has one verdict.
 * @param {string} text
 * @param {{ corpus: string, code: string, where: string }} file
 */
export function parseVerdictFile(text, { corpus, code, where }) {
  const seen = new Set();
  return text
    .split("\n")
    .map((line, index) => ({ line, at: `${where}:${index + 1}` }))
    .filter(({ line }) => line.trim())
    .map(({ line, at }) => {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        throw new Error(`${at}: not a JSON object`);
      }
      const verdict = parseVerdict(entry, at);
      if (verdict.corpus !== corpus || verdict.code !== code)
        throw new Error(
          `${at}: a ${verdict.corpus} ${verdict.code} verdict belongs in its own file`,
        );
      const key = findingKey(verdict);
      if (seen.has(key)) throw new Error(`${at}: a second verdict for the same finding`);
      seen.add(key);
      return verdict;
    });
}

/**
 * One file's verdicts with the new ones merged in: a new verdict replaces the one for the same
 * finding, and lines are sorted by position so two readers' additions diff cleanly.
 * @param {Verdict[]} existing
 * @param {Verdict[]} added
 */
export function mergeVerdicts(existing, added) {
  const byKey = new Map(existing.map((verdict) => [findingKey(verdict), verdict]));
  let replaced = 0;
  for (const verdict of added) {
    if (byKey.has(findingKey(verdict))) replaced++;
    byKey.set(findingKey(verdict), verdict);
  }
  const verdicts = [...byKey.values()].sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      (a.column ?? 0) - (b.column ?? 0),
  );
  return {
    replaced,
    text: verdicts.map((verdict) => `${JSON.stringify(verdict)}\n`).join(""),
  };
}

/**
 * Joins verdicts with an inventory. A finding without a matching verdict is unread; a verdict
 * without matching evidence is stale and counts for nothing. Verdicts for corpora the
 * inventory did not run, or ran with an error, are neither.
 * @param {{ corpora: { name: string, sha?: string, error?: string }[], findings: Finding[] }} inventory
 * @param {Verdict[]} verdicts
 */
export function joinVerdicts(inventory, verdicts) {
  const ran = new Map(
    inventory.corpora.filter((entry) => !entry.error).map(({ name, sha }) => [name, sha]),
  );
  const byKey = new Map(verdicts.map((verdict) => [findingKey(verdict), verdict]));
  const matched = new Set();
  const rows = new Map();
  const unread = [];
  for (const finding of inventory.findings) {
    if (!ran.has(finding.corpus)) continue;
    const row = rows.get(finding.code) ?? {
      code: finding.code,
      findings: 0,
      read: 0,
      correct: 0,
      debatable: 0,
      false: 0,
    };
    rows.set(finding.code, row);
    row.findings++;
    const key = findingKey(finding);
    const verdict = byKey.get(key);
    const evidence = findingEvidence(finding, ran.get(finding.corpus));
    if (!evidence || verdict?.evidence !== evidence) {
      unread.push(finding);
      continue;
    }
    matched.add(key);
    row.read++;
    row[verdict.verdict]++;
  }
  return {
    rows: [...rows.values()]
      .map((row) => ({
        ...row,
        unread: row.findings - row.read,
        falsePercent: row.read ? (row.false * 100) / row.read : undefined,
      }))
      .sort((a, b) => a.code.localeCompare(b.code)),
    unread,
    stale: verdicts.filter(
      (verdict) => ran.has(verdict.corpus) && !matched.has(findingKey(verdict)),
    ),
  };
}

/**
 * The rows whose false rate over read findings is above `maxFalse` percent.
 * @param {ReturnType<typeof joinVerdicts>["rows"]} rows
 * @param {number} maxFalse
 */
export function overMaxFalse(rows, maxFalse) {
  return rows.filter((row) => row.falsePercent !== undefined && row.falsePercent > maxFalse);
}

/** @param {ReturnType<typeof joinVerdicts>["rows"]} rows */
export function auditTable(rows) {
  return [
    "| Code | Findings | Read | Unread | Correct | Debatable | False | False % |",
    "|---|---:|---:|---:|---:|---:|---:|---:|",
    ...rows.map(
      (row) =>
        `| ${row.code} | ${row.findings} | ${row.read} | ${row.unread} | ${row.correct} | ${row.debatable} | ${row.false} | ${row.falsePercent === undefined ? "-" : `${row.falsePercent.toFixed(1)}%`} |`,
    ),
  ].join("\n");
}

/**
 * An unread finding as a reader needs it: the inventory fields, the Doctor commit it came from, and
 * the source line with one line around it. A grouped finding's sites carry their own line.
 * @param {Finding} finding
 * @param {string} doctor
 * @param {(file: string) => string | undefined} readSource
 * @param {string | undefined} sha
 */
export function todoEntry(finding, doctor, readSource, sha) {
  const lines = (file) => readSource(file)?.split("\n");
  const primary = finding.line ? lines(finding.file) : undefined;
  const source = primary
    ? [finding.line - 1, finding.line, finding.line + 1]
        .filter((line) => line >= 1 && line <= primary.length)
        .map((line) => ({ line, text: primary[line - 1] }))
    : undefined;
  return {
    ...finding,
    evidence: findingEvidence(finding, sha),
    ...(finding.sites && {
      sites: finding.sites.map((site) => ({
        ...site,
        ...(site.line && { text: lines(site.file)?.[site.line - 1] }),
      })),
    }),
    doctor,
    ...(source && { source }),
  };
}
