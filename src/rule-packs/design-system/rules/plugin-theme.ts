import { dirname, resolve } from "pathe";
import { parse as parseCss } from "postcss";
import type { ProjectInfo, RuleContext } from "../../../core/index.js";

const byProject = new WeakMap<ProjectInfo, Map<string, ReadonlySet<string>>>();

/**
 * The colors a theme stylesheet declares inside `@plugin` blocks, such as daisyUI's
 * `@plugin "daisyui/theme" { --color-primary: ... }`. Tailwind v4 passes the block to the plugin,
 * which registers each `--color-*` as a theme color, while @shadcn/lint reads `@theme` only.
 */
export function pluginThemeColors(ctx: RuleContext, themeFile: string): ReadonlySet<string> {
  let cached = byProject.get(ctx.project);
  if (!cached) byProject.set(ctx.project, (cached = new Map()));
  const known = cached.get(themeFile);
  if (known) return known;
  const colors = new Set<string>();
  const visited = new Set<string>();
  const visit = (file: string) => {
    if (visited.has(file)) return;
    visited.add(file);
    const text = ctx.fs.readText(file);
    if (text === undefined) return;
    let css;
    try {
      css = parseCss(text);
    } catch {
      return;
    }
    css.walkAtRules("plugin", (rule) => {
      rule.walkDecls(/^--color-[\w-]+$/, (decl) => {
        colors.add(decl.prop.slice(8));
      });
    });
    css.walkAtRules("import", (rule) => {
      const entry = /^(?:url\(\s*)?["']?(\.{1,2}\/[^"')\s]+)/.exec(rule.params)?.[1];
      if (entry) visit(resolve(dirname(file), entry));
    });
  };
  visit(themeFile);
  cached.set(themeFile, colors);
  return colors;
}
