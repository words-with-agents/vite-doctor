import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "pathe";
import { satisfies } from "semver";
import { expect, test } from "vite-plus/test";

test("the installed satori is one that docus's nuxt-og-image supports", () => {
  const docs = createRequire(import.meta.url);
  const ogImage = JSON.parse(
    readFileSync(
      join(docs.resolve("docus/package.json"), "../../nuxt-og-image/package.json"),
      "utf8",
    ),
  );
  const satori = docs("satori/package.json");
  expect(satori.version).toSatisfy((version: string) =>
    satisfies(version, ogImage.peerDependencies.satori),
  );
});
