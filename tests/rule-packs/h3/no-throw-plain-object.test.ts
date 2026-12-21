import { expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../../src/doctor.ts";
import { createH3Fixtures } from "./fixture.ts";

const { h3Project, nuxtProject } = createH3Fixtures("doctor-h3-throw-object-");

async function lines(root: string) {
  const result = await runViteDoctor({ root, cache: false });
  return result.diagnostics
    .filter((item) => item.code === "H30015")
    .map((item) => item.range?.line);
}

const handlers = `import { H3, defineHandler } from "h3"
export const app = new H3()
  .get("/a", () => { throw { statusCode: 404, message: "Not found" } })
  .get("/b", async (event) => {
    try {
      await load(event)
      throw { status: 403 }
    } catch (error) {
      throw error
    }
  })
export const named = defineHandler(() => {
  throw { "status": 400 }
})
`;

test("plain status objects thrown from h3 v2 handlers are reported", async () => {
  const root = h3Project({ "src/server.ts": handlers });

  expect(await lines(root)).toEqual([3, 7, 13]);
});

test("a Nuxt server route that throws a plain status object is reported", async () => {
  const root = nuxtProject("2.0.0-rc.26", {
    "server/api/item.ts": `export default defineEventHandler(() => {
  throw { statusCode: 404 }
})
`,
  });

  expect(await lines(root)).toEqual([2]);
});

test("h3 1.x passes thrown objects through createError, so it stays silent", async () => {
  const root = h3Project(
    {
      "src/server.ts": `import { createApp, eventHandler } from "h3"
export const app = createApp().use(eventHandler(() => { throw { statusCode: 404 } }))
`,
    },
    "1.15.11",
  );

  expect(await lines(root)).toEqual([]);
});

test("caught throws, helpers, nested callbacks, and other objects stay silent", async () => {
  const root = h3Project({
    "src/server.ts": `import { H3, HTTPError } from "h3"
function fail() { throw { statusCode: 404 } }
export const app = new H3()
  .get("/a", () => {
    try {
      throw { status: 400 }
    } catch (error) {
      return { error }
    }
  })
  .get("/b", () => {
    try {
      throw { status: 400 }
    } catch {}
  })
  .get("/c", () => { throw new HTTPError({ status: 404 }) })
  .get("/d", () => { throw { code: "E_MISSING" } })
  .get("/e", () => { setTimeout(() => { throw { statusCode: 500 } }) })
`,
  });

  expect(await lines(root)).toEqual([]);
});
