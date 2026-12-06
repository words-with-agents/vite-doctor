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
 * One row per code with an audit: the clusters summed, and the false rate. Each read cluster
 * stands for all its findings, so a cluster's false share counts by its findings, not by how many
 * of them were read. Clusters with nothing read add no rate and are listed as unread. Codes without
 * an audit are left out.
 * @param {{ code: string, audit?: Audit }[]} labelsList
 */
export function auditRows(labelsList) {
  return labelsList
    .filter((labels) => labels.audit)
    .map(({ code, audit }) => {
      const row = { code, findings: 0, read: 0, correct: 0, debatable: 0, false: 0 };
      let readFindings = 0;
      let falseFindings = 0;
      for (const cluster of audit.clusters) {
        for (const key of counts) row[key] += cluster[key];
        if (!cluster.read) continue;
        readFindings += cluster.findings;
        falseFindings += (cluster.findings * cluster.false) / cluster.read;
      }
      return {
        ...row,
        falsePercent: readFindings
          ? Math.round((falseFindings / readFindings) * 1000) / 10
          : undefined,
        unread: audit.clusters.filter((cluster) => !cluster.read),
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));
}

/**
 * The rows whose false rate is over `maxFalse` percent.
 * @param {ReturnType<typeof auditRows>} rows
 * @param {number} maxFalse
 */
export function overMaxFalse(rows, maxFalse) {
  return rows.filter((row) => row.falsePercent !== undefined && row.falsePercent > maxFalse);
}

/** @param {ReturnType<typeof auditRows>} rows */
export function auditTable(rows) {
  const unread = rows.flatMap((row) =>
    row.unread.map(
      (cluster) => `- ${row.code} ${cluster.shape} (${cluster.corpus}): ${cluster.findings} unread`,
    ),
  );
  return [
    "| Code | Findings | Read | Correct | Debatable | False | False % |",
    "|---|---:|---:|---:|---:|---:|---:|",
    ...rows.map(
      (row) =>
        `| ${row.code} | ${row.findings} | ${row.read} | ${row.correct} | ${row.debatable} | ${row.false} | ${row.falsePercent === undefined ? "-" : `${row.falsePercent.toFixed(1)}%`} |`,
    ),
    ...(unread.length ? ["", "Unread clusters:", ...unread] : []),
  ].join("\n");
}
