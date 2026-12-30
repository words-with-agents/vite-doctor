import { resolve } from "pathe";
import type {
  FileFacts,
  ImportCycle,
  ImportGraph,
  ImportGraphEdge,
  ResolvedImportGraphEdge,
} from "../primitives.js";

export function buildImportGraph(
  root: string,
  facts: readonly FileFacts[],
  resolveImport: (from: FileFacts, specifier: string) => number | undefined,
  autoImports: readonly ImportGraphEdge[] = [],
  restrictedSourceSelection = false,
  resolveManifestAlias?: (from: FileFacts, specifier: string) => number | undefined,
): ImportGraph {
  const pathsById = new Map(facts.map((fact) => [fact.fileId, fact.path]));
  const edges: ImportGraphEdge[] = [];
  const importsByFile = new Map<string, ImportGraphEdge[]>();
  const importersByFile = new Map<string, ImportGraphEdge[]>();

  for (const fact of facts) {
    const declarations: Omit<ImportGraphEdge, "from" | "to">[] = [];
    for (const item of fact.imports) {
      declarations.push({
        specifier: item.source,
        kind: "import",
        typeOnly: item.kind === "type",
        ...(item.inlineTypeOnly && { inlineTypeOnly: true }),
        range: item.range,
      });
    }
    for (const item of fact.reExports) {
      declarations.push({
        specifier: item.source,
        kind: "re-export",
        typeOnly: item.typeOnly,
        ...(item.inlineTypeOnly && { inlineTypeOnly: true }),
        range: item.range,
      });
    }
    for (const item of fact.dynamicImports) {
      if (item.source === null) continue;
      declarations.push({
        specifier: item.source,
        kind: "dynamic-import",
        typeOnly: false,
        range: item.range,
      });
    }
    declarations.sort(
      (left, right) => (left.range?.start ?? Infinity) - (right.range?.start ?? Infinity),
    );
    for (const declaration of declarations) {
      const target = resolveImport(fact, declaration.specifier);
      const to = target === undefined ? undefined : pathsById.get(target);
      const alias = resolveManifestAlias?.(fact, declaration.specifier);
      const manifestAliasTarget = alias === undefined ? undefined : pathsById.get(alias);
      const edge: ImportGraphEdge = {
        from: fact.path,
        ...(to ? { to } : {}),
        ...(manifestAliasTarget ? { manifestAliasTarget } : {}),
        ...declaration,
      };
      edges.push(edge);
      push(importsByFile, fact.path, edge);
      if (to) push(importersByFile, to, edge);
    }
  }

  for (const edge of autoImports) {
    edges.push(edge);
    push(importsByFile, edge.from, edge);
    if (edge.to) push(importersByFile, edge.to, edge);
  }

  const files = facts.map((fact) => fact.path);
  return {
    files,
    restrictedSourceSelection,
    edges,
    importsOf: (file) => importsByFile.get(resolve(root, file)) ?? [],
    importersOf: (file) => importersByFile.get(resolve(root, file)) ?? [],
    cycles: bundleImportCycles(files, edges),
  };
}

/** Whether the edge makes its target evaluate before the importing module. */
export function isRuntimeImportEdge(edge: ImportGraphEdge): boolean {
  return !edge.typeOnly && edge.kind !== "dynamic-import";
}

export function importBundleViews<Edge extends Pick<ImportGraphEdge, "autoImportBundle">>(
  edges: readonly Edge[],
) {
  const bundles = new Set<NonNullable<Edge["autoImportBundle"]>>();
  for (const edge of edges) if (edge.autoImportBundle) bundles.add(edge.autoImportBundle);
  if (bundles.size < 2) return [{ edges, bundle: bundles.values().next().value }];
  return (["nuxt", "nitro"] as const).map((bundle) => ({
    edges: edges.filter((edge) => !edge.autoImportBundle || edge.autoImportBundle === bundle),
    bundle,
  }));
}

