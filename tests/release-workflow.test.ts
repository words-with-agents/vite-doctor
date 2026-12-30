import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { parse } from "yaml";

test("the packed CLI and the rule tests run in parallel with a build for each", () => {
  const { jobs }: { jobs: Record<string, { needs?: unknown; steps: { run?: string }[] }> } = parse(
    readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"),
  );
  const commands = (job: string) => jobs[job].steps.map((step) => step.run).filter(Boolean);
  expect(jobs.check.needs).toBeUndefined();
  expect(jobs.docs.needs).toBeUndefined();
  expect(commands("check").slice(-3)).toEqual([
    "pnpm build",
    "git diff --exit-code -- package.json",
    "pnpm release:source",
  ]);
  expect(commands("docs")).toContain("pnpm release:package");
  expect(commands("docs")).not.toContain("pnpm build");
});
