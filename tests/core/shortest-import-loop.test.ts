import { expect, test } from "vite-plus/test";
import { computeSccs, shortestLoop } from "../../src/core/internal/import-graph.ts";
import type { ResolvedImportGraphEdge } from "../../src/core/primitives.ts";

type Graph = Map<string, ResolvedImportGraphEdge[]>;

function graphOf(edges: readonly (readonly [string, string])[]): Graph {
  const graph: Graph = new Map();
  for (const [index, [from, to]] of edges.entries()) {
    const edge = {
      from,
      to,
      specifier: `./${to}#${index}`,
      kind: "import",
      typeOnly: false,
    } as const;
    graph.set(from, [...(graph.get(from) ?? []), edge]);
  }
  return graph;
}

/** The definition: search breadth-first from every start and keep the first shortest loop. */
function searchEveryStart(members: readonly string[], graph: Graph, starts: ReadonlySet<string>) {
  let best: ResolvedImportGraphEdge[] = [];
  for (const start of members.filter((file) => starts.has(file))) {
    const paths = new Map<string, ResolvedImportGraphEdge[]>([[start, []]]);
    let loop: ResolvedImportGraphEdge[] | undefined;
    for (const [file, path] of paths) {
      for (const edge of graph.get(file) ?? []) {
        if (!members.includes(edge.to)) continue;
        if (edge.to === start) loop ??= [...path, edge];
        else if (!paths.has(edge.to)) paths.set(edge.to, [...path, edge]);
      }
    }
    if (loop && (!best.length || loop.length < best.length)) best = loop;
  }
  return best;
}

function random(seed: number) {
  return (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >>> 8) % below;
  };
}

test("returns the same edges as a search from every file", () => {
  const lengths = new Set<number>();
  for (let seed = 1; seed <= 3000; seed++) {
    const next = random(seed);
    const size = 2 + next(14);
    const names = Array.from(
      { length: size },
      (_, id) => `f${String((id * 7) % 97).padStart(2, "0")}`,
    );
    const pick = () => names[next(size)];
    const edges = Array.from({ length: size + next(size * 2) }, () => [pick(), pick()] as const);
    // Mostly forward edges make long loops; a hub importing many files makes barrel groups.
    if (seed % 3) edges.push(...names.map((name, id) => [name, names[(id + 1) % size]] as const));
    if (seed % 3 === 2) edges.splice(0, edges.length - size - 1);
    if (seed % 5 === 0) edges.push(...names.map((name) => [names[0], name] as const));
    const graph = graphOf(edges.filter(([from, to]) => from !== to));
    const targets = (file: string) => (graph.get(file) ?? []).map(({ to }) => to);
    for (const group of computeSccs(names, targets)) {
      if (group.length < 2) continue;
      const members = group.sort();
      const starts = new Set(members.filter(() => next(3) === 0));
      const all = new Set(members);
      const loop = shortestLoop(members, graph);
      lengths.add(loop.length);
      expect(loop, `seed ${seed}`).toEqual(searchEveryStart(members, graph, all));
      expect(shortestLoop(members, graph, starts), `seed ${seed}, some starts`).toEqual(
        searchEveryStart(members, graph, starts),
      );
    }
  }
  expect(Math.max(...lengths)).toBeGreaterThan(5);
});

test("reads each import list of a barrel group a fixed number of times", () => {
  const files = Array.from({ length: 400 }, (_, id) => `c${String(id).padStart(3, "0")}`);
  const graph = graphOf(
    files.flatMap((file) => [
      ["index", `${file}/index`] as const,
      [`${file}/index`, `${file}/view`] as const,
      [`${file}/view`, `${file}/use`] as const,
      [`${file}/use`, "index"] as const,
    ]),
  );
  let reads = 0;
  const counted = new Map(graph);
  counted.get = (file) => (reads++, graph.get(file));
  const members = [...graph.keys()].sort();
  expect(shortestLoop(members, counted).map(({ from }) => from)).toEqual([
    "c000/index",
    "c000/view",
    "c000/use",
    "index",
  ]);
  expect(reads).toBeLessThan(members.length * 3);
});
