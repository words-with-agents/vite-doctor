import { expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../../src/doctor.ts";
import { createH3Fixtures } from "./fixture.ts";

const { h3Project, nitroProject } = createH3Fixtures("doctor-h3-double-body-");

async function hits(root: string) {
  const result = await runViteDoctor({ root, cache: false });
  return result.diagnostics
    .filter((item) => item.code === "H30016")
    .map((item) => ({ line: item.range?.line, why: item.message }));
}

const handlers = `import { H3, defineHandler, proxyRequest, readBody, readValidatedBody } from "h3"
export const app = new H3()
  .post("/a", async (event) => {
    const raw = await event.req.text()
    const body = await readBody(event)
    return { raw, body }
  })
  .post("/b", async (event) => {
    const body = await readValidatedBody(event, schema)
    await audit(body)
    return proxyRequest(event, "https://upstream.test", { 1: "unrelated", fetchOptions: { [true]: "unrelated" } })
  })
  .post("/c", async (event) => {
    const [a, b] = await Promise.all([readBody(event), event.req.json()])
    return { a, b }
  })
export const named = defineHandler(async (event) => {
  await readBody(event)
  return readBody(event)
})
`;

test("a second body read or a proxy after a read in an h3 v2 handler is reported", async () => {
  const root = h3Project({ "src/server.ts": handlers });

  const diagnostics = await hits(root);
  expect(diagnostics.map((item) => item.line)).toEqual([5, 11, 14, 19]);
  expect(diagnostics[1]?.why).toContain("cannot forward the original stream and can fail");
});

test("a Nitro server file that reads the body twice is reported", async () => {
  const root = nitroProject("2.0.0-rc.26", {
    "server/api/item.post.ts": `export default defineHandler(async (event) => {
  const body = await readBody(event)
  const form = await readFormData(event)
  return { body, form }
})
`,
  });

  expect((await hits(root)).map((item) => item.line)).toEqual([3]);
});

test("h3 1.x caches the parsed body, so it stays silent", async () => {
  const root = h3Project({ "src/server.ts": handlers }, "1.15.11");

  expect(await hits(root)).toEqual([]);
});

test("exclusive branches, clones, explicit proxy bodies, and other events stay silent", async () => {
  const root = h3Project({
    "src/server.ts": `import { H3, proxy, proxyRequest, readBody } from "h3"
async function readTwice(event) {
  const readBody = (input) => input
  readBody(event)
  return readBody(event)
}
export const app = new H3()
  .get("/bodyless", async (event) => {
    await readBody(event)
    return readBody(event)
  })
  .post("/a", async (event) => {
    if (event.req.headers.get("content-type") === "text/plain") {
      return event.req.text()
    } else {
      return readBody(event)
    }
  })
  .post("/b", async (event) => {
    if (await isForm(event)) return event.req.formData()
    return readBody(event)
  })
  .post("/c", async (event) => {
    const copy = await event.req.clone().text()
    const body = await readBody(event)
    return { copy, body }
  })
  .post("/d", async (event) => {
    const body = await event.req.text()
    return proxyRequest(event, "https://upstream.test", { fetchOptions: { body } })
  })
  .post("/e", async (event) => {
    await readBody(event)
    return proxy(event, "https://upstream.test")
  })
  .post("/f", async (event) => {
    switch (event.req.headers.get("content-type")) {
      case "text/plain":
        return event.req.text()
      default:
        return readBody(event)
    }
  })
  .post("/g", async (event) => {
    const body = await readBody(event)
    return body ?? readBody(event)
  })
`,
  });

  expect(await hits(root)).toEqual([]);
});
