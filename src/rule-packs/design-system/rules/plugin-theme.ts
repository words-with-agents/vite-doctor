import { dirname, extname, resolve } from "pathe";
import { parse as parseCss } from "postcss";
import {
  defaultExportOf,
  memberName,
  propertyName,
  staticString,
  TYPE_AND_PARENS,
  unwrapExpression,
  type Node,
} from "../../../core/ast.js";
import type { RuleContext } from "../../../core/index.js";
import { parseScriptResult } from "../../../core/internal/script.js";

const daisyColors =
  /^(?:base-(?:100|200|300|content)|(?:primary|secondary|accent|neutral|info|success|warning|error)(?:-content)?)$/;
const relativePath = /^\.{1,2}\//;

function quotedParam(params: string): string | undefined {
  const match = /^(?:"([^"]+)"|'([^']+)')$/.exec(params.trim());
  return match?.[1] ?? match?.[2];
}

function isDaisyPlugin(name: string | undefined): boolean {
  return name === "daisyui" || name === "daisyui/index.js";
}

function requiresDaisyPlugin(input: Node | null): boolean {
  const node = unwrapExpression(input, TYPE_AND_PARENS);
  if (node?.type !== "MemberExpression" || memberName(node, TYPE_AND_PARENS) !== "default") {
    return false;
  }
  const call = unwrapExpression(node.object, TYPE_AND_PARENS);
  return (
    call.type === "CallExpression" &&
    !call.optional &&
    call.callee.type === "Identifier" &&
    call.callee.name === "require" &&
    call.arguments.length === 1 &&
    isDaisyPlugin(staticString(call.arguments[0], TYPE_AND_PARENS))
  );
}

function configRegistersDaisyPlugin(ctx: RuleContext, file: string): boolean {
  const source = ctx.fs.readText(file);
  if (source === undefined) return false;
  const { ast, errors } = parseScriptResult(file, source);
  if (!ast || errors.length) return false;

  const bindings = new Set<string>();
  let commonJsExport: Node | undefined;
  for (const statement of ast.body) {
    if (statement.type === "ImportDeclaration" && statement.importKind !== "type") {
      if (!isDaisyPlugin(staticString(statement.source))) continue;
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportDefaultSpecifier") bindings.add(specifier.local.name);
      }
    }
    if (statement.type === "VariableDeclaration" && statement.kind === "const") {
      for (const declaration of statement.declarations) {
        if (declaration.id.type === "Identifier" && requiresDaisyPlugin(declaration.init)) {
          bindings.add(declaration.id.name);
        }
      }
    }
    if (statement.type !== "ExpressionStatement") continue;
    const assignment = statement.expression;
    if (assignment.type !== "AssignmentExpression") continue;
    const left = assignment.left;
    if (
      left.type === "MemberExpression" &&
      left.object.type === "Identifier" &&
      left.object.name === "module" &&
      memberName(left, TYPE_AND_PARENS) === "exports"
    ) {
      commonJsExport = assignment.operator === "=" ? assignment.right : undefined;
    }
  }

  const exported = unwrapExpression(defaultExportOf(ast) ?? commonJsExport, TYPE_AND_PARENS);
  if (exported?.type !== "ObjectExpression") return false;
  for (const property of exported.properties.toReversed()) {
    const name = propertyName(property, TYPE_AND_PARENS);
    if (name === undefined || property.type !== "Property") return false;
    if (name !== "plugins") continue;
    const plugins = unwrapExpression(property.value, TYPE_AND_PARENS);
    return (
      property.kind === "init" &&
      plugins.type === "ArrayExpression" &&
      plugins.elements.some((element) => {
        const plugin = unwrapExpression(element, TYPE_AND_PARENS);
        if (!plugin || plugin.type === "SpreadElement") return false;
        const entry =
          plugin.type === "CallExpression"
            ? unwrapExpression(plugin.callee, TYPE_AND_PARENS)
            : plugin;
        return (
          (entry.type === "Identifier" && bindings.has(entry.name)) || requiresDaisyPlugin(entry)
        );
      })
    );
  }
  return false;
}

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
  const configs = new Set<string>();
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
      const name = quotedParam(rule.params);
      if (isDaisyPlugin(name)) daisy.registered = true;
      if (name !== "daisyui/theme") return;
      rule.each((node) => {
        if (node.type !== "decl" || !node.prop.startsWith("--color-")) return;
        const color = node.prop.slice("--color-".length);
        if (daisyColors.test(color)) colors.add(color);
      });
    });
    css.walkAtRules("config", (rule) => {
      const entry = quotedParam(rule.params);
      if (rule.parent?.type === "root" && entry && relativePath.test(entry)) {
        configs.add(resolve(dirname(file), entry));
      }
    });
    css.walkAtRules("import", (rule) => {
      const specifier = /^(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^"'()\s]+))/.exec(rule.params);
      const entry = specifier?.[1] ?? specifier?.[2] ?? specifier?.[3];
      if (!entry || !relativePath.test(entry)) return;
      const imported = resolve(dirname(file), entry);
      if (!visit(imported) && !extname(imported)) visit(`${imported}.css`);
    });
    return true;
  };
  visit(themeFile);
  if (
    colors.size &&
    !daisy.registered &&
    ![...configs].some((file) => configRegistersDaisyPlugin(ctx, file))
  ) {
    colors.clear();
  }
  ctx.cache.set(key, colors);
  return colors;
}
