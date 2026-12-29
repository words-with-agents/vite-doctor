import { globSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { getDiagnosticDocuments } from "../../rules/source.js";
import { downloadHistory } from "../../shared/downloads.js";
import {
  diagnosticSummary,
  guides,
  guideForDirectory,
  guideForPath,
  matchDiagnostics,
  topicPaths,
} from "./guides.js";

const entries = getDiagnosticDocuments().map(diagnosticSummary);

test("the sidebar links to each page in the docs collection exactly once", () => {
  const files = globSync("**/*.md", {
    cwd: new URL("../../content/", import.meta.url),
    exclude: ["index.md", "landing/**"],
  });
  const paths = files.map((file) =>
    `/${file}`
      .replaceAll("\\", "/")
      .replaceAll(/\/\d+\./g, "/")
      .replace(/(?:\/index)?\.md$/, ""),
  );
  expect([...guides.map((guide) => guide.path), ...topicPaths].sort()).toEqual(paths.sort());
});

test("each published code belongs to one browsable directory and retains its guide", () => {
  const codes = guides.flatMap((guide) => {
    expect(guideForPath(guide.directory)).toBe(guide);
    expect(guideForPath(guide.path)).toBe(guide);
    const results = matchDiagnostics(entries, "", guide.pack);
    expect(results.length).toBeGreaterThan(0);
    return results.map((item) => item.code);
  });
  expect(codes.sort()).toEqual(entries.map((item) => item.code).sort());
  expect(guideForPath("/mcp/diagnostics")?.path).toBe("/model-context-protocol");
  expect(matchDiagnostics(entries, "", "core").every((item) => item.code.startsWith("DOC"))).toBe(
    true,
  );
});

test("code, rule and symptom search ranks title matches and respects pack boundaries", () => {
  const entry = entries.find((item) => item.code === "VUE0005")!;
  expect(matchDiagnostics(entries, " vue0005 ")[0]).toBe(entry);
  expect(matchDiagnostics(entries, entry.ruleId)).toContain(entry);
  expect(matchDiagnostics(entries, "vue0005", "vite")).toEqual([]);
  expect(
    matchDiagnostics(entries, "typeof window", "vue").some((item) =>
      item.title.includes("browser APIs"),
    ),
  ).toBe(true);
  const related = { ...entry, title: "Other", detail: "filter matches symptom" };
  const direct = { ...entry, title: "Filter matches symptom" };
  expect(matchDiagnostics([related, direct], "symptom FILTER")).toEqual([direct, related]);
});

test("pasted report links and landing page paths find the same diagnostic as its code", () => {
  const matches = matchDiagnostics(entries, "NUXT0026");
  expect(matches[0]?.code).toBe("NUXT0026");
  expect(matchDiagnostics(entries, "/diagnostics/NUXT0026")).toEqual(matches);
  expect(
    matchDiagnostics(
      entries,
      "https://vite-doctor.wordswithagents.com/diagnostics/NUXT0026#what-it-checks",
    ),
  ).toEqual(matches);
  expect(matchDiagnostics(entries, "vite-doctor.wordswithagents.com/diagnostics/NUXT0026")).toEqual(
    matches,
  );
  expect(matchDiagnostics(entries, "/diagnostics/NUXT0026", "vite")).toEqual([]);
});

test("diagnostic directory lookup accepts either trailing-slash form", () => {
  for (const guide of guides) {
    expect(guideForDirectory(guide.directory)).toBe(guide);
    expect(guideForDirectory(`${guide.directory}/`)).toBe(guide);
  }
  expect(guideForDirectory("/unknown/diagnostics/")).toBeUndefined();
});

test("weekly samples end at the last day and only include complete windows", () => {
  const days = Array.from({ length: 37 }, (_, i) => i + 1);
  expect(downloadHistory(days, 7)).toEqual([42, 91, 140, 189, 238]);
  expect(downloadHistory(days, 30)).toEqual([465, 675]);
});
