import { expect, test } from "vite-plus/test";
import { runRuleFixture } from "../../../src/core/testkit.ts";
import { noBrowserApiInServer } from "../../../src/rule-packs/nitro/rules/no-browser-api-in-server.ts";

async function check(statement: string) {
  return await runRuleFixture({
    framework: "nitro",
    rule: noBrowserApiInServer,
    files: {
      "server/api/capture.ts": `export default defineEventHandler(async () => { ${statement} })`,
    },
  });
}

test.each([
  "return await page.evaluate(() => document.title)",
  "return await page.evaluate(function () { return window.location.href })",
  "return await page.evaluate((selector) => document.querySelector(selector)?.textContent, 'h1')",
  "return await page.evaluate(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)); return window.scrollY })",
  "return await page.evaluate(() => { const read = () => localStorage.getItem('token'); return read() })",
  "return await page.evaluateHandle(() => document.body)",
  "return await page.$eval('h1', (element) => element.ownerDocument.title + location.hash)",
  "return await page.$$eval('a', (links) => links.map((link) => link.href + window.origin))",
  "await page.addInitScript(() => { window.__ready = true })",
  "await page.evaluateOnNewDocument(() => { navigator.serviceWorker.register('/sw.js') })",
  "await page.waitForFunction(() => document.readyState === 'complete')",
  "await page.waitForFunction(() => window.ready === true, { timeout: 5000 })",
  "return await page?.evaluate(() => document.title)",
  "return await page['evaluate'](() => document.title)",
  "return await frame.evaluate(() => sessionStorage.length)",
  "return await locator.evaluate((element) => element.ownerDocument.defaultView === window)",
  "return await page.evaluate((() => document.title) as () => string)",
])("allows a browser global in a function that runs in the page: %s", async (statement) => {
  const result = await check(statement);
  expect(result.diagnostics).toEqual([]);
});

test("allows browser globals in the in-page function of the ViteHub Browser API", async () => {
  const result = await runRuleFixture({
    framework: "nitro",
    rule: noBrowserApiInServer,
    files: {
      "server/api/title.ts": `import { useBrowser } from "vite-hub/browser"

export default defineEventHandler(async () => {
  const browser = await useBrowser()
  const page = await browser.newPage()
  await page.addInitScript(() => { window.__captured = true })
  return await page.evaluate(() => document.title)
})`,
    },
  });
  expect(result.diagnostics).toEqual([]);
});

test.each([
  ["a plain call of the same name", "return await evaluate(() => document.title)", "document"],
  [
    "code next to an in-page function",
    "await page.evaluate(() => 1); return document.title",
    "document",
  ],
  ["the argument that is not a function", "return await page.evaluate(window.fn)", "window"],
  [
    "a function that only runs on the server",
    "const read = () => document.title; await page.evaluate(read); return read()",
    "document",
  ],
  [
    "a name that only looks like an in-page API",
    "return await page.evaluates(() => document.title)",
    "document",
  ],
  ["a function that the call does not take", "return [1].map(() => document.title)", "document"],
])("still reports a browser global in %s", async (_name, statement, global) => {
  const result = await check(statement);
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.range?.start).toBe(
    `export default defineEventHandler(async () => { ${statement} })`.lastIndexOf(global),
  );
});

test("reports a browser global outside the in-page function and skips the one inside", async () => {
  const source = `export default defineEventHandler(async () => {
  const title = await page.evaluate(() => document.title)
  return title + window.location.href
})`;
  const result = await runRuleFixture({
    framework: "nitro",
    rule: noBrowserApiInServer,
    files: { "server/api/mixed.ts": source },
  });
  expect(result.diagnostics.map((diagnostic) => diagnostic.range?.start)).toEqual([
    source.indexOf("window"),
  ]);
});