function bundleImportCycles(files: readonly string[], edges: readonly ImportGraphEdge[]) {
  const cycles = new Map<string, ImportCycle>();
  for (const { edges: view, bundle } of importBundleViews(edges)) {
    for (const { cycle, injected } of findImportCycles(files, view)) {
      const key = JSON.stringify([cycle.files, injected]);
      const previous = cycles.get(key);
      if (previous) cycles.set(key, { files: previous.files, path: previous.path });
      else cycles.set(key, bundle ? { ...cycle, autoImportBundle: bundle } : cycle);
    }
  }
  return [...cycles.values()].sort((left, right) =>
    left.files[0] < right.files[0] ? -1 : left.files[0] === right.files[0] ? 0 : 1,
  );
}

function findImportCycles(files: readonly string[], edges: readonly ImportGraphEdge[]) {
  const successors = new Map<string, ResolvedImportGraphEdge[]>();
  for (const edge of edges) {
    if (!isResolvedEdge(edge) || edge.to === edge.from || !isRuntimeImportEdge(edge)) continue;
    push(successors, edge.from, edge);
  }
  const components = computeSccs(files, (file) =>
    (successors.get(file) ?? []).map((edge) => edge.to),
  );
  const cycles = [];
  for (const component of components) {
    if (component.length < 2) continue;
    const members = [...component].sort();
    const group = new Set(members);
    const injected = members.flatMap((member) =>
      (successors.get(member) ?? [])
        .filter((edge) => edge.kind === "auto-import" && group.has(edge.to))
        .map(({ to, specifier, range }) => JSON.stringify([to, specifier, range]))
        .sort()
        .map((edge) => [member, edge]),
    );
    cycles.push({ cycle: { files: members, path: shortestLoop(members, successors) }, injected });
  }
  return cycles;
}

/**
 * The shortest loop in a strongly connected group through any of `starts`, beginning at the earliest
 * such file in `members` order. `members` is the whole group.
 *
 * Searching from every file is quadratic in groups joined by a barrel. Instead this measures every
 * loop through the busiest file at once, removes that file and whatever no longer lies on a loop,
 * and repeats: without the barrel, usually nothing is left.
 */
export function shortestLoop(
  members: readonly string[],
  successors: ReadonlyMap<string, ResolvedImportGraphEdge[]>,
  starts: ReadonlySet<string> = new Set(members),
): ResolvedImportGraphEdge[] {
  const ids = new Map(members.map((file, id) => [file, id]));
  const imports = members.map((file) => {
    const targets = new Set<number>();
    for (const { to } of successors.get(file) ?? []) {
      const target = ids.get(to);
      if (target !== undefined) targets.add(target);
    }
    return targets;
  });
  const importers = members.map(() => new Set<number>());
  for (const [id, targets] of imports.entries())
    for (const target of targets) importers[target].add(id);

  const isStart = members.map((file) => starts.has(file));
  let first = isStart.findIndex(
    (start, id) => start && [...imports[id]].some((target) => imports[target].has(id)),
  );
  if (first < 0) {
    let shortest = Infinity;
    const weight = members.map((_, id) => imports[id].size * importers[id].size);
    const byWeight = members.map((_, id) => id).sort((a, b) => weight[b] - weight[a]);
    for (const hub of byWeight) {
      if (!imports[hub].size) continue;
      const ahead = distances(hub, imports, shortest);
      const behind = distances(hub, importers, shortest);
      let throughHub = Infinity;
      const consider = (id: number, length: number) => {
        if (!isStart[id] || length > shortest || (length === shortest && id >= first)) return;
        shortest = length;
        first = id;
      };
      for (const [id, distance] of ahead) {
        const back = behind.get(id);
        if (id === hub || back === undefined) continue;
        throughHub = Math.min(throughHub, distance + back);
        consider(id, distance + back);
      }
      consider(hub, throughHub);
      detach(hub, imports, importers);
    }
  }
  return first < 0 ? [] : shortestLoopThrough(members[first], ids, successors);
}

