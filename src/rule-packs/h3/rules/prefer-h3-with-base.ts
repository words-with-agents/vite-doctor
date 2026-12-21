import { deprecatedExportVisitor } from "./_migration-helpers.js";
import { createRule, h3V2Applicability, isH3HandlerFile, report } from "./shared.js";

export const preferH3WithBase = createRule({
  meta: {
    id: "h3/migration/prefer-with-base",
    title: "Replace H3 v2 useBase",
    description:
      "Flags an import of useBase from h3 in an H3 v2 project (or a read of it through an h3 namespace import). Doctor reports the import, not each call.",
    why: "H3 v2 documents withBase() as the handler wrapper for mounting an application under a path prefix, while useBase() remains a legacy alias.",
    recommendedReplacement:
      "Import withBase and replace useBase(base, handler) with withBase(base, handler).",
    category: "migration",
    severity: "warn",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://h3.dev/migration",
    requires: { script: true },
    applicability: h3V2Applicability(),
  },
  create(ctx) {
    if (!isH3HandlerFile(ctx)) return;
    return deprecatedExportVisitor(ctx, "useBase", (node) =>
      report(
        ctx,
        node,
        "h3/migration/prefer-with-base",
        "H3 v2 renamed useBase() to withBase().",
        "Import withBase and replace useBase(base, handler) with withBase(base, handler).",
      ),
    );
  },
});
