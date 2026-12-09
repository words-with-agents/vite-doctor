import { expect, test } from "vite-plus/test";
import { runRuleFixture } from "../../../src/core/testkit.ts";
import { noBrowserApiInServer } from "../../../src/rule-packs/nitro/rules/no-browser-api-in-server.ts";

const playwright = `import { chromium as engine } from 'playwright'
export default defineEventHandler(async () => {
  const browser = await engine.launch()
  const context = await browser.newContext()
  const page = await context.newPage()
  const frame = page.mainFrame()
  const locator = frame.locator('a')
  `;

const puppeteer = `import puppeteer from 'puppeteer'
export default defineEventHandler(async () => {
  const page = await (await puppeteer.launch()).newPage()
  `;

async function check(source: string) {
  return await runRuleFixture({
    framework: "nitro",
    rule: noBrowserApiInServer,
    files: {
      "server/api/capture.ts": source,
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
  "await page.waitForFunction(() => document.readyState === 'complete')",
  "await page.waitForFunction(() => window.ready === true, { timeout: 5000 })",
  "return await page?.evaluate(() => document.title)",
  "return await page['evaluate'](() => document.title)",
  "return await frame.evaluate(() => sessionStorage.length)",
  "return await locator.evaluate((element) => element.ownerDocument.defaultView === window)",
  "return await locator.evaluateAll((rows) => rows.length + document.title)",
  "return await page.evaluate((() => document.title) as () => string)",
  "const alias = page; return await (alias as typeof page).evaluate(() => document.title)",
])("allows a browser global in a function that runs in the page: %s", async (statement) => {
  const result = await check(`${playwright}${statement}\n})`);
  expect(result.diagnostics).toEqual([]);
});

test.each([
  "return await page.evaluate(() => document.title)",
  "await page.evaluateOnNewDocument(() => { navigator.serviceWorker.register('/sw.js') })",
  "return await page.$eval('main', (element) => element.innerHTML + document.title)",
])("allows browser globals in Puppeteer callbacks: %s", async (statement) => {
  expect((await check(`${puppeteer}${statement}\n})`)).diagnostics).toEqual([]);
});

async function checkBrowserDefinition(source: string) {
  return await runRuleFixture({
    framework: "nuxt",
    rule: noBrowserApiInServer,
    files: { "server/browsers/capture.ts": source },
  });
}

test("traces a ViteHub handler's directly returned session page", async () => {
  const source = `import { defineBrowser } from 'vite-hub/browser'
export default defineBrowser({
  async handler(input, { browser }) {
    const { page } = await browser.open()
    await page.addInitScript(() => localStorage.clear())
    return await page.evaluate(() => document.title) + window.location.href
  },
})`;
  const result = await checkBrowserDefinition(source);
  expect(result.diagnostics.map((diagnostic) => diagnostic.range?.start)).toEqual([
    source.indexOf("window"),
  ]);
});

test.each([
  [
    "import { defineBrowser as defineCapture } from 'vite-hub/browser'",
    "defineCapture",
    "{ browser }",
    "browser",
    "",
    "session.page",
  ],
  [
    "import * as capture from '@vite-hub/browser'",
    "capture.defineBrowser",
    "context",
    "context.browser",
    "const { page } = session",
    "page",
  ],
])(
  "traces ViteHub session pages from %s",
  async (browserImport, defineBrowser, parameter, browser, pageBinding, page) => {
    const source = `${browserImport}
export default ${defineBrowser}({
  async run(input: { url: string }, ${parameter}) {
    const [openError, session] = await ${browser}.open()
    if (openError) throw openError
    ${pageBinding}
    await ${page}.addInitScript(() => localStorage.clear())
    await ${page}.goto(input.url)
    const title = await ${page}.evaluate(() => document.title)
    return title + window.location.href
  },
})`;
    const result = await checkBrowserDefinition(source);
    expect(result.diagnostics.map((diagnostic) => diagnostic.range?.start)).toEqual([
      source.indexOf("window"),
    ]);
  },
);

test.each([
  [
    "a lookalike definition",
    "localDefinition",
    "run",
    "input, { browser }",
    "const [, session] = await browser.open()",
  ],
  [
    "another callback",
    "defineBrowser",
    "other",
    "input, { browser }",
    "const [, session] = await browser.open()",
  ],
  [
    "the input parameter",
    "defineBrowser",
    "run",
    "{ browser }, context",
    "const [, session] = await browser.open()",
  ],
  [
    "a lookalike browser",
    "defineBrowser",
    "run",
    "input, { browser }",
    "const [, session] = await localBrowser.open()",
  ],
  [
    "an unawaited open call",
    "defineBrowser",
    "run",
    "input, { browser }",
    "const [, session] = browser.open()",
  ],
  [
    "the error of the open result",
    "defineBrowser",
    "run",
    "input, { browser }",
    "const [session] = await browser.open()",
  ],
  [
    "the open result itself",
    "defineBrowser",
    "run",
    "input, { browser }",
    "const session = await browser.open()",
  ],
  [
    "an unawaited direct session",
    "defineBrowser",
    "handler",
    "input, { browser }",
    "const session = browser.open()",
  ],
  [
    "a direct session destructured as a tuple",
    "defineBrowser",
    "handler",
    "input, { browser }",
    "const [, session] = await browser.open()",
  ],
])("does not infer a ViteHub page from %s", async (_name, factory, method, parameters, session) => {
  const source = `import { defineBrowser } from 'vite-hub/browser'
export default ${factory}({
  async ${method}(${parameters}) {
    ${session}
    return session.page.evaluate(() => document.title)
  },
})`;
  const result = await checkBrowserDefinition(source);
  expect(result.diagnostics.map((diagnostic) => diagnostic.range?.start)).toEqual([
    source.indexOf("document"),
  ]);
});

const createBrowserSource = (imports: string, controller: string, page: string) => `${imports}
import { localBrowser } from '@vite-hub/browser/drivers/local'
export default defineEventHandler(async () => {
  const [openError, session] = await createBrowser({ driver: localBrowser() }).open()
  if (openError) throw openError
  const [attachError, control] = await session.attach(${controller})
  if (attachError) throw attachError
  ${page}
  await page.addInitScript(() => localStorage.clear())
  return await page.evaluate(() => document.title)
})`;

test("traces the direct createBrowser().open() Playwright flow", async () => {
  const source = `import { createBrowser } from '@vite-hub/browser'
import { localBrowser } from '@vite-hub/browser/providers/local'
import { playwright } from '@vite-hub/browser/controllers/playwright'
export default defineEventHandler(async () => {
  const session = await createBrowser({ provider: localBrowser() }).open()
  const control = await session.attach(playwright())
  await control.client.page.addInitScript(() => localStorage.clear())
  return await control.client.page.evaluate(() => document.title) + window.location.href
})`;
  const result = await check(source);
  expect(result.diagnostics.map((diagnostic) => diagnostic.range?.start)).toEqual([
    source.indexOf("window"),
  ]);
});

test("does not infer a direct Playwright control from a tuple-style session", async () => {
  const source = `import { createBrowser } from 'vite-hub/browser'
import { playwright } from 'vite-hub/browser/controllers/playwright'
export default defineEventHandler(async () => {
  const [, session] = await createBrowser({ driver }).claim(leaseId)
  const control = await session.attach(playwright())
  return control.client.page.evaluate(() => document.title)
})`;
  const result = await check(source);
  expect(result.diagnostics.map((diagnostic) => diagnostic.range?.start)).toEqual([
    source.indexOf("document"),
  ]);
});

test.each([
  [
    "import { createBrowser } from '@vite-hub/browser'\nimport { playwright } from '@vite-hub/browser/controllers/playwright'",
    "playwright()",
    "const page = control.client.page",
  ],
  [
    "import { createBrowser } from 'vite-hub/browser'\nimport * as controllers from 'vite-hub/browser/controllers/playwright'",
    "controllers.playwright()",
    "const { client } = control; const { page } = client",
  ],
])("traces the page of a createBrowser() session: %s", async (imports, controller, page) => {
  const result = await check(createBrowserSource(imports, controller, page));
  expect(result.diagnostics).toEqual([]);
});

test.each([
  ["a CDP controller", "import { cdp as playwright } from '@vite-hub/browser/controllers/cdp'"],
  ["a lookalike controller", "const playwright = () => ({})"],
])("does not infer a createBrowser() page from %s", async (_name, controllerImport) => {
  const source = createBrowserSource(
    `import { createBrowser } from '@vite-hub/browser'\n${controllerImport}`,
    "playwright()",
    "const page = control.client.page",
  );
  const result = await check(source);
  expect(result.diagnostics.map((diagnostic) => diagnostic.range?.start)).toEqual([
    source.indexOf("localStorage"),
    source.indexOf("document"),
  ]);
});

test.each([
  [
    "a local server evaluator",
    "const evaluator = { evaluate(run: () => string) { return run() } }; return evaluator.evaluate(() => document.title)",
    "document",
  ],
  ["a plain call of the same name", "return await evaluate(() => document.title)", "document"],
  ["an unknown receiver", "return await remotePage.evaluate(() => document.title)", "document"],
  [
    "a shadowed page binding",
    "return ((page) => page.evaluate(() => document.title))(localEvaluator)",
    "document",
  ],
  [
    "a callback in the wrong position",
    "return await page.evaluate(() => 1, () => document.title)",
    "document",
  ],
  [
    "a callback passed as a selector",
    "return await page.$eval(() => document.title, () => 1)",
    "document",
  ],
  [
    "a browser API that does not run its callback in the page",
    "return await page.waitForRequest(() => window.location.href)",
    "window",
  ],
  [
    "a result from a browser API that returns user data",
    "const data = await page.evaluate(() => ({})); return data.evaluate(() => document.title)",
    "document",
  ],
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
  const source = `${playwright}${statement}\n})`;
  const result = await check(source);
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.range?.start).toBe(source.lastIndexOf(global));
});

test("reports a browser global outside the in-page function and skips the one inside", async () => {
  const source = `${playwright}const title = await page.evaluate(() => document.title)
  return title + window.location.href
})`;
  const result = await check(source);
  expect(result.diagnostics.map((diagnostic) => diagnostic.range?.start)).toEqual([
    source.indexOf("window"),
  ]);
});

const viteHubRun = (
  helper: string,
  call: string,
) => `import { defineBrowser } from 'vite-hub/browser'
${helper}
export default defineBrowser({
  async run(input: { url: string }, { browser }) {
    const [openError, session] = await browser.open()
    if (openError) throw openError
    ${call}
  },
})`;

test.each([
  ["a function declaration", "function readMeta() { return document.title }"],
  ["a const arrow", "const readMeta = () => document.title"],
  ["a const function expression", "const readMeta = function () { return window.location.href }"],
  ["a typed const arrow", "const readMeta = (() => document.title) as () => string"],
])("allows %s that only runs in a ViteHub page", async (_name, helper) => {
  const result = await checkBrowserDefinition(
    viteHubRun(helper, "return session.page.evaluate(readMeta)"),
  );
  expect(result.diagnostics).toEqual([]);
});

test.each([
  ["evaluateHandle", "return session.page.evaluateHandle(readMeta)"],
  ["$eval", "return session.page.$eval('h1', readMeta)"],
  [
    "two in-page calls",
    "await session.page.addInitScript(readMeta); return session.page.evaluate(readMeta)",
  ],
])("allows a named function passed to %s", async (_name, call) => {
  const result = await checkBrowserDefinition(
    viteHubRun("function readMeta() { return document.title }", call),
  );
  expect(result.diagnostics).toEqual([]);
});

test.each([
  [
    "a type query",
    "function readMeta() { return document.title }\ntype Title = ReturnType<typeof readMeta>",
    "const title: Title = await session.page.evaluate(readMeta); return title",
  ],
  [
    "an overload signature",
    "function readMeta(prefix: string): string;\nfunction readMeta(prefix: string) { return prefix + document.title }",
    "return session.page.evaluate(readMeta, 'title: ')",
  ],
])("allows a named page function with %s", async (_name, helper, call) => {
  const result = await checkBrowserDefinition(viteHubRun(helper, call));
  expect(result.diagnostics).toEqual([]);
});

test("allows a named function passed to a Playwright page", async () => {
  const source = `import { chromium } from 'playwright'
function readMeta() { return document.title }
export default defineEventHandler(async () => {
  const page = await (await chromium.launch()).newPage()
  return await page.evaluate(readMeta)
})`;
  expect((await check(source)).diagnostics).toEqual([]);
});

test.each([
  [
    "a function that is also called on the server",
    "function readMeta() { return document.title }",
    "readMeta(); return session.page.evaluate(readMeta)",
  ],
  [
    "a function that is also passed to a server API",
    "function readMeta() { return document.title }",
    "setTimeout(readMeta); return session.page.evaluate(readMeta)",
  ],
  [
    "an exported function",
    "export function readMeta() { return document.title }",
    "return session.page.evaluate(readMeta)",
  ],
  [
    "an exported const arrow",
    "export const readMeta = () => document.title",
    "return session.page.evaluate(readMeta)",
  ],
  [
    "a function exported by name",
    "function readMeta() { return document.title }\nexport { readMeta }",
    "return session.page.evaluate(readMeta)",
  ],
  [
    "an overloaded function exported by name",
    "function readMeta(prefix: string): string;\nfunction readMeta(prefix: string) { return prefix + document.title }\nexport { readMeta }",
    "return session.page.evaluate(readMeta, 'title: ')",
  ],
  [
    "a let binding that can change",
    "let readMeta = () => document.title",
    "return session.page.evaluate(readMeta)",
  ],
  [
    "a function passed to an unknown page",
    "function readMeta() { return document.title }",
    "return remotePage.evaluate(readMeta)",
  ],
  [
    "a function passed in the selector position",
    "function readMeta() { return document.title }",
    "return session.page.$eval(readMeta, () => 1)",
  ],
  ["a function that nothing uses", "function readMeta() { return document.title }", "return 1"],
  [
    "a function used only in a type query",
    "function readMeta() { return document.title }\ntype Title = ReturnType<typeof readMeta>",
    "return 'title' satisfies Title",
  ],
  [
    "a reassigned function with a type query",
    "function readMeta() { return document.title }\ntype Title = ReturnType<typeof readMeta>",
    "readMeta = (): Title => 'title'; return session.page.evaluate(readMeta)",
  ],
])("still reports %s", async (_name, helper, call) => {
  const source = viteHubRun(helper, call);
  const result = await checkBrowserDefinition(source);
  expect(result.diagnostics.map((diagnostic) => diagnostic.range?.start)).toEqual([
    source.indexOf("document"),
  ]);
});

test("checks an imported in-page function in the file that defines it", async () => {
  const result = await runRuleFixture({
    framework: "nuxt",
    rule: noBrowserApiInServer,
    files: {
      "server/browsers/capture.ts": viteHubRun(
        "import { readMeta } from '../utils/read-meta'",
        "return session.page.evaluate(readMeta)",
      ),
      "server/utils/read-meta.ts": "export function readMeta() { return document.title }\n",
    },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.file).toMatch(/server\/utils\/read-meta\.ts$/);
});
