import { expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../../src/doctor.ts";
import type { DoctorRunResult } from "../../../src/core/primitives.ts";
import { createH3Fixtures } from "./fixture.ts";

const { h3Server, nitroProject } = createH3Fixtures("doctor-h3-prepared-status-");

const hits = (result: DoctorRunResult) =>
  result.diagnostics
    .filter((item) => item.code === "H30012")
    .map((item) => ({ line: item.range?.line, why: item.message }));

test("reports a prepared status that a returned Response overrides", async () => {
  const root = h3Server(`import { H3, defineHandler, setResponseStatus } from "h3"
export const app = new H3()
  .post("/a", (event) => {
    event.res.status = 201
    const body = JSON.stringify({ ok: true })
    return new Response(body, { headers: { "content-type": "application/json" } })
  })
  .post("/b", async (event) => {
    setResponseStatus(event, 202, "Accepted")
    return Response.json({ queued: true })
  })
  .get("/c", (event) => {
    if (event.context.gone) {
      event.res.statusText = "Gone for good"
      return new Response(null, { status: 410 })
    }
    return "ok"
  })
export const created = defineHandler((event) => {
  event.res.status = 201
  return new Response("created")
})
`);
  const result = await runViteDoctor({ root, cache: false });
  expect(hits(result)).toEqual([
    { line: 4, why: expect.stringContaining("own status, so the status prepared") },
    { line: 9, why: expect.stringContaining("status and statusText") },
    { line: 14, why: expect.stringContaining("own statusText") },
    { line: 20, why: expect.stringContaining("headers are still merged") },
  ]);
});

test("reports an auto-imported setResponseStatus in a Nitro route", async () => {
  const root = nitroProject("2.0.8", {
    "server/routes/items.post.ts": `export default defineHandler((event) => {
  setResponseStatus(event, 201)
  return new Response("created")
})
`,
  });
  const result = await runViteDoctor({ root, cache: false });
  expect(hits(result).map((item) => item.line)).toEqual([2]);
});

test("stays silent when the status reaches the response or the code branches", async () => {
  const v2 = h3Server(`import { H3, setResponseStatus } from "h3"
export function helper(event) {
  event.res.status = 201
  return new Response("not a handler")
}
export const app = new H3()
  .post("/a", (event) => {
    event.res.status = 201
    return { ok: true }
  })
  .post("/b", (event) => {
    event.res.status = 201
    return new Response("ok", { status: 201 })
  })
  .post("/c", (event) => {
    event.res.status = 400
    if (!event.context.valid) return { error: "invalid" }
    return new Response("ok")
  })
  .post("/d", (event) => {
    if (event.context.created) event.res.status = 201
    return new Response("ok")
  })
  .post("/e", (event) => {
    setResponseStatus(event, 200)
    return new Response("ok")
  })
  .post("/f", (event, init) => {
    event.res.status = 201
    return new Response("ok", init)
  })
  .post("/g", (event) => {
    const other = { res: {} }
    other.res.status = 201
    return new Response("ok")
  })
`);
  const shadowed = h3Server(`import { H3 } from "h3"
import { Response } from "./response"
export const app = new H3().post("/a", (event) => {
  event.res.status = 201
  return new Response("ok")
})
`);
  const v1 = h3Server(
    `import { createApp, defineEventHandler, setResponseStatus } from "h3"
export const app = createApp().use(
  defineEventHandler((event) => {
    setResponseStatus(event, 201)
    return new Response("ok")
  }),
)
`,
    "1.15.4",
  );
  for (const root of [v2, shadowed, v1]) {
    const result = await runViteDoctor({ root, cache: false });
    expect(hits(result)).toEqual([]);
  }
});
