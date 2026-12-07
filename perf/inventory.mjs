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
 * The fields of a report diagnostic that a labeler reads, one entry per site. A grouped finding
 * lists its other sites in `related`, and labels and audits count sites, so counts stay
 * comparable across runs that group differently.
 * @param {string} corpus
 * @param {any} diagnostic
 */
export function inventoryFindings(corpus, diagnostic) {
  const finding = {
    corpus,
    code: diagnostic.code,
    rule: diagnostic.rule,
    severity: diagnostic.severity,
    confidence: diagnostic.confidence,
  };
  return [
    {
      ...finding,
      file: diagnostic.location?.path,
      line: diagnostic.location?.line,
      message: diagnostic.message,
    },
    ...(diagnostic.related ?? [])
      .filter((site) => site.groupedSite === true)
      .map((site) => ({
        ...finding,
        file: site.path,
        line: site.range?.line,
        message: site.message,
      })),
  ];
}
