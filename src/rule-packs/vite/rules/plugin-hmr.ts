import { parentOf } from "../../../core/ast.js";
import { createRule } from "../../../core/index.js";
import { diagnostics } from "../../../diagnostics.js";
import { undisposedResource } from "./plugin-hmr/disposal.js";
import {
  hasUnknownKey,
  hookFunction,
  isHook,
  isPluginObject,
  isPropertyNamed,
  isSpreadFragment,
  isTransformProperty,
  pluginSource,
  scriptProgram,
  stripCommentsAndStrings,
} from "./plugin-hmr/plugin-objects.js";
import { isFixturePath, isServerSidePath } from "./shared.js";

export const requirePluginName = createRule({
  meta: {
    id: "vite/plugin/require-name",
    title: "Name Vite plugins",
    category: "plugins",
    severity: "warn",
    confidence: "heuristic-medium",
    docsUrl: "https://vite.dev/guide/api-plugin.html#authoring-a-plugin",
    requires: { script: true },
  },
  create(ctx) {
    const program = scriptProgram(ctx.file.scriptAst);
    if (!program) return;
    const origin = pluginSource(ctx.file.relativePath, program);
    if (!origin) return;
    return {
      ObjectExpression(node) {
        if (!isPluginObject(node, origin, program) || isSpreadFragment(node)) return;
        // A computed key such as `[name]` may be the name, so it is no proof that one is missing.
        if (
          node.properties.some(
            (property) => isPropertyNamed(property, "name") || hasUnknownKey(property),
          )
        )
          return;
        ctx.report(
          diagnostics.VITE0015({
            why: "This Vite plugin object has no name, so Vite's errors, warnings, and debug output cannot identify it.",
            fix: "Add a name property, such as name: 'vite-plugin-<what-it-does>'.",
          }),
          {
            ruleId: "vite/plugin/require-name",
            severity: ctx.severity,
            category: "plugins",
            file: ctx.file.path,
            range: ctx.range(node),
          },
        );
      },
    };
  },
});

export const preferTransformFilter = createRule({
  meta: {
    id: "vite/plugin/prefer-transform-filter",
    title: "Filter broad Vite plugin transforms",
    category: "plugins",
    severity: "info",
    confidence: "heuristic-medium",
    docsUrl: "https://vite.dev/guide/api-plugin.html#hook-filters",
    requires: { script: true },
  },
  create(ctx) {
    const program = scriptProgram(ctx.file.scriptAst);
    if (!program) return;
    const origin = pluginSource(ctx.file.relativePath, program);
    if (!origin) return;
    return {
      Property(node) {
        if (!isTransformProperty(node)) return;
        if (
          origin !== "path" &&
          (!isHook(node.value, program) || !isPluginObject(parentOf(node), origin, program))
        )
          return;
        const hook = hookFunction(node.value, program);
        const source = ctx.file.text.slice(node.start, node.end);
        if ((hook && hook.params.length >= 2) || /\bfilter\s*:/.test(source)) return;
        ctx.report(
          diagnostics.VITE0014({
            why: "This transform hook takes no id parameter and has no filter, so Vite runs it on every module.",
            fix: "Add filter: { id: ... } to the hook, or take id as the second parameter and return early for files the plugin does not transform.",
          }),
          {
            ruleId: "vite/plugin/prefer-transform-filter",
            severity: ctx.severity,
            category: "plugins",
            file: ctx.file.path,
            range: ctx.range(node),
          },
        );
      },
    };
  },
});

export const requireDisposeForSideEffects = createRule({
  meta: {
    id: "vite/hmr/require-dispose-for-side-effects",
    title: "Dispose HMR side effects",
    category: "hmr",
    severity: "warn",
    confidence: "heuristic-medium",
    docsUrl: "https://vite.dev/guide/api-hmr.html#hot-dispose-cb",
    requires: { script: true },
  },
  create(ctx) {
    return {
      Program(node) {
        if (isServerSidePath(ctx.file.relativePath) || isFixturePath(ctx.file.relativePath)) return;
        const text = stripCommentsAndStrings(ctx.file.text);
        if (!/import\.meta\.hot\.accept\s*\(/.test(text)) return;
        const hasDispose = /import\.meta\.hot(?:\?\.|\.)dispose(?:\?\.)?\s*\(/.test(text);
        const undisposed = hasDispose ? undisposedResource(node) : null;
        if (hasDispose && !undisposed) return;
        if (
          !undisposed &&
          !/(addEventListener|setInterval|setTimeout|new\s+WebSocket|EventSource\s*\(|\.subscribe\s*\()/.test(
            text,
          )
        )
          return;
        ctx.report(
          diagnostics.VITE0013({
            why: undisposed
              ? `This HMR-accepting module does not dispose its ${undisposed} resource.`
              : "This module accepts its own HMR updates and its source contains a timer, listener, socket, or subscription call, but it has no import.meta.hot.dispose() handler. Doctor matched the call by name and did not check that it runs at module scope.",
            fix: "Clean up listeners, timers, and sockets in import.meta.hot.dispose().",
          }),
          {
            ruleId: "vite/hmr/require-dispose-for-side-effects",
            severity: ctx.severity,
            category: "hmr",
            file: ctx.file.path,
            range: ctx.range(node),
          },
        );
      },
    };
  },
});
