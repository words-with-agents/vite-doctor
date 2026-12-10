import { dirname, extname, resolve } from "pathe";
import { parse as parseCss } from "postcss";
import selectorParser from "postcss-selector-parser";
import type { RuleContext } from "../../../core/index.js";
import { parseRgb, tailwindPaletteColor } from "./paint.js";
import { plainUtility } from "./tailwind.js";

// daisyUI adds its own theme colors and component classes; a `--color-*` its theme block sets is
// read below like any other non-root declaration.
const paletteNeutralPlugins = new Set(["daisyui", "daisyui/index.js", "daisyui/theme"]);

interface PaletteTheme {
  overrides: Map<string, string | null>;
  customUtilities: Set<string>;
}

export function projectPaletteColor(
  ctx: RuleContext,
  themeFile: string,
  utility: string,
  name: string,
) {
  const stock = tailwindPaletteColor(name);
  if (!stock) return undefined;
  const key = `design-system:palette-theme:${themeFile}`;
  let theme = ctx.cache.get<PaletteTheme | null>(key);
  if (theme === undefined) {
    theme = readPaletteTheme(ctx, themeFile);
    ctx.cache.set(key, theme);
  }
  if (!theme) return undefined;
  for (const custom of theme.customUtilities) {
    if (custom === utility || (custom.endsWith("*") && utility.startsWith(custom.slice(0, -1))))
      return undefined;
  }
  const property = `--color-${name}`;
  if (theme.overrides.has("--*") || theme.overrides.has("--color-*")) return undefined;
  if (theme.overrides.has(`--specialized-${name}`)) return undefined;
  const override = theme.overrides.get(property);
  if (override === undefined) return { rgb: stock, tolerance: 4 };
  const rgb = override && parseRgb(override);
  return rgb ? { rgb, tolerance: 0.0001, text: override } : undefined;
}

function readPaletteTheme(ctx: RuleContext, themeFile: string): PaletteTheme | null {
  const overrides = new Map<string, string | null>();
  const customUtilities = new Set<string>();
  const visited = new Set<string>();
  const evidence = { palette: false, utilities: false, complete: true };
  const visit = (file: string): boolean => {
    const path = ctx.fs.realpath(file) ?? file;
    if (visited.has(path)) return true;
    const text = ctx.fs.readText(file);
    if (text === undefined) return false;
    visited.add(path);
    try {
      const css = parseCss(text);
      css.walkAtRules((rule) => {
        if (rule.name === "config") evidence.complete = false;
        if (rule.name === "plugin" && !paletteNeutralPlugins.has(unquote(rule.params)))
          evidence.complete = false;
        if (rule.name === "utility") customUtilities.add(rule.params);
        if (rule.name === "property" && rule.params.startsWith("--color-")) {
          overrides.set(rule.params, null);
        }
        if (rule.name !== "import") return;
        const match =
          /^(?:"([^"]+)"|'([^']+)')(?:\s+(?:layer\([\w.-]+\)|source\((?:none|"[^"]*"|'[^']*')\)))*$/.exec(
            rule.params,
          );
        const entry = match?.[1] ?? match?.[2];
        if (!entry || rule.parent?.type !== "root") {
          evidence.complete = false;
        } else if (entry === "tailwindcss") {
          evidence.palette = evidence.utilities = true;
        } else if (entry === "tailwindcss/theme.css") {
          evidence.palette = true;
        } else if (entry === "tailwindcss/utilities.css") {
          evidence.utilities = true;
        } else if (entry !== "tailwindcss/preflight.css") {
          const local = resolve(dirname(file), entry);
          if (
            !entry.startsWith(".") ||
            match?.[0].endsWith(")") ||
            !(visit(local) || (!extname(local) && visit(`${local}.css`)))
          ) {
            evidence.complete = false;
          }
        }
      });
      css.walkDecls(/^--/, (decl) => {
        const specialized = /^--(?:[\w-]+-color|text)-(\w+-\d+|black|white)$/.exec(decl.prop);
        if (specialized) overrides.set(`--specialized-${specialized[1]}`, null);
        if (!decl.prop.startsWith("--color-") && decl.prop !== "--*") return;
        const parent = decl.parent;
        const unconditional =
          parent?.parent?.type === "root" &&
          ((parent.type === "rule" && parent.selector === ":root") ||
            (parent.type === "atrule" &&
              parent.name === "theme" &&
              (!parent.params ||
                /^(?:inline|static)(?:\s+(?:inline|static))*$/.test(parent.params))));
        overrides.set(decl.prop, unconditional && !overrides.has(decl.prop) ? decl.value : null);
      });
      css.walkRules((rule) => {
        if (!rule.selector.includes(".")) return;
        selectorParser((selectors) => {
          selectors.walkClasses(({ value }) => {
            customUtilities.add(plainUtility(value));
          });
        }).astSync(rule.selector);
      });
    } catch {
      evidence.complete = false;
    }
    return true;
  };
  return visit(themeFile) && evidence.complete && evidence.palette && evidence.utilities
    ? { overrides, customUtilities }
    : null;
}

function unquote(params: string) {
  return params.trim().replace(/^(["'])(.*)\1$/, "$2");
}
