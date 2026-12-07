import { deprecatedExportVisitor } from "./_migration-helpers.js";
import { createRule, isH3HandlerFile, report } from "./shared.js";

export const preferH3RedirectResponse = createRule({
  meta: {
    id: "h3/migration/prefer-redirect-response",
    title: "Return H3 v2 redirect responses",
    description:
      "Flags an import of sendRedirect from h3 in an H3 v2 project (or a read of it through an h3 namespace import). Doctor reports the import, once per file, not each call.",
    why: "In H3 v2 a handler redirects by returning a response. sendRedirect(event, location) still works but is a compatibility wrapper around redirect(location) and exists only for v1 code.",
    recommendedReplacement:
      "Import redirect instead and return redirect(location, status) from the handler.",
    category: "migration",
    severity: "warn",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://h3.dev/migration",
    requires: { script: true },
    applicability: {
      runtimes: { h3: ">=2.0.0-0" },
      includePrerelease: true,
    },
  },
  create(ctx) {
    if (!isH3HandlerFile(ctx)) return;
    return deprecatedExportVisitor(ctx, "sendRedirect", (node) =>
      report(
        ctx,
        node,
        "h3/migration/prefer-redirect-response",
        "warn",
        "migration",
        "sendRedirect(event, ...) is an H3 v2 compatibility utility.",
        "Import redirect and return redirect(location, status) from the handler.",
      ),
    );
  },
});
