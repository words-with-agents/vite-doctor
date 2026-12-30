import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { expect, test } from "vite-plus/test";
import {
  defineDoctorExtension,
  FRAMEWORK_DIAGNOSTICS_EVIDENCE,
  runDoctor,
} from "../../src/core/index.ts";

test("reports in one file keep their own locations in any order", async () => {
  const root = await mkdtemp(join(tmpdir(), "doctor-runtime-locations-"));
  try {
    const file = join(root, "entry.ts");
    await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(file, "first();\r\n\r\n  third();\r\nlast();");
    const report = (why: string, line: unknown, column?: number, reported = file) => ({
      code: "TS001",
      why,
      sources: [],
      location: { file: reported, line, column },
    });
    const reports = [
      report("last", 4, 1),
      report("past the end", 5, 1),
      report("first", 1),
      report("third", 3, 3),
      report("past the line", 2, 9),
      report("malformed line", "x", 1),
      report("missing file", 1, 1, join(root, "missing.ts")),
      { code: "TS001", why: "dropped" },
      report("last again", 4, 1),
    ];
    const result = await runDoctor({
      root,
      framework: "vue",
      cache: false,
      extensions: [
        defineDoctorExtension({
          name: "runtime-reports",
          setup(api) {
            api.registerRuntimeEvidenceContributor({
              name: FRAMEWORK_DIAGNOSTICS_EVIDENCE,
              contribute: () => ({ reports }),
            });
          },
        }),
      ],
    });
    const ranges = result.diagnostics
      .filter((diagnostic) => diagnostic.ruleId === "doctor/runtime/framework-diagnostic")
      .map(({ message, range }) => [message.replace("TS001: ", ""), range?.start, range?.end]);
    expect(Object.fromEntries(ranges.map(([why, ...range]) => [why, range]))).toEqual({
      last: [24, 28],
      "past the end": [undefined, undefined],
      first: [0, 5],
      third: [14, 19],
      "past the line": [undefined, undefined],
      "malformed line": [0, 5],
      "missing file": [undefined, undefined],
      "last again": [24, 28],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
