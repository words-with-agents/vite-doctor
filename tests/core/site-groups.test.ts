import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, expect, test } from "vite-plus/test";
import { allDiagnostics, runDoctor } from "../../src/core/index.ts";
import { createRule, defineDoctorExtension, defineRulePack } from "../../src/extension.ts";

const roots: string[] = [];
afterEach(() =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

/** Reports every `raw` word; `scope` picks whether sites group per file or across the project. */
function extension(scope: "file" | "project") {
  const rule = createRule({
    meta: {
      id: "fixture/raw",
      title: "Raw word",
      category: "correctness",
      severity: "warn",
      requires: { script: true },
    },
    create(ctx) {
      return {
        Program() {
          for (const match of ctx.file.text.matchAll(/(?<!\/)\braw(Fixed)?\b/g)) {
            const start = match.index;
            const end = start + match[0].length;
            ctx.report(
              allDiagnostics.DOC9999({ why: `"${match[0]}" is raw.`, fix: "Rename it." }),
              {
                ruleId: "fixture/raw",
                severity: "warn",
                category: "correctness",
                file: ctx.file.path,
                range: ctx.helpers.rangeFromOffsets(ctx.file.path, ctx.file.text, start, end),
                fix: match[1]
                  ? null
                  : { kind: "safe", edits: [{ range: { start, end }, text: "cooked" }] },
                siteGroup: {
                  key: scope === "file" ? ctx.file.path : "raw",
                  label: `"${match[0]}" is raw.`,
                },
              },
            );
          }
        },
      };
    },
  });
  return defineDoctorExtension({
    name: "fixture/raw",
    rulePacks: [
      defineRulePack({
        name: "fixture/raw",
        version: "0.0.0",
        rules: [rule],
        presets: { recommended: ["fixture/raw"] },
      }),
    ],
  });
}

async function run(files: Record<string, string>, scope: "file" | "project") {
  const root = await mkdtemp(join(tmpdir(), "vite-doctor-site-groups-"));
  roots.push(root);
  await writeFile(join(root, "package.json"), "{}");
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
  return runDoctor({ root, framework: "vite", cache: false, extensions: [extension(scope)] });
}

const sites = (result: Awaited<ReturnType<typeof run>>) =>
  result.diagnostics.map(({ file, range, related, fix }) => ({
    at: `${file.split("/").pop()}:${range?.line}`,
    related: related?.map((site) => `${site.file.split("/").pop()}:${site.range?.line}`),
    edits: fix?.edits.length ?? 0,
  }));

test("groups sites into one finding that keeps an edit plan only when every site has one", async () => {
  const result = await run(
    {
      "a.ts": "const raw = 1;\nconst b = raw;\n",
      "b.ts": "const raw = 1;\nconst rawFixed = raw;\n",
    },
    "file",
  );
  expect(sites(result)).toEqual([
    { at: "a.ts:1", related: ["a.ts:2"], edits: 2 },
    { at: "b.ts:1", related: ["b.ts:2", "b.ts:2"], edits: 0 },
  ]);
  expect(result.diagnostics[1].related?.map((site) => site.message)).toEqual([
    '"rawFixed" is raw.',
    '"raw" is raw.',
  ]);
  expect(result.summary.warn).toBe(2);
});

test("groups across files without an edit plan, after suppressions read each site", async () => {
  const result = await run(
    {
      "a.ts": "const raw = 1;\n",
      "b.ts":
        "// doctor-disable-next-line fixture/raw -- fixture\nconst raw = 1;\nconst c = raw;\n",
    },
    "project",
  );
  expect(sites(result)).toEqual([{ at: "a.ts:1", related: ["b.ts:3"], edits: 0 }]);
});
