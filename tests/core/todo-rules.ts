import { dirname, join } from "pathe";
import { allDiagnostics, createRule } from "../../src/core/index.ts";

/** Reports imports of files that contain TODO, so a changed file depends on unchanged ones. */
export const importsTodo = createRule({
  meta: {
    id: "fixture/imports-todo",
    title: "Imports a TODO",
    category: "fixture",
    severity: "warn",
  },
  create(ctx) {
    for (const match of ctx.file.text.matchAll(/from "(\.\/[\w-]+)"/g)) {
      const target = join(dirname(ctx.file.path), `${match[1]}.ts`);
      if (!ctx.fs.readText(target)?.includes("TODO")) continue;
      ctx.report(
        allDiagnostics.DOC9999({
          why: `Imports ${match[1]}, which has a TODO.`,
          fix: "Finish it.",
        }),
        { range: ctx.range(match.index, match.index + match[0].length) },
      );
    }
  },
});

/**
 * Declared project-scoped: reports on the TODO in each imported file, with the import as a
 * related location, so a changed file can receive a Diagnostic from an unchanged importer.
 */
export const todoImportedBy = createRule({
  meta: {
    id: "fixture/todo-imported-by",
    title: "TODO in an imported file",
    category: "fixture",
    severity: "info",
    reportScope: "project",
  },
  create(ctx) {
    for (const match of ctx.file.text.matchAll(/from "(\.\/[\w-]+)"/g)) {
      const target = join(dirname(ctx.file.path), `${match[1]}.ts`);
      const text = ctx.fs.readText(target);
      const offset = text?.indexOf("TODO") ?? -1;
      if (offset === -1) continue;
      ctx.report(
        allDiagnostics.DOC9999({
          why: `TODO imported by ${ctx.file.relativePath}.`,
          fix: "Finish it.",
        }),
        {
          file: target,
          range: ctx.helpers.rangeFromOffsets(target, text!, offset, offset + 4),
          related: [
            {
              file: ctx.file.path,
              range: ctx.range(match.index, match.index + match[0].length),
              message: "Imported here",
            },
          ],
        },
      );
    }
  },
});
