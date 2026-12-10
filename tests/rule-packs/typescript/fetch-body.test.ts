import { expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.js";
import {
  noUnvalidatedDeserialization,
  typescriptRulePack,
} from "../../../src/rule-packs/typescript/index.js";

test("reports a typed fetch body after catch (ventic/ventic app/utils/subtitles.ts:531, linkcraftstudio/feedlog app/composables/useWidgetEmbed.ts:94)", async () => {
  const result = await runProjectFixture({
    rules: [noUnvalidatedDeserialization],
    files: {
      "app/utils/subtitles.ts": `async function subdlPage(params: URLSearchParams, episode: number) {
  const res = await fetch(\`\${SUBDL}/subtitles?\${params}\`, { signal: AbortSignal.timeout(20000) })
  const data = await res.json().catch(() => ({})) as { error?: string, totalPages?: number, subtitles?: Record<string, unknown>[] }
  return { subtitles: (data.subtitles ?? []).flatMap(s => fromSubdl(s, episode) ?? []), pages: data.totalPages ?? 1 }
}
async function validated(url: string) {
  const res = await fetch(url)
  return SubtitleResponse.parse(await res.json().catch(() => ({})))
}`,
      "app/composables/useWidgetEmbed.ts": `async function widgetRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(path, { ...init, credentials: 'omit' })
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { message?: string; data?: { code?: string } } | null
    throw new Error(body?.message || 'Request failed')
  }
  return res
}`,
    },
  });
  expect(result.diagnostics.map(({ code, file, range }) => [code, file, range?.line])).toEqual([
    ["TS0005", expect.stringContaining("useWidgetEmbed.ts"), 4],
    ["TS0005", expect.stringContaining("subtitles.ts"), 3],
  ]);
});

test("recognizes the return type of a local helper (linkcraftstudio/feedlog app/composables/useWidgetEmbed.ts:105)", async () => {
  const result = await runProjectFixture({
    rules: [noUnvalidatedDeserialization],
    files: {
      "app/composables/useWidgetEmbed.ts": `async function widgetRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(path, { ...init, credentials: 'omit' })
  if (!res.ok) throw new Error('Request failed')
  return res
}
async function widgetFetch(path: string, init: RequestInit = {}): Promise<Widget> {
  return await (await widgetRequest(path, init)).json() as Widget
}
async function localReader(path: string) {
  type Response = { json(): Promise<Widget> }
  async function widgetRequest(path: string): Promise<Response> { return openStore(path) }
  return await (await widgetRequest(path)).json() as Widget
}
async function honestlyTyped(path: string) {
  return (await widgetRequest(path)).json() as Promise<unknown>
}`,
    },
  });
  expect(result.diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([["TS0005", 7]]);
});

test("traces a fetch fulfillment parameter (coollabsio/coolify-docs src/components/data/sponsors-list.tsx:90)", async () => {
  const result = await runProjectFixture({
    rules: [noUnvalidatedDeserialization],
    files: {
      "src/components/data/sponsors-list.tsx": `export function SponsorsList() {
  const [data, setData] = useState<SponsorsResponse | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    fetch(SPONSORS_URL, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('Failed to fetch sponsors')
        return response.json() as Promise<SponsorsResponse>
      })
      .then(setData)
    return () => controller.abort()
  }, [])
  return null
}
function custom(fetch: (url: string) => Promise<Store>) {
  return fetch(SPONSORS_URL).then(store => store.json() as Promise<SponsorsResponse>)
}
fetch(SPONSORS_URL).then(
  response => response.json() as Promise<unknown>,
  error => error.json() as Promise<SponsorsResponse>,
)
fetch(SPONSORS_URL).then(response => SponsorsSchema.parse(response.json()))
fetch(SPONSORS_URL).then(response => response.json()).then(data => data.json() as SponsorsResponse)`,
    },
  });
  expect(result.diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([["TS0005", 8]]);
});

test("skips local optional claims after receiver and primitive type checks", async () => {
  const result = await runProjectFixture({
    rules: [noUnvalidatedDeserialization],
    files: {
      "server/pagination.ts": `function decodeCursor(cursor: string) {
  const decoded = JSON.parse(atob(cursor)) as Partial<{ sort: string, slug: string, createdAt: number }>
  if (decoded?.sort !== 'asc' || typeof decoded.slug !== 'string')
    throw new Error('Cursor does not match filters')
  if (typeof decoded.createdAt !== 'number')
    throw new TypeError('Cursor is missing creation time')
  return { slug: decoded.slug, createdAt: decoded.createdAt }
}`,
      "workers/teardown.ts": `function parsePending(raw: string) {
  const parsed = JSON.parse(raw) as { reason?: string, attempts?: number, next?: number }
  if (typeof parsed?.reason === 'string') {
    const attempts = typeof parsed.attempts === 'number' && parsed.attempts > 0 ? parsed.attempts : 1
    return { reason: parsed.reason, attempts }
  }
  if (typeof parsed?.next === 'number') return parsed.next
  return null
}`,
      "src/fetch.ts": `async function fetchPage(url: string) {
  const data = await (await fetch(url)).json() as { next?: string; done?: boolean }
  if (data == null) return null
  if ('string' !== typeof data.next) return null
  return data.done !== true ? data.next.toUpperCase() : data.done
}
function fromAlternate(raw: string) {
  const data = JSON.parse(raw) as { name?: string }
  if (typeof data?.name !== 'string') console.log('missing')
  else return data.name.toUpperCase()
}
function fromShortCircuit(raw: string) {
  const data = JSON.parse(raw) as { name?: string }
  return typeof data?.name !== 'string' || data.name.toUpperCase()
}`,
    },
  });
  expect(result.diagnostics).toEqual([]);
});

test("allows a receiver short circuit when its falsy value is not consumed", async () => {
  const result = await runProjectFixture({
    rules: [noUnvalidatedDeserialization],
    files: {
      "src/read.ts": `function readData(raw: string, enabled: boolean): boolean {
  const data = JSON.parse(raw) as { name?: string }
  if (enabled && (data && typeof data.name === 'string')) return true
  data && typeof data.name === 'string';
  return enabled ? ((data && typeof data.name === 'string'), false) : !!(data && typeof data.name === 'string')
}
function withFallback(raw: string): boolean {
  const data = JSON.parse(raw) as { name?: string }
  return (data && typeof data.name === 'string') || false
}`,
    },
  });
  expect(result.diagnostics).toEqual([]);
});

test.each([
  "return data && typeof data.name === 'string'",
  "return enabled && (data && typeof data.name === 'string')",
  "return enabled || (data && typeof data.name === 'string')",
  "return (data && typeof data.name === 'string') ?? false",
  "return enabled ? (data && typeof data.name === 'string') : false",
  "return (enabled, data && typeof data.name === 'string')",
  "const result = data && typeof data.name === 'string'; return result",
  "return consume(data && typeof data.name === 'string')",
])("reports an optional claim when a short circuit can forward it: %s", async (use) => {
  const result = await runProjectFixture({
    rules: [noUnvalidatedDeserialization],
    files: {
      "src/read.ts": `declare function consume(value: boolean): boolean
function readData(raw: string, enabled: boolean): boolean {
  const data = JSON.parse(raw) as { name?: string }
  ${use}
}`,
    },
  });
  expect(result.diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([["TS0005", 3]]);
});

test.each([
  [
    "disjunction",
    "if (typeof data?.name === 'string' || fallback) return data.name?.toUpperCase()",
  ],
  [
    "wrong fallthrough",
    "if (typeof data?.name === 'string') return; return data.name?.toUpperCase()",
  ],
  ["negation", "if (!(typeof data?.name === 'string')) return data.name?.toUpperCase()"],
  [
    "ignored predicate",
    "if ((typeof data?.name === 'string', fallback)) return data.name?.toUpperCase()",
  ],
  [
    "hoisted closure",
    "returnOrConsume(read()); if (typeof data?.name !== 'string') return; function read() { return data.name?.toUpperCase() }",
  ],
  ["unchecked receiver", "return typeof data.name === 'string'"],
  ["membership", "if ('name' in data) return data.name?.toUpperCase()"],
  ["own property", "if (Object.hasOwn(data, 'name')) return data.name?.toUpperCase()"],
  ["loose equality", "if (data?.name == 'x') return data.name?.toUpperCase()"],
  ["array shape", "if (Array.isArray(data?.names)) return data.names[0].toUpperCase()"],
  ["wrong primitive", "if (typeof data?.name === 'number') return data.name?.toUpperCase()"],
  ["nonliteral comparison", "return data?.name === someTypedValue"],
  [
    "property mutation",
    "if (typeof data?.name === 'string') { data.name = fallback as never; return data.name.toUpperCase() }",
  ],
])("reports an optional claim with %s", async (_label, use) => {
  const result = await runProjectFixture({
    rules: [noUnvalidatedDeserialization],
    files: {
      "src/read.ts": `function readData(raw: string, fallback: boolean, someTypedValue: string) {
  const data = JSON.parse(raw) as { name?: string; names?: string[] }
  ${use}
}`,
    },
  });
  expect(result.diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([["TS0005", 2]]);
});

test("reports an exported optional claim despite the local probe", async () => {
  const result = await runProjectFixture({
    rules: [noUnvalidatedDeserialization],
    files: {
      "src/data.ts": `export const data = JSON.parse(raw) as { name?: string }
console.log(typeof data?.name)`,
      "src/consumer.ts": `import { data } from './data'
data.name?.toUpperCase()`,
    },
  });
  expect(result.diagnostics.map(({ code, file, range }) => [code, file, range?.line])).toEqual([
    ["TS0005", expect.stringContaining("data.ts"), 1],
  ]);
});

test("reports a claim using a shadowed Partial", async () => {
  const result = await runProjectFixture({
    rules: [noUnvalidatedDeserialization],
    files: {
      "src/shadowed.ts": `type Partial<T> = T
const data = JSON.parse(raw) as Partial<{ name: string }>
console.log(typeof data?.name)`,
    },
  });
  expect(result.diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([["TS0005", 2]]);
});

test("keeps an all-optional claim whose fields are read without a guard", async () => {
  const result = await runProjectFixture({
    rules: [noUnvalidatedDeserialization],
    files: {
      "src/unguarded.ts": `function unguarded(raw: string) {
  const data = JSON.parse(raw) as { error?: string, total?: number }
  return data.total ?? 1
}
function oneGuarded(raw: string) {
  const data = JSON.parse(raw) as Partial<{ a: string, b: string }>
  if (typeof data.a === 'string') return data.a + data.b
  return ''
}
function passedOn(raw: string) {
  const data = JSON.parse(raw) as { a?: string }
  if (typeof data.a === 'string') consume(data)
}
function returned(raw: string): { a?: string } {
  return JSON.parse(raw) as { a?: string }
}`,
    },
  });
  expect(result.diagnostics.map(({ range }) => range?.line)).toEqual([2, 6, 11, 15]);
});

test("is part of the strict preset only", () => {
  expect(typescriptRulePack.presets.recommended).not.toContain(
    noUnvalidatedDeserialization.meta.id,
  );
  expect(typescriptRulePack.presets.strict).toContain(noUnvalidatedDeserialization.meta.id);
});
