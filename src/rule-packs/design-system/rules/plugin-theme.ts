import { dirname, extname, resolve } from "pathe";
import { parse as parseCss } from "postcss";
import type { RuleContext } from "../../../core/index.js";

const daisyColors =
  /^(?:base-(?:100|200|300|content)|(?:primary|secondary|accent|neutral|info|success|warning|error)(?:-content)?)$/;

/**
 * daisyUI's main plugin registers a fixed set of color utilities. Its custom theme
 * plugin supplies CSS values for those colors, outside the @theme blocks shadcn reads.
 */
export function pluginThemeColors(ctx: RuleContext, themeFile: string): ReadonlySet<string> {
  const key = `design-system:daisy-theme-colors:${themeFile}`;
  const known = ctx.cache.get<ReadonlySet<string>>(key);
  if (known) return known;
  const colors = new Set<string>();
  const visited = new Set<string>();
  const daisy = { registered: false };
  const visit = (file: string): boolean => {
    if (visited.has(file)) return true;
    const text = ctx.fs.readText(file);
    if (text === undefined) return false;
    visited.add(file);
    let css;
    try {
      css = parseCss(text);
    } catch {
      return true;
    }
    css.walkAtRules("plugin", (rule) => {
      const plugin = /^(?:"([^"]+)"|'([^']+)')$/.exec(rule.params.trim());
      const name = plugin?.[1] ?? plugin?.[2];
      if (name === "daisyui" || name === "daisyui/index.js") daisy.registered = true;
      if (name !== "daisyui/theme") return;
      rule.each((node) => {
        if (node.type !== "decl" || !node.prop.startsWith("--color-")) return;
        const color = node.prop.slice("--color-".length);
        if (daisyColors.test(color)) colors.add(color);
      });
    });
    css.walkAtRules("import", (rule) => {
      const specifier = /^(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^"'()\s]+))/.exec(rule.params);
      const entry = specifier?.[1] ?? specifier?.[2] ?? specifier?.[3];
      if (!entry || !/^\.{1,2}\//.test(entry)) return;
      const imported = resolve(dirname(file), entry);
      if (!visit(imported) && !extname(imported)) visit(`${imported}.css`);
    });
    return true;
  };
  visit(themeFile);
  if (!daisy.registered) colors.clear();
  ctx.cache.set(key, colors);
  return colors;
}
