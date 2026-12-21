import { expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../../src/doctor.ts";
import type { DoctorRunResult } from "../../../src/core/primitives.ts";
import { createH3Fixtures } from "./fixture.ts";

const { h3Server, nitroProject } = createH3Fixtures("doctor-h3-html-");

const hits = (result: DoctorRunResult) =>
  result.diagnostics
    .filter((item) => item.code === "H30013")
    .map((item) => ({ line: item.range?.line, fix: item.suggestion }));

test("reports html() called with a plain string of markup", async () => {
  const root = h3Server(`import { H3, defineEventHandler, html } from "h3"
export const app = new H3()
  .get("/a", () => html("<h1>Hello</h1>"))
  .get("/b", (event) => html(\`<p>\${event.path}</p>\`))
export const page = defineEventHandler(() => html('<!doctype html><title>x</title>'))
`);
  const result = await runViteDoctor({ root, cache: false });
  expect(hits(result)).toEqual([
    { line: 3, fix: expect.stringContaining("html`<h1>Hello</h1>`") },
    { line: 4, fix: expect.stringContaining("html`<p>${event.path}</p>`") },
    { line: 5, fix: expect.stringContaining("html`<!doctype html><title>x</title>`") },
  ]);
});

test("reports an auto-imported html() in a Nitro route", async () => {
  const root = nitroProject("2.0.8", {
    "server/routes/index.ts": `export default defineHandler(() => html("<main>home</main>"))
`,
  });
  const result = await runViteDoctor({ root, cache: false });
  expect(hits(result).map((item) => item.line)).toEqual([1]);
});

test("stays silent for tagged templates, raw(), text, local helpers, and older h3", async () => {
  const v2 = h3Server(`import { H3, html, raw } from "h3"
const markup = "<p>trusted</p>"
export const app = new H3()
  .get("/a", (event) => html\`<p>\${event.path}</p>\`)
  .get("/b", () => html(raw("<p>trusted</p>")))
  .get("/c", () => html("1 < 2 & 3 > 2"))
  .get("/d", () => html(markup))
`);
  const local = h3Server(`import { H3 } from "h3"
const html = (markup) => new Response(markup, { headers: { "content-type": "text/html" } })
export const app = new H3().get("/a", () => html("<h1>Hello</h1>"))
`);
  const beforeEscaping = h3Server(
    `import { H3, html } from "h3"
export const app = new H3().get("/a", () => html("<h1>Hello</h1>"))
`,
    "2.0.0-rc.4",
  );
  for (const root of [v2, local, beforeEscaping]) {
    const result = await runViteDoctor({ root, cache: false });
    expect(hits(result)).toEqual([]);
  }
});
