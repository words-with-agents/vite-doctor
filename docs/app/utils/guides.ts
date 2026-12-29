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

export const sidebarGroups = [
  {
    title: "Getting started",
    guides: [guide("core")],
    topics: [
      { path: "/cli/ci", label: "Run Doctor in CI" },
      { path: "/cli/inventory", label: "Inspect a file’s runtime" },
      { path: "/cli/hooks", label: "Connect your coding agent" },
      { path: "/cli/workspaces", label: "Workspaces" },
      { path: "/cli/cache", label: "Cache and workers" },
    ],
  },
  {
    title: "Frameworks",
    guides: [guide("vite"), guide("vue"), guide("nuxt"), guide("nitro"), guide("h3")],
    topics: [],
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
    topics: [],
  },
  {
    title: "Extensions",
    guides: [],
    topics: [
      { path: "/extending", label: "Write a Doctor Extension" },
      { path: "/extending/visitors", label: "Write a visitor" },
      { path: "/extending/testing", label: "Test a Rule" },
      { path: "/extending/shipping", label: "Ship Rules with a library" },
      { path: "/extending/rule-inputs", label: "Rule inputs" },
    ],
  },
  {
    title: "Reference",
    guides: [],
    topics: [
      { path: "/cli/commands", label: "Commands and exit codes" },
      { path: "/cli/reports", label: "Reports" },
      { path: "/cli/configuration", label: "Configuration" },
      { path: "/cli/baselines", label: "Baselines" },
      { path: "/design-system/classes", label: "Classes and styles" },
      { path: "/cli/api", label: "JavaScript API" },
    ],
  },
];
export const groups = sidebarGroups.filter((group) => group.guides.length > 0);
export const guides = groups.flatMap((group) => group.guides);
export const topicPaths = sidebarGroups.flatMap((group) => group.topics.map((topic) => topic.path));

export function guideForDirectory(path: string) {
  return guides.find((guide) => guide.directory === path.replace(/\/$/, ""));
}

export function guideForPath(path: string) {
  return guides.find(
    (g) => g.path === path || path.startsWith(g.path + "/") || path.startsWith(`/${g.pack}/`),
  );
}

export function matchDiagnostics(entries: DiagnosticSummary[], input: string, pack?: Pack) {
  const query = input.trim().toLowerCase();
  const link = query.match(
    /^(?:(?:https?:\/\/)?[^/\s]+)?\/diagnostics\/([a-z0-9]+)\/?(?:[?#].*)?$/,
  );
  if (link)
    return entries.filter(
      (entry) => (!pack || entry.pack === pack) && entry.code.toLowerCase() === link[1],
    );
  const words = query.split(/\s+/);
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
