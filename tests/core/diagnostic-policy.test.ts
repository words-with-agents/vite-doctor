import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "pathe";
import { afterEach, expect, test } from "vite-plus/test";
import type { Diagnostic } from "../../src/core/primitives.ts";
import {
  applyDiagnosticPolicy,
  unusedConfigSuppressionEntries,
} from "../../src/core/internal/diagnostic-policy.ts";
import { normalizeDiagnosticFromRuleCode } from "../../src/core/internal/diagnostics.ts";

const roots: string[] = [];

function fixture(text?: string, filename = "app.ts") {
  const root = mkdtempSync(join(tmpdir(), "doctor-policy-"));
  roots.push(root);
  const file = join(root, filename);
  if (text !== undefined) writeFileSync(file, text);
  return { root, file };
}

function finding(file: string, line?: number) {
  let start = 0;
  if (line !== undefined) {
    try {
      start = readFileSync(file, "utf8")
        .split("\n")
        .slice(0, line - 1)
        .reduce((offset, text) => offset + text.length + 1, 0);
    } catch {}
  }
  return normalizeDiagnosticFromRuleCode({
    code: "DOC9999",
    ruleId: "test/example",
    severity: "warn",
    category: "correctness",
    why: "Fixture diagnostic.",
    suggestion: "Fix the fixture.",
    file,
    range: line === undefined ? undefined : { start, end: start + 1, line, column: 1 },
  });
}

