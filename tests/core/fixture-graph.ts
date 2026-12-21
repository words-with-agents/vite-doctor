import { createRule, type RuleContext } from "../../src/extension.ts";

function captureGraph<T>(id: string, title: string, read: (ctx: RuleContext) => Promise<T>) {
  let captured: T | undefined;
  const rule = createRule({
    meta: {
      id,
      title,
      category: "architecture",
      severity: "info",
      execution: "workspace",
      cacheScope: "none",
    },
    create(ctx) {
      return {
        async onWorkspaceEnd() {
          captured = await read(ctx);
        },
      };
    },
  });
  return {
    rule,
    graph: () => {
      if (!captured) throw new Error("The capture Rule did not run.");
      return captured;
    },
  };
}

export function captureComponentUsage(id = "test/component-usage") {
  return captureGraph(id, "Capture component usage", (ctx) => ctx.inventory.componentUsage());
}

export function captureImportGraph() {
  return captureGraph("test/import-graph", "Capture the import graph", (ctx) =>
    ctx.inventory.importGraph(),
  );
}
