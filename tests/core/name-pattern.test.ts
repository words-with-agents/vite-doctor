import { expect, test } from "vite-plus/test";
import { namePattern } from "../../src/core/internal/name-pattern.ts";

test.each([
  "𐐀state",
  String.raw`\u{10400}state`,
  String.raw`\u{0010400}state`,
  String.raw`𐐀state`,
  String.raw`\ud801\u{dc00}state`,
  "\\𐐀state",
  "\\\n𐐀\\\nstate",
])("matches an astral name spelled %j", (source) => {
  expect(namePattern(["𐐀state"]).test(source)).toBe(true);
});

test.each(["state", "𐐁state", String.raw`\u{10401}state`, String.raw`𐐁state`])(
  "skips %j, which does not spell the astral name",
  (source) => {
    expect(namePattern(["𐐀state"]).test(source)).toBe(false);
  },
);
