import { relative } from "pathe";
import {
  createRule,
  type RuleContext,
  type SourceRange,
  type WorkspacePackage,
} from "../../../core/index.js";
import { projectWorkspacePackages } from "../../../core/internal/applicability.js";
import { owningWorkspacePackage } from "../../../core/internal/workspace-packages.js";
import { diagnostics } from "../diagnostics.js";
import { collectStoreModules, findStoreDefinitions, type StoreDefinition } from "./shared.js";

interface LocatedStoreDefinition extends StoreDefinition {
  file: string;
  displayPath: string;
  range: SourceRange;
  /** Workspace packages that can load the definition: its own and every one depending on it. */
  loaders: ReadonlySet<string>;
}

export const uniqueStoreId = createRule({
  meta: {
    id: "pinia/stores/unique-store-id",
    title: "Give every Pinia store a unique id",
    description:
      "Report possible collisions between literal store ids within the workspace packages that can load both stores.",
    why: "Pinia keys every store instance by its id. The first useStore() call for an id creates the store and caches it in the Pinia instance; every later useStore() call on that Pinia instance with the same id returns that cached instance without running its own setup or options. If both definitions use that instance, the second definition is silently ignored, so callers receive the first store's state, getters, and actions.",
    recommendedReplacement:
      "Give each defineStore() call its own id. If both definitions describe the same store, delete one and import the remaining composable everywhere.",
    examples: [
      {
        title: "Use one id per store",
        language: "ts",
        invalid:
          "// stores/cart.ts\nexport const useCartStore = defineStore('cart', () => { /* ... */ })\n\n// stores/checkout.ts\nexport const useCheckoutStore = defineStore('cart', () => { /* ... */ })",
        valid:
          "// stores/cart.ts\nexport const useCartStore = defineStore('cart', () => { /* ... */ })\n\n// stores/checkout.ts\nexport const useCheckoutStore = defineStore('checkout', () => { /* ... */ })",
      },
    ],
    category: "stores",
    severity: "error",
    confidence: "heuristic-medium",
    fixable: false,
    diagnosticCodes: ["PINIA0001"],
    docsUrl: "https://pinia.vuejs.org/core-concepts/#Defining-a-Store",
    execution: "workspace",
    cacheScope: "none",
    requires: { crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["ast"],
    cost: "medium",
  },
  create(ctx) {
    return {
      async onWorkspaceEnd() {
        const groups = new Map<string, LocatedStoreDefinition[]>();
        for (const definition of await collectProjectStoreDefinitions(ctx)) {
          const key = definition.id;
          groups.set(key, [...(groups.get(key) ?? []), definition]);
        }
        for (const group of groups.values()) {
          if (group.length < 2) continue;
          for (const definition of group) {
            const others = group.filter(
              (other) => other !== definition && sharedLoader(definition, other),
            );
            if (!others.length) continue;
            const loader = sharedLoader(definition, others[0]);
            const scope = loader === "." ? "" : ` Workspace package ${loader} loads both.`;
            const locations = others.map(
              (other) => `${other.displayPath}:${other.range.line}:${other.range.column}`,
            );
            ctx.report(
              diagnostics.PINIA0001({
                why: `Store id "${definition.id}" is also defined at ${locations.join(", ")}.${scope} If these definitions share a Pinia instance, whichever useStore() runs first wins and the other definition never runs. Doctor does not establish which Pinia instance each definition uses.`,
                fix: `Give this store a unique id, or delete the duplicate definition and import a single composable for store "${definition.id}".`,
                sources: [
                  `${definition.displayPath}:${definition.range.line}:${definition.range.column}`,
                  ...locations,
                ],
              }),
              {
                ruleId: "pinia/stores/unique-store-id",
                severity: ctx.severity,
                category: "stores",
                file: definition.file,
                range: definition.range,
                confidence: "heuristic-medium",
                related: others.map((other) => ({
                  file: other.file,
                  range: other.range,
                  message: `Also defines Pinia store "${other.id}"`,
                })),
                evidence: [
                  {
                    kind: "ast",
                    file: definition.file,
                    range: definition.range,
                    summary: `defineStore() registers literal id "${definition.id}".`,
                  },
                  ...others.map((other) => ({
                    kind: "ast" as const,
                    file: other.file,
                    range: other.range,
                    summary: `defineStore() registers the same literal id "${other.id}".`,
                  })),
                ],
              },
            );
          }
        }
      },
    };
  },
});

async function collectProjectStoreDefinitions(ctx: RuleContext): Promise<LocatedStoreDefinition[]> {
  const packages = projectWorkspacePackages(ctx.project);
  const loaders = workspaceLoaders(packages);
  const definitions: LocatedStoreDefinition[] = [];
  for (const { file, displayPath, text, program } of await collectStoreModules(ctx)) {
    const owner = owningWorkspacePackage(packages, relative(ctx.project.root, file));
    for (const definition of findStoreDefinitions(program, text)) {
      definitions.push({
        ...definition,
        file,
        displayPath,
        range: ctx.helpers.rangeFromOffsets(file, text, definition.idStart, definition.idEnd),
        loaders: loaders.get(owner) ?? new Set(),
      });
    }
  }
  return definitions;
}

/** A workspace package that can load both definitions, preferring the one that owns `a`. */
function sharedLoader(a: LocatedStoreDefinition, b: LocatedStoreDefinition): string | undefined {
  for (const root of a.loaders) if (b.loaders.has(root)) return root;
  return undefined;
}

/**
 * For each workspace package root, the packages that can load its code: the package itself and
 * every workspace package that depends on it, directly or through other workspace packages. Two
 * apps that never depend on each other each get their own Pinia instance.
 */
function workspaceLoaders(packages: readonly WorkspacePackage[]): Map<string, Set<string>> {
  const roots = new Map(packages.flatMap((item) => (item.name ? [[item.name, item.root]] : [])));
  const dependents = new Map<string, string[]>();
  for (const item of packages)
    for (const name of Object.keys(item.packages)) {
      const dependency = roots.get(name);
      if (dependency && dependency !== item.root)
        dependents.set(dependency, [...(dependents.get(dependency) ?? []), item.root]);
    }
  return new Map(
    packages.map((item) => {
      const loaders = new Set([item.root]);
      for (const root of loaders)
        for (const dependent of dependents.get(root) ?? []) loaders.add(dependent);
      return [item.root, loaders];
    }),
  );
}
