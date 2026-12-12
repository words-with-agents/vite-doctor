import { readFileSync } from "node:fs";
import { join } from "pathe";
import { expect, test } from "vite-plus/test";
import { allDiagnostics, type FixEdit } from "../../src/core/index.ts";
import { createProjectFixture } from "../../src/core/testkit.ts";
import { createRule } from "../../src/extension.ts";

const SOURCE = "const value = true;\nconsole.log(value);\n";

function replace(find: string, text: string, start = SOURCE.indexOf(find)): FixEdit {
  return { range: { start, end: start + find.length }, text };
}

const usage = replace("value", "enabled", SOURCE.lastIndexOf("value"));
const rename = [replace("value", "enabled"), usage];
const logger = replace("console.log(value)", "logger.info(value)");
const mutable = replace("const value = true;", "let value = true;");

async function fixWith(plans: FixEdit[][], baselined?: FixEdit[][], source = SOURCE) {
  let reported = baselined ?? plans;
  const project = createProjectFixture({ framework: "vite", files: { "src/app.ts": source } });
  try {
    const rule = createRule({
      meta: {
        id: "test/fix-conflict",
        title: "Fix conflict",
        category: "correctness",
        severity: "error",
        requires: { script: true },
      },
      create(ctx) {
        return {
          Program() {
            if (ctx.file.text !== source) return;
            for (const edits of reported) {
              ctx.report(allDiagnostics.DOC9999({ why: "Fixture edit plan.", fix: "Apply it." }), {
                ruleId: "test/fix-conflict",
                severity: "error",
                category: "correctness",
                file: ctx.file.path,
                range: ctx.range(edits[0].range.start, edits[0].range.end),
                fix: { kind: "safe", edits },
              });
            }
          },
        };
      },
    });
    const baseline = baselined && "src/baseline.json";
    let recorded: string | undefined;
    if (baseline) {
      const saved = await project.run({ rule, run: { baseline, updateBaseline: true } });
      recorded = readFileSync(join(saved.root, baseline), "utf8");
    }
    reported = plans;
    const result = await project.run({
      rule,
      run: { fix: true, baseline, newOnly: Boolean(baseline) },
    });
    if (baseline) expect(readFileSync(join(result.root, baseline), "utf8")).toBe(recorded);
    return { text: readFileSync(join(result.root, "src/app.ts"), "utf8"), fixes: result.fixes };
  } finally {
    await project.dispose();
  }
}

test.each([
  ["rename alone", [rename], "const enabled = true;\nconsole.log(enabled);\n", 2, 0],
  ["logger alone", [[logger]], "const value = true;\nlogger.info(value);\n", 1, 0],
  ["repeated edit", [[logger, logger]], "const value = true;\nlogger.info(value);\n", 1, 0],
  ["shared edit", [rename, [usage]], "const enabled = true;\nconsole.log(enabled);\n", 2, 0],
  ["rename first", [[logger], rename], "const enabled = true;\nconsole.log(enabled);\n", 2, 1],
  ["declaration first", [rename, [mutable]], "let value = true;\nconsole.log(value);\n", 1, 2],
  ["conflict within a fix", [[mutable, ...rename]], SOURCE, 0, 3],
])("applies complete fixes for %s", async (_, plans, text, edits, skipped) => {
  expect(await fixWith(plans)).toEqual({ text, fixes: { files: edits ? 1 : 0, edits, skipped } });
});

test("applies same-offset insertions in diagnostic order regardless of fix priority", async () => {
  const source = "const sum = a + b;\n";
  const insert = (offset: number, text: string): FixEdit => ({
    range: { start: offset, end: offset },
    text,
  });
  const end = source.indexOf(";");
  const inner = [insert(source.indexOf("b"), "("), insert(end, ")")];
  const outer = [insert(source.indexOf("a +"), "["), insert(end, "][0]")];

  expect(await fixWith([inner, outer], undefined, source)).toEqual({
    text: "const sum = [a + (b)][0];\n",
    fixes: { files: 1, edits: 4, skipped: 0 },
  });
});

test("a baselined fix leaves the conflicting new fix free to apply", async () => {
  expect(await fixWith([rename, [logger]], [rename])).toEqual({
    text: "const value = true;\nlogger.info(value);\n",
    fixes: { files: 1, edits: 1, skipped: 0 },
  });
});
