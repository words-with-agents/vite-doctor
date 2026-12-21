import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, expect, test } from "vite-plus/test";
import { DoctorCache } from "../../src/core/internal/cache-store.ts";
import type { FileFacts } from "../../src/core/primitives.ts";
import type { RuleInputs } from "../../src/core/internal/rule-inputs.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("a Rule subset run does not revalidate the results of Rules it skipped", () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-subset-"));
  roots.push(root);
  const source = join(root, "a.ts");
  writeFileSync(source, "export const a = 1;");
  const past = new Date(Date.now() - 60_000);
  utimesSync(source, past, past);
  const dir = join(root, ".cache");
  mkdirSync(dir);
  let size = 1;
  const inputs = {
    bindKnownHash() {},
    entry: () => ({ kind: "file", size, mtimeMs: 0 }),
  } as unknown as RuleInputs;
  const facts = { fileHash: "", calls: [] } as unknown as FileFacts;

  const run = (body: (cache: DoctorCache, hash: string) => void, activeRuleKeys?: Set<string>) => {
    const cache = new DoctorCache(root, dir, true);
    cache.bindInputs(inputs, () => undefined);
    const hash = cache.fileHash(source)!.hash;
    if (!cache.file(source, hash, "e")) cache.recordFile(source, hash, "e", 0, [], facts);
    body(cache, hash);
    cache.persist({ files: 1, activeRuleKeys });
  };

  run((cache) => cache.recordRuleResult(source, "skipped", [], ["z:/dependency"]));
  size = 2;
  run(
    (cache) => cache.recordRuleResult(source, "active", [], ["z:/dependency"]),
    new Set(["active"]),
  );
  run((cache) => expect(cache.ruleResult(source, "skipped")).toBeUndefined());
});
