/**
 * @typedef {{ shape: string, corpus: string, findings: number, read: number, correct: number, debatable: number, false: number }} Cluster
 * @typedef {{ doctor: string, preset: "auto" | "strict", clusters: Cluster[] }} Audit
 */

const counts = ["findings", "read", "correct", "debatable", "false"];

/**
 * Throws when an audit block cannot be trusted: a cluster must say what it read and how every
 * finding read was judged.
 * @param {any} audit
 * @param {string} where names the block in the error
 * @param {(corpus: string) => boolean} knownCorpus
 */
export function validateAudit(audit, where, knownCorpus = () => true) {
  const fail = (message) => {
    throw new Error(`${where}: ${message}`);
  };
  if (typeof audit?.doctor !== "string" || !/^[0-9a-f]{7,40}$/.test(audit.doctor))
    fail("doctor must be the Doctor commit SHA the findings were read on");
  if (!["auto", "strict"].includes(audit.preset)) fail("preset must be auto or strict");
  if (!Array.isArray(audit.clusters) || !audit.clusters.length)
    fail("clusters must be a non-empty array");
  audit.clusters.forEach((cluster, index) => {
    const at = `clusters[${index}]`;
    if (typeof cluster?.shape !== "string" || !cluster.shape.trim())
      fail(`${at}.shape must say what the findings have in common`);
    if (typeof cluster.corpus !== "string" || !knownCorpus(cluster.corpus))
      fail(`${at}.corpus ${JSON.stringify(cluster.corpus)} is not a precision corpus`);
    for (const key of counts)
      if (!Number.isInteger(cluster[key]) || cluster[key] < 0)
        fail(`${at}.${key} must be a non-negative integer`);
    if (cluster.read > cluster.findings) fail(`${at} read ${cluster.read} of ${cluster.findings}`);
    if (cluster.correct + cluster.debatable + cluster.false !== cluster.read)
      fail(`${at} correct, debatable and false must add up to read`);
  });
}

/**
 * One row per code with an audit: the clusters summed, and the share of read findings that were
 * false. Codes without an audit are left out.
 * @param {{ code: string, audit?: Audit }[]} labelsList
 */
export function auditRows(labelsList) {
  return labelsList
    .filter((labels) => labels.audit)
    .map(({ code, audit }) => {
      const row = { code, findings: 0, read: 0, correct: 0, debatable: 0, false: 0 };
      for (const cluster of audit.clusters) for (const key of counts) row[key] += cluster[key];
      return {
        ...row,
        falsePercent: row.read ? Math.round((row.false / row.read) * 1000) / 10 : undefined,
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));
}

/** @param {ReturnType<typeof auditRows>} rows */
export function auditTable(rows) {
  return [
    "| Code | Findings | Read | Correct | Debatable | False | False % |",
    "|---|---:|---:|---:|---:|---:|---:|",
    ...rows.map(
      (row) =>
        `| ${row.code} | ${row.findings} | ${row.read} | ${row.correct} | ${row.debatable} | ${row.false} | ${row.falsePercent === undefined ? "-" : `${row.falsePercent.toFixed(1)}%`} |`,
    ),
  ].join("\n");
}