function applyPolicy(root: string, ...diagnostics: Diagnostic[]) {
  return applyDiagnosticPolicy({ root, config: {}, options: {}, diagnostics });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test.each([1, 2, 4])("next-line suppression does not hide a diagnostic on line %i", (line) => {
  const { root, file } = fixture(
    [
      "const before = 1;",
      "// doctor-disable-next-line test/example -- intentional fixture",
      "const ignored = 2;",
      "const after = 3;",
    ].join("\n"),
  );
  const diagnostic = finding(file, line);
  const result = applyPolicy(root, diagnostic);
  expect(result.diagnostics).toEqual([diagnostic]);
  expect(result.suppressedDiagnostics).toEqual([]);
});

test.each(["\n", "\r\n"])("next-line suppression applies to its target line with %j", (newline) => {
  const { root, file } = fixture(
    ["// doctor-disable-next-line test/example -- intentional fixture", "const ignored = 2;"].join(
      newline,
    ),
  );
  const result = applyPolicy(root, finding(file, 2));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([
    { suppressionReason: "intentional fixture" },
  ]);
});

test("an unrelated directive does not mask the next-line suppression for this rule", () => {
  const { root, file } = fixture(
    [
      "// doctor-disable-next-line test/unrelated -- another diagnostic",
      "// doctor-disable-next-line test/example -- intentional fixture",
      "const ignored = 2;",
    ].join("\n"),
  );
  const result = applyPolicy(root, finding(file, 3));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([
    { suppressionReason: "intentional fixture" },
  ]);
});

test("next-line suppression does not hide a diagnostic without a source range", () => {
  const { root, file } = fixture(
    "// doctor-disable-next-line * -- intentional fixture\nconst ignored = 2;",
  );
  const diagnostic = finding(file);
  const result = applyPolicy(root, diagnostic);
  expect(result.diagnostics).toEqual([diagnostic]);
});

test("diagnostics for missing source files remain reportable", () => {
  const { root, file } = fixture();
  const diagnostic = finding(file);
  const result = applyPolicy(root, diagnostic);
  expect(result.diagnostics).toEqual([diagnostic]);
});

test("configured suppressions still apply to missing source files", () => {
  const { root, file } = fixture();
  const result = applyDiagnosticPolicy({
    root,
    config: { suppressions: [{ ruleId: "test/example", reason: "generated source" }] },
    options: {},
    diagnostics: [finding(file)],
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([{ suppressionReason: "generated source" }]);
});

function findingIn(root: string, ruleId: string, path: string, fingerprint?: string) {
  return { ...finding(join(root, path)), ruleId, fingerprint };
}

test("the first matching config suppression gives the reason", () => {
  const { root } = fixture();
  const diagnostic = findingIn(root, "test/example", "src/app.ts");
  const result = applyDiagnosticPolicy({
    root,
    config: {
      suppressions: [
        { ruleId: "test/other", reason: "wrong rule" },
        { ruleId: "test/example", file: "src/*", reason: "glob first" },
        { ruleId: "test/example", file: "src/app.ts", reason: "exact second" },
        { reason: "broad third" },
      ],
    },
    options: {},
    diagnostics: [diagnostic],
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([{ suppressionReason: "glob first" }]);
});

test("config suppression files match exactly or by glob against the root-relative path", () => {
  const { root } = fixture();
  const diagnostics = ["src/app.ts", "src/nested/app.ts", "lib/app.ts", "src/app.tsx"].map((path) =>
    findingIn(root, "test/example", path),
  );
  const reasons = (file: string) =>
    applyDiagnosticPolicy({
      root,
      config: { suppressions: [{ file, reason: file }] },
      options: {},
      diagnostics,
    }).suppressedDiagnostics.map(({ file: path }) => path.slice(root.length + 1));
  expect(reasons("src/app.ts")).toEqual(["src/app.ts"]);
  expect(reasons("src/*.ts")).toEqual(["src/app.ts", "src/nested/app.ts"]);
  expect(reasons("src/a.p.ts")).toEqual([]);
  expect(reasons("*app.ts")).toEqual(["src/app.ts", "src/nested/app.ts", "lib/app.ts"]);
});

test("a broad config suppression leaves doctor/config and doctor/inline diagnostics alone", () => {
  const { root } = fixture();
  const diagnostics = [
    findingIn(root, "test/example", "app.ts"),
    findingIn(root, "doctor/config/unused-suppression", "app.ts"),
    findingIn(root, "doctor/inline/stale", "app.ts"),
  ];
  const result = applyDiagnosticPolicy({
    root,
    config: { suppressions: [{ reason: "everything" }] },
    options: {},
    diagnostics,
  });
  expect(result.suppressedDiagnostics.map(({ ruleId }) => ruleId)).toEqual(["test/example"]);
});

test("config suppressions match a fingerprint together with the other fields", () => {
  const { root } = fixture();
  const diagnostics = [
    findingIn(root, "test/example", "a.ts", "one"),
    findingIn(root, "test/example", "b.ts", "one"),
    findingIn(root, "test/example", "a.ts", "two"),
  ];
  const result = applyDiagnosticPolicy({
    root,
    config: {
      suppressions: [{ ruleId: "test/example", file: "a.ts", fingerprint: "one", reason: "r" }],
    },
    options: {},
    diagnostics,
  });
  expect(result.diagnostics).toEqual([diagnostics[1], diagnostics[2]]);
});

test("unused config suppressions are the entries no diagnostic matches", () => {
  const { root } = fixture();
  const diagnostics = [
    findingIn(root, "test/example", "src/app.ts"),
    findingIn(root, "test/other", "lib/app.ts"),
  ];
  const suppressions = [
    { ruleId: "test/example", file: "src/*", reason: "used glob" },
    { ruleId: "test/example", file: "src/app.ts", reason: "also matches, still used" },
    { ruleId: "test/example", file: "lib/*", reason: "wrong file" },
    { ruleId: "test/missing", reason: "no such rule" },
    { file: "lib/app.ts", reason: "used broad" },
    { file: "docs/*", reason: "unused broad" },
  ];
  expect(
    unusedConfigSuppressionEntries(root, { suppressions }, diagnostics).map(({ index }) => index),
  ).toEqual([2, 3, 5]);
});

test("exact, glob and broad config suppressions keep their order and usage", () => {
  const { root } = fixture();
  const files = [undefined, "", "a.ts", "./a.ts", "src/a.ts", "src/*", "*", "src/[a].ts"];
  const suppressions = files
    .flatMap((file) =>
      [undefined, "", "test/one", "test/two"].flatMap((ruleId) =>
        [undefined, "", "1"].map((fingerprint) => ({ file, ruleId, fingerprint })),
      ),
    )
    .map((entry, index) => ({ ...entry, reason: `entry ${index}` }));
  const diagnostics = ["", "a.ts", "src/a.ts", "src/../a.ts", "src/[a].ts", "../a.ts"].flatMap(
    (path) =>
      ["test/one", "test/two", "doctor/inline/stale", "doctor/config/unused-suppression"].flatMap(
        (ruleId) =>
          ["1", undefined].map((fingerprint) => ({
            ...findingIn(root, ruleId, path, fingerprint),
            file: `${root}/${path}`,
          })),
      ),
  );
  const matches = (entry: (typeof suppressions)[number], diagnostic: Diagnostic) => {
    const path = relative(root, diagnostic.file);
    return (
      (entry.ruleId
        ? entry.ruleId === diagnostic.ruleId
        : !diagnostic.ruleId.startsWith("doctor/")) &&
      (!entry.fingerprint || entry.fingerprint === diagnostic.fingerprint) &&
      (!entry.file ||
        entry.file === path ||
        entry.file === "*" ||
        (entry.file === "src/*" && path.startsWith("src/")))
    );
  };
  // Each rotation puts another kind of entry first; the doubled list adds exact duplicates.
  for (let shift = 0; shift < suppressions.length; shift += 7) {
    const rotated = [...suppressions.slice(shift), ...suppressions.slice(0, shift)];
    for (const entries of [rotated, rotated.slice(0, 7), [...rotated, ...rotated]]) {
      const config = { suppressions: entries };
      const result = applyDiagnosticPolicy({ root, config, options: {}, diagnostics });
      expect(result.suppressedDiagnostics.map((item) => item.suppressionReason)).toEqual(
        diagnostics.flatMap((diagnostic) => {
          const entry = entries.find((candidate) => matches(candidate, diagnostic));
          return entry ? [entry.reason] : [];
        }),
      );
      expect(unusedConfigSuppressionEntries(root, config, diagnostics)).toEqual(
        entries
          .map((suppression, index) => ({ suppression, index }))
          .filter(({ suppression }) => !diagnostics.some((item) => matches(suppression, item))),
      );
    }
  }
});

test("plain inline suppressions still apply to nearby diagnostics", () => {
  const { root, file } = fixture(
    "const ignored = 2; // doctor-disable test/example -- intentional fixture",
  );
  const result = applyPolicy(root, finding(file, 1));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([
    { suppressionReason: "intentional fixture" },
  ]);
});

test("line comment suppressions may omit whitespace after the delimiter", () => {
  const { root, file } = fixture(
    "const ignored = 2; //doctor-disable test/example -- intentional fixture",
  );
  const result = applyPolicy(root, finding(file, 1));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([
    { suppressionReason: "intentional fixture" },
  ]);
});

test("suppression text inside string literals does not hide diagnostics", () => {
  const { root, file } = fixture(
    'const text = "doctor-disable test/example -- this is data";\nconst value = 1;',
  );
  const diagnostic = finding(file, 1);
  const result = applyPolicy(root, diagnostic);
  expect(result.diagnostics).toEqual([diagnostic]);
  expect(result.suppressedDiagnostics).toEqual([]);
});

test.each([
  "const text = `\n// doctor-disable test/example -- template data\n`;\nconst value = 1;",
  "const pattern = /\\/\\/ doctor-disable test\\/example -- regex/;\nconst value = 1;",
])("suppression text inside multiline literals does not hide diagnostics", (text) => {
  const { root, file } = fixture(text);
  const diagnostic = finding(file, 1);
  const result = applyPolicy(root, diagnostic);
  expect(result.diagnostics).toEqual([diagnostic]);
  expect(result.suppressedDiagnostics).toEqual([]);
});

test("multiline block comments map directives to their source line", () => {
  const { root, file } = fixture(
    "/*\n * doctor-disable test/example -- block reason\n */\nconst value = 1;",
  );
  const result = applyPolicy(root, finding(file, 4));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([{ suppressionReason: "block reason" }]);
});

test("one-line block comment suppressions exclude the closing delimiter", () => {
  const { root, file } = fixture(
    "const value = 1; /* doctor-disable test/example -- block reason */",
  );
  const result = applyPolicy(root, finding(file, 1));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([{ suppressionReason: "block reason" }]);
});

test("HTML comments in Vue SFCs support suppressions", () => {
  const { root, file } = fixture(
    [
      "<template>",
      "  <!-- doctor-disable test/example -- html reason -->",
      "  <div />",
      "</template>",
      '<script setup lang="ts">',
      "const value = 1;",
      "</script>",
    ].join("\n"),
    "app.vue",
  );
  const result = applyPolicy(root, finding(file, 3));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([{ suppressionReason: "html reason" }]);
});

test.each(["tsx", "jsx", "TSX", "JSX"])(
  "%s Vue SFCs preserve script and template suppressions",
  (lang) => {
    const { root, file } = fixture(
      [
        "<template>",
        "  <!-- doctor-disable test/example -- template reason -->",
        "  <div />",
        "</template>",
        `<script setup lang="${lang}">`,
        "// doctor-disable test/example -- script reason",
        "const component = () => <div />;",
        "</script>",
      ].join("\n"),
      "app.vue",
    );
    const result = applyPolicy(root, finding(file, 3), finding(file, 6));
    expect(result.diagnostics).toEqual([]);
    expect(result.suppressedDiagnostics).toMatchObject([
      { suppressionReason: "template reason" },
      { suppressionReason: "script reason" },
    ]);
  },
);

test("commented script tags do not change Vue script language", () => {
  const { root, file } = fixture(
    [
      '<!-- <script lang="tsx"> -->',
      '<script setup lang="ts">',
      "// doctor-disable-next-line test/example -- type assertion",
      "const value = <string>input;",
      "</script>",
    ].join("\n"),
    "app.vue",
  );
  const result = applyPolicy(root, finding(file, 4));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([{ suppressionReason: "type assertion" }]);
});

test("multiline Vue HTML next-line suppressions target the following source line", () => {
  const { root, file } = fixture(
    [
      "<template>",
      "  <!--",
      "    doctor-disable-next-line test/example -- html next line",
      "  --><div />",
      "</template>",
    ].join("\n"),
    "app.vue",
  );
  const result = applyPolicy(root, finding(file, 4));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([{ suppressionReason: "html next line" }]);
});

test("comment-like HTML text in a Vue script string does not suppress diagnostics", () => {
  const { root, file } = fixture(
    [
      '<script setup lang="ts">',
      'const text = "<!-- doctor-disable test/example -- data -->";',
      "const value = 1;",
      "</script>",
    ].join("\n"),
    "app.vue",
  );
  const diagnostic = finding(file, 3);
  const result = applyPolicy(root, diagnostic);
  expect(result.diagnostics).toEqual([diagnostic]);
  expect(result.suppressedDiagnostics).toEqual([]);
});

test("suppression text in a Vue template literal does not suppress diagnostics", () => {
  const { root, file } = fixture(
    [
      '<script setup lang="ts">',
      "const text = `",
      "// doctor-disable test/example -- template data",
      "`;",
      "const value = 1;",
      "</script>",
    ].join("\n"),
    "app.vue",
  );
  const diagnostic = finding(file, 5);
  const result = applyPolicy(root, diagnostic);
  expect(result.diagnostics).toEqual([diagnostic]);
  expect(result.suppressedDiagnostics).toEqual([]);
});

test("Vue script next-line suppression applies to the following source line", () => {
  const { root, file } = fixture(
    [
      '<script setup lang="ts">',
      "// doctor-disable-next-line test/example -- next line",
      "const value = 1;",
      "</script>",
    ].join("\n"),
    "app.vue",
  );
  const result = applyPolicy(root, finding(file, 3));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([{ suppressionReason: "next line" }]);
});

test("a suppression without a reason suppresses nothing", () => {
  const { root, file } = fixture("// doctor-disable-next-line test/example\nconst ignored = 2;");
  const result = applyPolicy(root, finding(file, 2));
  expect(result.suppressedDiagnostics).toEqual([]);
  expect(result.diagnostics).toHaveLength(1);
});

test("removing a suppression is reflected in the next Doctor policy pass", () => {
  const { root, file } = fixture(
    "// doctor-disable-next-line test/example -- intentional fixture\nconst ignored = 2;",
  );
  const diagnostic = finding(file, 2);
  const input = { root, config: {}, options: {}, diagnostics: [diagnostic] };
  expect(applyDiagnosticPolicy(input).suppressedDiagnostics).toHaveLength(1);
  writeFileSync(file, "// suppression removed\nconst ignored = 2;");
  expect(applyDiagnosticPolicy(input).diagnostics).toEqual([diagnostic]);
});

test.each([
  ["a line comment", ["// SAFETY: the adapter installs every member."]],
  ["a blank line", [""]],
  ["a multiline block comment", ["/*", " * SAFETY: the adapter installs every member.", " */"]],
  ["stacked comments", ["// SAFETY: first.", "", "/* second */ // third"]],
  ["comments after astral characters", ["// SAFETY: 🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒", "// 🔒🔒🔒🔒🔒🔒🔒🔒"]],
])("next-line suppression skips %s before its target line", (_, between) => {
  const { root, file } = fixture(
    [
      "// doctor-disable-next-line test/example -- intentional fixture",
      ...between,
      "const ignored = value as unknown as string;",
      "const after = 3;",
    ].join("\n"),
  );
  const target = between.length + 2;
  const result = applyPolicy(root, finding(file, target), finding(file, target + 1));
  expect(result.diagnostics).toMatchObject([{ range: { line: target + 1 } }]);
  expect(result.suppressedDiagnostics).toMatchObject([
    { range: { line: target }, suppressionReason: "intentional fixture" },
  ]);
});

test("next-line suppression does not hide a diagnostic on a skipped comment line", () => {
  const { root, file } = fixture(
    [
      "// doctor-disable-next-line test/example -- intentional fixture",
      "// SAFETY: the adapter installs every member.",
      "const ignored = 2;",
    ].join("\n"),
  );
  const diagnostic = finding(file, 2);
  const result = applyPolicy(root, diagnostic);
  expect(result.diagnostics).toEqual([diagnostic]);
});

test("next-line suppression skips Vue template comments before its target line", () => {
  const { root, file } = fixture(
    [
      "<template>",
      "  <!-- doctor-disable-next-line test/example -- html next line -->",
      "  <!-- explains the element -->",
      "  <div />",
      "</template>",
    ].join("\n"),
    "app.vue",
  );
  const result = applyPolicy(root, finding(file, 4));
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([{ suppressionReason: "html next line" }]);
});

test("next-line suppression skips stacked JSX comments before its target line", () => {
  const { root, file } = fixture(
    [
      "export const view = (",
      "  <section>",
      "    {/* doctor-disable-next-line test/example -- jsx next line */}",
      "    {/* explains the element */}",
      "    <div />",
      "    <span />",
      "  </section>",
      ");",
    ].join("\n"),
    "view.tsx",
  );
  const result = applyPolicy(root, finding(file, 5), finding(file, 6));
  expect(result.diagnostics).toMatchObject([{ range: { line: 6 } }]);
  expect(result.suppressedDiagnostics).toMatchObject([
    { range: { line: 5 }, suppressionReason: "jsx next line" },
  ]);
});

test("next-line suppression targets a line that holds only an empty object", () => {
  const { root, file } = fixture(
    [
      "configure(",
      "  // doctor-disable-next-line test/example -- intentional fixture",
      "  {}",
      ")",
    ].join("\n"),
  );
  const result = applyPolicy(root, finding(file, 3));
  expect(result.diagnostics).toEqual([]);
});

test("next-line suppression treats a block comment inside an ordinary block as code", () => {
  const { root, file } = fixture(
    [
      "// doctor-disable-next-line test/example -- intentional fixture",
      "{ /* ordinary block comment */ }",
      "const after = 3;",
    ].join("\n"),
  );
  const result = applyPolicy(root, finding(file, 2), finding(file, 3));
  expect(result.diagnostics).toMatchObject([{ range: { line: 3 } }]);
});

test("next-line suppression skips a JSX comment container that spans lines", () => {
  const { root, file } = fixture(
    [
      "export const view = (",
      "  <section>",
      "    {",
      "      /* doctor-disable-next-line test/example -- jsx next line */",
      "    }",
      "    <div />",
      "  </section>",
      ");",
    ].join("\n"),
    "view.tsx",
  );
  const result = applyPolicy(root, finding(file, 6));
  expect(result.diagnostics).toEqual([]);
});

test("next-line suppression skips JSX comments in a Vue TSX script", () => {
  const { root, file } = fixture(
    [
      '<script setup lang="tsx">',
      "const view = (",
      "  <section>",
      "    {/* doctor-disable-next-line test/example -- vue tsx */}",
      "    {/* explains the element */}",
      "    <div />",
      "  </section>",
      ");",
      "</script>",
    ].join("\n"),
    "app.vue",
  );
  const result = applyPolicy(root, finding(file, 6));
  expect(result.diagnostics).toEqual([]);
});

test("next-line suppression skips JSX comments in a Vue TSX script beside script setup", () => {
  const { root, file } = fixture(
    [
      '<script setup lang="ts">',
      "const count = 1;",
      "</script>",
      '<script lang="tsx">',
      "export const view = (",
      "  <section>",
      "    {/* doctor-disable-next-line test/example -- vue tsx */}",
      "    {/* explains the element */}",
      "    <div />",
      "  </section>",
      ");",
      "</script>",
    ].join("\n"),
    "app.vue",
  );
  const result = applyPolicy(root, finding(file, 9));
  expect(result.diagnostics).toEqual([]);
});
