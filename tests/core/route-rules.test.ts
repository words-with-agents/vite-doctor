import { expect, test } from "vite-plus/test";
import {
  handlerRouteRules,
  pageRouteRules,
  type RouteRulesProject,
} from "../../src/core/internal/route-rules.ts";

const root = "/app";

function projectWith(manifest: object): RouteRulesProject {
  const resolvedRouteRules = { "/fr/**": { cache: { maxAge: 60 } } };
  return {
    root,
    nuxt: { manifest: { hasManifest: true, isCurrent: true, resolvedRouteRules, ...manifest } },
  } as unknown as RouteRulesProject; // only the fields route rules read
}

/** Counts how often the entries' files are read, across every lookup. */
function counted<T extends { file: string }>(entries: T[]) {
  let reads = 0;
  const watched = entries.map((entry) =>
    Object.defineProperty({ ...entry }, "file", { get: () => (reads++, entry.file) }),
  );
  return { entries: watched, reads: () => reads };
}

test("finds each page's localized routes without reading the page list again", () => {
  const files = Array.from({ length: 50 }, (_, i) => `app/pages/p${i}.vue`);
  const pages = counted(
    ["", "/fr", "/fr"].flatMap((locale) =>
      files.map((file, i) => ({ file, path: `${locale}/p${i}` })),
    ),
  );
  const project = projectWith({ pages: pages.entries });

  pageRouteRules(project, `${root}/${files[0]}`);
  const firstLookup = pages.reads();
  for (const [i, file] of files.entries())
    expect(pageRouteRules(project, `${root}/${file}`)).toEqual({
      state: "resolved",
      routes: [
        { route: `/p${i}`, patterns: [], rules: {} },
        { route: `/fr/p${i}`, patterns: ["/fr/**"], rules: { cache: { maxAge: 60 } } },
      ],
    });
  expect(pageRouteRules(project, `${root}/app/components/Card.vue`)).toEqual({ state: "absent" });
  expect(pages.reads()).toBe(firstLookup);
});

test("finds each handler's routes without reading the handler list again", () => {
  const handlers = counted([
    { file: "/app/server/api/a.ts", route: "/fr/a" },
    { file: "/app/server/api/b.ts", route: "/b" },
    { file: "/app/server/middleware/auth.ts", route: "/fr/auth", middleware: true },
  ]);
  const project = projectWith({ resolvedServerHandlers: handlers.entries });
  const routes = (file: string) => {
    const fact = handlerRouteRules(project, file);
    return fact.state === "resolved" ? fact.routes.map(({ route }) => route) : fact.state;
  };

  expect(routes("/app/server/api/a.ts")).toEqual(["/fr/a"]);
  const firstLookup = handlers.reads();
  expect(routes("/app/server/api/b.ts")).toEqual(["/b"]);
  expect(routes("/app/server/middleware/auth.ts")).toBe("absent");
  expect(handlers.reads()).toBe(firstLookup);
});
