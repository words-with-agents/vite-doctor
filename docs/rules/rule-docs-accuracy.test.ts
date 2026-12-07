import { expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../src/core/testkit.js";
import { viteDoctorRulePacks } from "../../src/doctor.js";
import { noHttpErrorMasking } from "../../src/rule-packs/h3/rules/no-http-error-masking.js";
import { vueuseRecommendedRuleIds } from "../../src/rule-packs/nuxt/rules/vueuse-presets.js";
import { requireDisposeForSideEffects } from "../../src/rule-packs/vite/rules/plugin-hmr.js";
import { definePropsWatchGetter } from "../../src/rule-packs/vue/rules/vue/define-props-watch-getter.js";
import { dataAllowMismatchSurgical } from "../../src/rule-packs/vue/rules/vue/data-allow-mismatch-surgical.js";
import { noSetupPropsDestructure } from "../../src/rule-packs/vue/rules/vue/no-setup-props-destructure.js";
import { preferComposableRefReturn } from "../../src/rule-packs/vue/rules/vue/prefer-composable-ref-return.js";
import { ruleDocumentationMetadata, type RuleDocumentationMetadata } from "./metadata.js";
import {
  diagnosticsCollectionSource,
  getDiagnosticDocuments,
  getRuleDocuments,
  rulesCollectionSource,
} from "./source.js";
import { escapeMarkdownText } from "./source/text.js";

test("docs/rules/metadata.ts has no dead fields shadowed by rule source meta", async () => {
  const packs = await viteDoctorRulePacks();
  const metadata: Partial<Record<string, RuleDocumentationMetadata>> = ruleDocumentationMetadata;
  const shadowed: string[] = [];

  for (const pack of packs) {
    for (const rule of pack.rules) {
      const entry = metadata[rule.meta.id];
      if (!entry) continue;
      for (const field of ["description", "why", "recommendedReplacement"] as const) {
        if (entry[field] && rule.meta[field]) shadowed.push(`${rule.meta.id}.${field}`);
      }
    }
  }

  expect(shadowed).toEqual([]);
});

test("the catalog retains distinct examples from both sources", () => {
  const rule = getRuleDocuments().find(
    (entry) => entry.id === "vue/ssr/data-allow-mismatch-surgical",
  );
  const catalogExamples =
    ruleDocumentationMetadata["vue/ssr/data-allow-mismatch-surgical"].examples;
  expect(rule?.examples.length).toBeGreaterThan(catalogExamples.length);
  expect(rule?.examples).toEqual(expect.arrayContaining(catalogExamples));
});

test("rendered rule and diagnostic pages contain no template filler or private references", async () => {
  const forbidden = [
    "before it leaks into runtime behavior",
    "or move it to the ",
    "should use the supported ",
    "with a clearer framework-supported pattern",
    "Quiver Portal",
  ];
  const matches: string[] = [];

  for (const rule of getRuleDocuments()) {
    const markdown = await rulesCollectionSource.getItem(rule.key);
    for (const phrase of forbidden) {
      if (markdown.includes(phrase)) matches.push(`${rule.id}: ${phrase}`);
    }
  }
  for (const diagnostic of getDiagnosticDocuments()) {
    const markdown = await diagnosticsCollectionSource.getItem(diagnostic.key);
    for (const phrase of forbidden) {
      if (markdown.includes(phrase)) matches.push(`${diagnostic.code}: ${phrase}`);
    }
  }

  expect(matches).toEqual([]);
});

test("multi-code rules render distinct diagnostic pages and omit suppressed codes", () => {
  const diagnostics = new Map(getDiagnosticDocuments().map((doc) => [doc.code, doc]));

  for (const [first, second] of [
    ["NITRO0019", "NITRO0020"],
    ["NUXT0079", "NUXT0080"],
    ["PKG0001", "PKG0002"],
    ["PKG0005", "PKG0006"],
  ] as const) {
    const a = diagnostics.get(first);
    const b = diagnostics.get(second);
    expect(a, first).toBeDefined();
    expect(b, second).toBeDefined();
    expect(a!.title).not.toBe(b!.title);
    expect(a!.description).not.toBe(b!.description);
    expect(a!.fix).not.toBe(b!.fix);
  }

  expect(diagnostics.has("NITRO0022")).toBe(false);
  const preferServerUtils = getRuleDocuments().find(
    (rule) => rule.id === "nitro/structure/prefer-server-utils",
  );
  expect(preferServerUtils?.diagnosticCodes).toEqual(["NITRO0021"]);
});

test("strict-only vueuse rules and max-lines opt-in rule render accurate run commands", async () => {
  const recommended = new Set<string>(vueuseRecommendedRuleIds);
  const vueuseRules = getRuleDocuments().filter((rule) => rule.id.startsWith("vueuse/"));
  expect(vueuseRules.length).toBeGreaterThan(recommended.size);

  for (const rule of vueuseRules) {
    expect(rule.pack, rule.id).toBe("vite-doctor/vueuse");
    const markdown = await rulesCollectionSource.getItem(rule.key);
    const command = markdown.split("## Run this rule")[1]!.split("```")[1]!;
    expect(command.includes("--extends auto,vueuse/strict"), rule.id).toBe(
      !recommended.has(rule.id),
    );
  }

  const maxLines = getRuleDocuments().find((rule) => rule.id === "typescript/strict/max-lines")!;
  const maxLinesPage = await rulesCollectionSource.getItem(maxLines.key);
  expect(maxLinesPage).toContain('"typescript/strict/max-lines": ["warn", { "maxLines": 1000 }]');
  expect(maxLinesPage).toContain("/typescript#cap-file-length");

  const ts0035 = getDiagnosticDocuments().find((doc) => doc.code === "TS0035")!;
  const ts0035Page = await diagnosticsCollectionSource.getItem(ts0035.key);
  expect(ts0035Page).toContain('"typescript/strict/max-lines": ["warn", { "maxLines": 1000 }]');
});

test("rule source URLs include line anchors", () => {
  for (const rule of getRuleDocuments()) {
    expect(rule.sourceUrl, rule.id).toMatch(/#L\d+$/);
  }
});

test("escapeMarkdownText preserves existing backticks, comparisons, and nested calls", () => {
  expect(escapeMarkdownText("Check `a < b` and `foo(bar())` without wrapping.")).toBe(
    "Check `a < b` and `foo(bar())` without wrapping.",
  );
  expect(escapeMarkdownText("When a < b and c > d, do nothing.")).toBe(
    "When a < b and c > d, do nothing.",
  );
  expect(escapeMarkdownText("Call `defineProps<{ id: string }>()` in <script setup>.")).toBe(
    "Call `defineProps<{ id: string }>()` in `<script setup>`.",
  );
  expect(escapeMarkdownText("Use import.meta.hot.dispose(() => clearInterval(t)) here.")).toBe(
    "Use `import.meta.hot.dispose(() => clearInterval(t))` here.",
  );
});

test.each([
  {
    rule: requireDisposeForSideEffects,
    framework: "vite" as const,
    file: "src/poll.ts",
  },
  {
    rule: noHttpErrorMasking,
    framework: "nitro" as const,
    file: "server/api/users.ts",
  },
  {
    rule: dataAllowMismatchSurgical,
    framework: "vue" as const,
    file: "src/Clock.vue",
  },
  {
    rule: noSetupPropsDestructure,
    framework: "vue" as const,
    file: "src/Counter.ts",
  },
  {
    rule: definePropsWatchGetter,
    framework: "vue" as const,
    file: "src/User.vue",
  },
  {
    rule: preferComposableRefReturn,
    framework: "vue" as const,
    file: "src/useCounter.ts",
  },
])(
  "documented Before fires and After is silent for $rule.meta.id",
  async ({ rule, framework, file: defaultFile }) => {
    const document = getRuleDocuments().find((entry) => entry.id === rule.meta.id)!;
    expect(document.examples.length).toBeGreaterThan(0);

    for (const example of document.examples) {
      const file = example.language === "vue" ? defaultFile.replace(/\.ts$/, ".vue") : defaultFile;
      const dependencies =
        rule.meta.id === "h3/errors/no-http-error-masking" && example.invalid.includes("HTTPError")
          ? { nitro: "3.0.0-beta.1", h3: "2.0.8" }
          : undefined;
      const before = await runProjectFixture({
        rules: [rule],
        framework,
        dependencies,
        files: { [file]: example.invalid },
      });
      const after = await runProjectFixture({
        rules: [rule],
        framework,
        dependencies,
        files: { [file]: example.valid },
      });
      expect(
        before.diagnostics.some((diagnostic) => diagnostic.ruleId === rule.meta.id),
        `${rule.meta.id} (${example.title}) Before should report`,
      ).toBe(true);
      expect(
        after.diagnostics.filter((diagnostic) => diagnostic.ruleId === rule.meta.id),
        `${rule.meta.id} (${example.title}) After should be silent`,
      ).toEqual([]);
    }
  },
);
