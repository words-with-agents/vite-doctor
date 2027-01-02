import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../src/doctor.js";
import { doctorDiagnosticEntries } from "../../src/core/diagnostic-registry.js";
import { explainRule } from "../../src/core/reports.js";
import {
  diagnosticsCollectionSource,
  getDiagnosticDocuments,
  getRuleDocuments,
  rulesCollectionSource,
} from "./source.js";

const repeated = Array.from({ length: 12 }, (_, index) => `console.log(${index});`).join("\n");

test("TS0017 verification explains how to enable the opt-in rule", async () => {
  const document = getDiagnosticDocuments().find(({ code }) => code === "TS0017");
  const markdown = await diagnosticsCollectionSource.getItem(document!.key);
  const verification = markdown!.split("## Verify the fix")[1];
  expect(verification).toContain('"rules": { "typescript/strict/no-comments": "warn" }');
  expect(verification).toContain("--rules typescript/strict/no-comments");
});

test.each([
  {
    code: "TS0023",
    ruleId: "typescript/strict/no-cloned-functions",
    setup: '"rules": { "typescript/strict/no-cloned-functions": "warn" }',
  },
  {
    code: "TS0024",
    ruleId: "typescript/strict/no-divergent-guards",
    setup: '"rules": { "typescript/strict/no-divergent-guards": "warn" }',
  },
  {
    code: "PKG0013",
    ruleId: "package/agent-areas",
    setup: '"rules": { "package/agent-areas": ["warn", { "areas":',
  },
])("documents $ruleId setup on both reference pages", async ({ code, ruleId, setup }) => {
  const diagnostic = getDiagnosticDocuments().find((document) => document.code === code);
  const rule = getRuleDocuments().find((document) => document.id === ruleId);
  const diagnosticMarkdown = await diagnosticsCollectionSource.getItem(diagnostic!.key);
  const ruleMarkdown = await rulesCollectionSource.getItem(rule!.key);

  expect(diagnosticMarkdown!.split("## Verify the fix")[1]).toContain(setup);
  expect(ruleMarkdown!.split("## Run this rule")[0]).toContain(setup);
});

const cases = [
  {
    code: "DOC0001",
    analysis: "graph",
    files: { "src/main.ts": 'import "./cycle.ts"', "src/cycle.ts": 'import "./main.ts"' },
  },
  {
    code: "DOC0002",
    analysis: "graph",
    files: { "src/one.ts": "export const value = 1", "src/two.ts": "export const value = 2" },
  },
  {
    code: "DOC0003",
    analysis: "dead-code",
    files: { "src/main.ts": 'import "missing-package"' },
  },
  {
    code: "DOC0004",
    analysis: "dead-code",
    files: { "src/main.ts": 'import "./missing.ts"' },
  },
  {
    code: "DOC0005",
    analysis: "dead-code",
    files: { "package.json": JSON.stringify({ dependencies: { "unused-package": "1.0.0" } }) },
  },
  {
    code: "DOC0006",
    analysis: "dead-code",
    files: { "src/orphan.ts": "export const unused = 1" },
  },
  {
    code: "DOC0007",
    analysis: "dead-code",
    files: { "src/orphan.ts": 'console.log("unreachable")' },
  },
  {
    code: "DOC0008",
    analysis: "dead-code",
    files: { "src/orphan.ts": "export type Unused = { id: string }" },
  },
  {
    code: "DOC0009",
    analysis: "dupes",
    files: { "src/one.ts": repeated, "src/two.ts": repeated },
  },
  {
    code: "DOC0010",
    analysis: "health",
    files: {
      "src/main.ts": `export function run() {\n${Array.from({ length: 14 }, (_, index) => `if (flag${index}) run();`).join("\n")}\n}`,
    },
  },
  {
    code: "DOC0011",
    analysis: "health",
    files: {
      "src/main.ts": Array.from({ length: 20 }, (_, index) => `import "package-${index}";`).join(
        "\n",
      ),
    },
  },
  {
    code: "DOC0043",
    analysis: "dead-code",
    files: {
      "package.json": JSON.stringify({ private: true }),
      "src/main.ts": "import { used } from './lib.ts'\nconsole.log(used)",
      "src/lib.ts": "export const used = 1\nexport const unused = 2",
    },
  },
  {
    code: "DOC0044",
    analysis: "dead-code",
    files: {
      "package.json": JSON.stringify({ devDependencies: { "unused-tool": "1.0.0" } }),
      "node_modules/unused-tool/package.json": JSON.stringify({ name: "unused-tool" }),
    },
  },
] satisfies { code: string; analysis: string; files: Record<string, string> }[];

