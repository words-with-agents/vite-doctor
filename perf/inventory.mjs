/**
 * @typedef {{ corpus: string, code: string, rule: string }} Finding
 */

/**
 * One row per Diagnostic Code: how many findings and in how many corpora, most findings first.
 * @param {Finding[]} findings
 */
export function tallyCodes(findings) {
  const rows = new Map();
  for (const { code, rule, corpus } of findings) {
    const row = rows.get(code) ?? { code, rule, findings: 0, corpora: new Set() };
    row.findings++;
    row.corpora.add(corpus);
    rows.set(code, row);
  }
  return [...rows.values()]
    .map(({ corpora, ...row }) => ({ ...row, corpora: corpora.size }))
    .sort((a, b) => b.findings - a.findings || a.code.localeCompare(b.code));
}

/** @param {ReturnType<typeof tallyCodes>} rows */
export function codeTable(rows) {
  return [
    "| Code | Rule | Findings | Corpora with hits |",
    "|---|---|---:|---:|",
    ...rows.map((row) => `| ${row.code} | ${row.rule} | ${row.findings} | ${row.corpora} |`),
  ].join("\n");
}

/**
 * The fields of a report diagnostic that a reader judges. A finding is one diagnostic: a grouped
 * diagnostic keeps its primary location as the finding's and lists its other sites in `sites`.
 * @param {string} corpus
 * @param {any} diagnostic
 */
export function inventoryFinding(corpus, diagnostic) {
  const sites = (diagnostic.related ?? [])
    .filter((site) => site.groupedSite === true)
    .map((site) => ({
      file: site.path,
      line: site.range?.line,
      column: site.range?.column,
      message: site.message,
    }));
  return {
    corpus,
    code: diagnostic.code,
    rule: diagnostic.rule,
    severity: diagnostic.severity,
    confidence: diagnostic.confidence,
    file: diagnostic.location?.path,
    line: diagnostic.location?.line,
    column: diagnostic.location?.column,
    message: diagnostic.message,
    ...(sites.length && { sites }),
  };
}

/**
 * The finding and each of its grouped sites, for labels: a control on any site of a grouped
 * finding is still reported.
 * @param {ReturnType<typeof inventoryFinding>} finding
 */
export function findingSites({ sites = [], ...finding }) {
  return [finding, ...sites.map((site) => ({ ...finding, ...site }))];
}
