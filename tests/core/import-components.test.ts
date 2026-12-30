import { expect, test } from "vite-plus/test";
import { computeSccs } from "../../src/core/internal/import-graph.ts";

/** Tarjan's algorithm as its definition reads, one call per file. */
function recursiveComponents(nodes: readonly number[], successorsOf: (node: number) => number[]) {
  let index = 0;
  const stack: number[] = [];
  const indices = new Map<number, number>();
  const lowlinks = new Map<number, number>();
  const components: number[][] = [];
  const visit = (node: number) => {
    indices.set(node, index);
    lowlinks.set(node, index++);
    stack.push(node);
    for (const next of successorsOf(node)) {
      if (!indices.has(next)) {
        visit(next);
        lowlinks.set(node, Math.min(lowlinks.get(node)!, lowlinks.get(next)!));
      } else if (stack.includes(next)) {
        lowlinks.set(node, Math.min(lowlinks.get(node)!, indices.get(next)!));
      }
    }
    if (lowlinks.get(node) === indices.get(node)) {
      components.push(stack.splice(stack.indexOf(node)).reverse());
    }
  };
  for (const node of nodes) if (!indices.has(node)) visit(node);
  return components;
}

test("groups an import chain of 10,000 files", () => {
  const files = Array.from({ length: 10_000 }, (_, id) => id);
  const chain = computeSccs(files, (file) => (file + 1 < files.length ? [file + 1] : []));
  expect(chain).toEqual(files.toReversed().map((file) => [file]));
  const ring = computeSccs(files, (file) => [(file + 1) % files.length]);
  expect(ring).toEqual([files.toReversed()]);
});

test("returns the groups a recursive search returns, in the same order", () => {
  for (let seed = 1; seed <= 500; seed++) {
    let state = seed;
    const next = (below: number) => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      return (state >>> 8) % below;
    };
    const size = 1 + next(12);
    const nodes = Array.from({ length: size }, (_, id) => id);
    const successors = nodes.map(() => Array.from({ length: next(4) }, () => next(size)));
    expect(
      computeSccs(nodes, (node) => successors[node]),
      `seed ${seed}`,
    ).toEqual(recursiveComponents(nodes, (node) => successors[node]));
  }
});
