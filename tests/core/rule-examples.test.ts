import { expect, test } from "vite-plus/test";
import { viteDoctorRulePacks } from "../../src/doctor.ts";
import {
  noDeadParameterDefault,
  traceExportedCallers,
} from "../../src/rule-packs/typescript/index.ts";
import { runRuleExamples } from "../../src/testkit.ts";
import { rulesWithoutExamples } from "./rule-examples-allowlist.ts";

const packs = await viteDoctorRulePacks({ root: process.cwd() });
const rules = packs.flatMap((pack) => pack.rules);
const withExamples = rules.filter((rule) => rule.meta.examples?.length);

test.concurrent.each(withExamples.map((rule) => [rule.meta.id, rule] as const))(
  "%s examples fire and stay quiet",
  async (id, rule) => {
    const forwardedRule = id === traceExportedCallers.meta.id ? noDeadParameterDefault : undefined;
    expect(await runRuleExamples(rule, { forwardedRule })).toBeGreaterThan(0);
  },
  60_000,
);

test("rules without examples are listed in the shrink-only allowlist", () => {
  const missing = rules
    .filter((rule) => !rule.meta.examples?.length)
    .map((rule) => rule.meta.id)
    .toSorted();
  const listed = new Set<string>(rulesWithoutExamples);
  expect(
    missing.filter((id) => !listed.has(id)),
    "add `meta.examples` to new rules instead of listing them",
  ).toEqual([]);
  expect(
    [...listed].filter((id) => !missing.includes(id)),
    "remove rules that now have examples, or no longer exist, from the allowlist",
  ).toEqual([]);
});
