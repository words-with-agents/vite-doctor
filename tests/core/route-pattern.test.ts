import { createRouterMatcher } from "vue-router";
import { describe, expect, test } from "vite-plus/test";
import { routePathToRegExp } from "../../src/core/internal/route-pattern.ts";

function reference(path: string): RegExp {
  return createRouterMatcher([{ path, component: {} }], {}).getRoutes()[0]!.re;
}

const valid: [string, string[]][] = [
  ["", ["/", "/a"]],
  ["/", ["/", "", "/a"]],
  ["/docs", ["/docs", "/docs/", "/DOCS", "/docs/x", "/doc"]],
  ["/docs/getting-started", ["/docs/getting-started", "/docs/getting-started/"]],
  ["/docs/", ["/docs", "/docs/"]],
  ["/:id", ["/1", "/1/", "/", "/a/b"]],
  ["/users/:id/posts/:postId", ["/users/1/posts/2", "/users/1/posts", "/users/1/posts/2/3"]],
  ["/files/:name.:ext", ["/files/a.b", "/files/a.b.c", "/files/ab", "/files/.b"]],
  ["/:a-:b", ["/x-y", "/x-y-z", "/xy"]],
  ["/:id?", ["/", "/1", "/1/2"]],
  ["/:id+", ["/", "/1", "/1/2/3"]],
  ["/:id*", ["/", "/1", "/1/2/3"]],
  ["/docs/:slug*", ["/docs", "/docs/", "/docs/a", "/docs/a/b"]],
  ["/docs/:slug+", ["/docs", "/docs/a", "/docs/a/b/"]],
  ["/docs/:slug?", ["/docs", "/docs/a", "/docs/a/b"]],
  ["/a/:b?/c", ["/a/c", "/a/x/c", "/a//c"]],
  ["/:id(\\d+)", ["/12", "/ab", "/12/"]],
  ["/:id(\\d+)+", ["/1/2", "/a"]],
  ["/:lang(en|fr)/:slug", ["/en/a", "/fr/a", "/de/a", "/EN/a"]],
  ["/:id([^/]+?)", ["/a", "/a/b"]],
  ["/:pathMatch(.*)*", ["/", "/a", "/a/b/c"]],
  ["/:pathMatch(.*)", ["/", "/a/b"]],
  ["/docs/:slug(.*)*", ["/docs", "/docs/a/b"]],
  ["/:a(.+)+", ["/a/b"]],
  ["/:a(\\w)\\1", ["/aa"]],
  ["/:a(.)/x/:b", ["/a/x/b"]],
  ["/a\\:b", ["/a:b", "/ab"]],
  ["/a\\(b\\)", ["/a(b)"]],
  ["/:id(\\\\d)", ["/d"]],
  ["/a.b+c", ["/a.b+c", "/axb+c"]],
  ["/a(b)", ["/a(b)"]],
  ["/ü/:ñ", ["/ü/x", "/Ü/x"]],
  ["/日本語/:id", ["/日本語/1"]],
  ["/:id/:id", ["/1/2"]],
  ["/a/:b/", ["/a/x", "/a/x/"]],
  ["//a", ["//a", "/a"]],
  ["/:a:b", ["/xy"]],
  ["/x:a-b", ["/xq-b"]],
];

describe("routePathToRegExp", () => {
  test.each(valid)("matches vue-router for %j", (path, urls) => {
    const expected = reference(path);
    const actual = routePathToRegExp(path);
    expect(actual.source).toBe(expected.source);
    expect(actual.flags).toBe(expected.flags);
    for (const url of urls) expect(actual.exec(url)).toEqual(expected.exec(url));
  });

  test.each([
    "docs",
    "*",
    "/:id(\\d+",
    "/:id(",
    "/:id(()",
    "/:id(*)",
    "/:id+/x:a+",
    "/:a+:b",
    "/:a*:b",
    "/x:a+",
    "/:id+x",
    "/:id(+)",
  ])("throws like vue-router for %j", (path) => {
    expect(() => reference(path)).toThrow();
    expect(() => routePathToRegExp(path)).toThrow();
  });
});