/** Steps from `start` to each file fewer than `limit` steps away. */
function distances(start: number, next: readonly ReadonlySet<number>[], limit: number) {
  const found = new Map([[start, 0]]);
  for (const [id, distance] of found) {
    if (distance + 1 >= limit) break;
    for (const target of next[id]) if (!found.has(target)) found.set(target, distance + 1);
  }
  return found;
}

/** Removes a file, then every file left without an import or an importer, as no loop holds it. */
function detach(file: number, imports: Set<number>[], importers: Set<number>[]): void {
  const pending = [file];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const target of imports[id]) {
      importers[target].delete(id);
      if (!importers[target].size) pending.push(target);
    }
    for (const source of importers[id]) {
      imports[source].delete(id);
      if (!imports[source].size) pending.push(source);
    }
    imports[id].clear();
    importers[id].clear();
  }
}

/** A shortest loop through `start`. The group is strongly connected, so there always is one. */
function shortestLoopThrough(
  start: string,
  inGroup: ReadonlyMap<string, number>,
  successors: ReadonlyMap<string, ResolvedImportGraphEdge[]>,
): ResolvedImportGraphEdge[] {
  const via = new Map<string, ResolvedImportGraphEdge>();
  const queue = [start];
  for (const file of queue) {
    for (const edge of successors.get(file) ?? []) {
      const target = edge.to;
      if (!inGroup.has(target)) continue;
      if (target === start) {
        const loop = [edge];
        for (let at = file; at !== start;) {
          const previous = via.get(at)!; // each file reached after `start` has its edge in `via`
          loop.push(previous);
          at = previous.from;
        }
        return loop.reverse();
      }
      if (via.has(target)) continue;
      via.set(target, edge);
      queue.push(target);
    }
  }
  return [];
}

/** Whether the edge's specifier resolved to a file in the Doctor Run. */
export function isResolvedEdge(edge: ImportGraphEdge): edge is ResolvedImportGraphEdge {
  return Boolean(edge.to);
}

/** Tarjan's strongly connected components, in the order they complete. */
export function computeSccs<T>(nodes: Iterable<T>, successorsOf: (node: T) => Iterable<T>): T[][] {
  let index = 0;
  const stack: T[] = [];
  const onStack = new Set<T>();
  const indices = new Map<T, number>();
  const lowlinks = new Map<T, number>();
  const components: T[][] = [];
  // An explicit call stack: recursing once per file overflows on an import chain of a few thousand files.
  const frames: { node: T; successors: Iterator<T> }[] = [];
  const enter = (node: T) => {
    indices.set(node, index);
    lowlinks.set(node, index);
    index++;
    stack.push(node);
    onStack.add(node);
    frames.push({ node, successors: successorsOf(node)[Symbol.iterator]() });
  };
  for (const root of nodes) {
    if (indices.has(root)) continue;
    enter(root);
    for (let frame = frames.at(-1); frame; frame = frames.at(-1)) {
      const { node } = frame;
      const step = frame.successors.next();
      if (!step.done) {
        if (!indices.has(step.value)) enter(step.value);
        else if (onStack.has(step.value)) {
          // `step.value` was entered, so it has an index, and so does `node`'s lowlink.
          lowlinks.set(node, Math.min(lowlinks.get(node)!, indices.get(step.value)!));
        }
        continue;
      }
      frames.pop();
      if (lowlinks.get(node) === indices.get(node)) {
        const component: T[] = [];
        let next: T | undefined;
        do {
          next = stack.pop();
          if (next === undefined) break;
          onStack.delete(next);
          component.push(next);
        } while (next !== node);
        components.push(component);
      }
      const caller = frames.at(-1);
      // `enter` set both lowlinks.
      if (caller) {
        lowlinks.set(caller.node, Math.min(lowlinks.get(caller.node)!, lowlinks.get(node)!));
      }
    }
  }
  return components;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
