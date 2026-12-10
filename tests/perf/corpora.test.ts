import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { describe, expect, it } from "vite-plus/test";

const corpora: { name: string; root?: string }[] = JSON.parse(
  readFileSync(new URL("../../perf/corpora.json", import.meta.url), "utf8"),
);

describe("corpus root", () => {
  it("is a folder inside the clone", () => {
    for (const { root } of corpora.filter((corpus) => corpus.root !== undefined))
      expect(!isAbsolute(root!) && !root!.split("/").includes("..") && root !== "").toBe(true);
  });

  it("names the app folder of activist and agency-os", () => {
    const roots = Object.fromEntries(corpora.map((corpus) => [corpus.name, corpus.root]));
    expect(roots.activist).toBe("frontend");
    expect(roots["agency-os"]).toBe("nuxt");
  });
});
