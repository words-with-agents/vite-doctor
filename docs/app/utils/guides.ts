import type { DiagnosticDocument } from "../../rules/source/types.js";
import {
  FRAMEWORK_META,
  frameworkGuidePath,
  type Framework,
  type Severity,
} from "./rule-metadata.js";

export type Pack = Framework | "core";
export type DiagnosticSummary = {
  code: string;
  title: string;
  ruleId: string;
  severity: Severity;
  pack: Pack;
  detail: string;
};

export function diagnosticSummary(diagnostic: DiagnosticDocument): DiagnosticSummary {
  return {
    code: diagnostic.code,
    ruleId: diagnostic.ruleId,
    pack: diagnostic.code.startsWith("DOC") ? "core" : diagnostic.framework!,
    title: diagnostic.title.replace(/^[A-Z]+\d+:\s*/, ""),
    severity: diagnostic.severity,
    // Nitro replaces expressions like "typeof window" even inside bundled strings.
    detail: [
      ...new Set((diagnostic.description + " " + diagnostic.fix).toLowerCase().split(/\s+/)),
    ].join("\n"),
  };
}

function guide(pack: Pack) {
  const cli = pack === "core";
  const { label, icon } = cli
    ? { label: "Quick start", icon: "i-lucide-terminal" }
    : FRAMEWORK_META[pack];
  return {
    pack,
    label,
    icon,
    name: cli ? "Workspace" : label,
    path: cli ? "/cli" : frameworkGuidePath(pack),
    directory: `/${cli ? "cli" : pack}/diagnostics`,
  };
}

export const groups = [
  { title: "Getting started", guides: [guide("core")] },
  {
    title: "Frameworks",
    guides: [guide("vite"), guide("vue"), guide("nuxt"), guide("nitro"), guide("h3")],
  },
  {
    title: "Rule Packs",
    guides: [
      guide("pinia"),
      guide("vitest"),
      guide("typescript"),
      guide("design-system"),
      guide("mcp"),
      guide("package"),
    ],
  },
];
export const guides = groups.flatMap((group) => group.guides);

export function guideForDirectory(path: string) {
  return guides.find((guide) => guide.directory === path.replace(/\/$/, ""));
}

export function guideForPath(path: string) {
  return guides.find(
    (g) => g.path === path || path.startsWith(g.path + "/") || path.startsWith(`/${g.pack}/`),
  );
}

export function matchDiagnostics(entries: DiagnosticSummary[], input: string, pack?: Pack) {
  const words = input.trim().toLowerCase().split(/\s+/);
  const direct: DiagnosticSummary[] = [];
  const related: DiagnosticSummary[] = [];
  for (const entry of entries) {
    if (pack && entry.pack !== pack) continue;
    const label = `${entry.code} ${entry.title} ${entry.ruleId} ${entry.pack}`.toLowerCase();
    if (words.every((word) => label.includes(word))) direct.push(entry);
    else if (words.every((word) => label.includes(word) || entry.detail.includes(word)))
      related.push(entry);
  }
  return direct.concat(related);
}