test.each(cases)(
  "documents the emitted $code diagnostic and its analysis command",
  async (item) => {
    const root = await mkdtemp(join(tmpdir(), "doctor-workspace-docs-"));
    try {
      for (const [file, contents] of Object.entries({ "package.json": "{}", ...item.files })) {
        const target = join(root, file);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, contents!);
      }
      const result = await runViteDoctor({ root, analyses: item.analysis, cache: false });
      const emitted = result.diagnostics.find((diagnostic) => diagnostic.code === item.code);
      expect(emitted).toBeDefined();

      const document = getDiagnosticDocuments().find((diagnostic) => diagnostic.code === item.code);
      expect(document).toMatchObject({
        ruleId: emitted!.ruleId,
        severity: emitted!.severity,
        category: emitted!.category,
        pack: "vite-doctor/core",
        rulePath: "",
        path: `/diagnostics/${item.code}`,
      });
      expect(document!.framework).toBeUndefined();
      expect(emitted!.docs).toBe(`https://vite-doctor.wordswithagents.com${document!.path}`);
      expect(await diagnosticsCollectionSource.getKeys()).toContain(document!.key);

      const explanation = JSON.parse(explainRule([], item.code, "json"));
      expect(explanation).toMatchObject({
        id: emitted!.ruleId,
        severity: emitted!.severity,
        category: emitted!.category,
        analysis: item.analysis,
        diagnosticCodes: [item.code],
        diagnostics: [{ code: item.code, docs: emitted!.docs }],
      });
      expect(explanation.pack).toBeUndefined();
      const ruleExplanation = JSON.parse(explainRule([], emitted!.ruleId, "agent"));
      expect(ruleExplanation).toMatchObject({
        schema: "vite-doctor.explain/v1",
        status: "ready",
        id: emitted!.ruleId,
        diagnosticCodes: [item.code],
      });

      const markdown = await diagnosticsCollectionSource.getItem(document!.key);
      expect(markdown).toContain(`code: "${item.code}"`);
      expect(markdown).toContain("## Why it happens");
      expect(markdown).toContain("## Fix");
      expect(markdown).toContain("## Verify the fix");
      expect(markdown).toContain(`pnpm vite-doctor . --analyses ${item.analysis}`);
      expect(markdown).not.toContain("--rules workspace/");
      expect(markdown).not.toContain("framework:");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("explain answers for a thrown Doctor code without a reference page", () => {
  expect(JSON.parse(explainRule([], "DOC0012", "json"))).toMatchObject({
    id: "doctor/internal/duplicate-diagnostic-code",
    diagnostics: [{ code: "DOC0012" }],
  });
  expect(getDiagnosticDocuments().some((item) => item.code === "DOC0012")).toBe(false);
});

test("explain leaves the fix safety of DOC9999 to the external Rule", () => {
  const explanation = JSON.parse(explainRule([], "DOC9999", "agent"));
  expect(explanation.description).toContain("external Rule");
  expect(explanation).not.toHaveProperty("fixable");
  expect(explanation.diagnostics).toEqual([{ code: "DOC9999" }]);
  expect(explainRule([], explanation.id)).not.toContain("Docs:");
});

test("explain states the fix safety each Doctor reference page documents", () => {
  const documented = getDiagnosticDocuments().filter((item) =>
    doctorDiagnosticEntries.some((entry) => entry.code === item.code),
  );
  expect(documented.map((item) => item.code)).toEqual(
    expect.arrayContaining(["DOC0036", "DOC0037"]),
  );
  for (const document of documented) {
    const explanation = JSON.parse(explainRule([], document.code, "json"));
    expect(explanation.fixable, document.code).toBe(document.fixable);
  }
});

test("explain does not expose unknown codes", () => {
  expect(explainRule([], "DOES_NOT_EXIST", "agent")).toBe("");
  expect(explainRule([], "constructor", "json")).toBe("");
  expect(explainRule([], "__proto__", "agent")).toBe("");
});
