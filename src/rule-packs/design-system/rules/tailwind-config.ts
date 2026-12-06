import { join, resolve } from "pathe";
import type {
  ArrowFunctionExpression,
  Expression,
  Function,
  ObjectExpression,
  Program,
  PropertyKey,
} from "oxc-parser";
import type { ProjectInfo, RuleContext } from "../../../core/index.js";
import { parseScriptSync } from "../../../core/internal/script.js";
import { walkScriptLocal } from "../../../core/rule-authoring.js";
import { collectSelectorClasses } from "./class-evidence.js";
import { ownerRoot } from "./inventory.js";
import { baseUtility } from "./tailwind.js";

/** The classes a Tailwind v3 config adds, read without running it, and the parts Doctor could not read. */
export interface TailwindConfigClasses {
  file: string;
  classes: Set<string>;
  prefixes: string[];
  /** Parts that can add any class, such as a plugin from a package. */
  unreadPlugins: string[];
  /** Theme parts that can add values to any theme-driven utility. */
  unreadTheme: string[];
  prefix: string;
}

type ConfigFunction = Function | ArrowFunctionExpression;

const configByProject = new WeakMap<
  ProjectInfo,
  Map<string, Promise<TailwindConfigClasses | undefined>>
>();
const configNames = ["js", "cjs", "mjs", "ts", "cts", "mts"].map((ext) => `tailwind.config.${ext}`);

export function tailwindConfigClasses(
  ctx: RuleContext,
): Promise<TailwindConfigClasses | undefined> {
  const owner = ownerRoot(ctx);
  let byOwner = configByProject.get(ctx.project);
  if (!byOwner) configByProject.set(ctx.project, (byOwner = new Map()));
  let found = byOwner.get(owner);
  if (!found) byOwner.set(owner, (found = readConfig(ctx, owner)));
  return found;
}

/** Whether the config adds `token`, or the gap that hides whether it does. */
export function configClass(
  config: TailwindConfigClasses,
  token: string,
  unknownVariant: boolean,
): "known" | { gap: string } | undefined {
  const base = baseUtility(token).replace(/^!|!$/g, "");
  if (config.classes.has(base) || config.prefixes.some((prefix) => base.startsWith(prefix)))
    return "known";
  const unread = config.unreadPlugins.length
    ? config.unreadPlugins
    : config.unreadTheme.length &&
        (unknownVariant || themeUtility.test(base.replace(/^-/, "").slice(config.prefix.length)))
      ? config.unreadTheme
      : [];
  if (!unread.length) return undefined;
  return {
    gap: `Doctor reads ${config.file} without running it and could not read ${unread.join(", ")}, so it did not report classes that could come from there as unknown.`,
  };
}

// Tailwind v3 utilities whose values come from the theme, so an unread theme part can add one.
const themeUtility =
  /^(?:accent|animate|aspect|auto-(?:cols|rows)|backdrop-[a-z-]+|basis|bg|blur|border|bottom|brightness|caret|col|columns|content|contrast|cursor|decoration|delay|divide|drop-shadow|duration|ease|end|fill|flex|font|from|gap|grayscale|grid-(?:cols|rows)|grow|h|hue-rotate|indent|inset|invert|leading|left|line-clamp|list|m[xytrblse]?|max-[wh]|min-[wh]|object|opacity|order|origin|outline|p[xytrblse]?|placeholder|right|ring|rotate|row|saturate|scale|scroll-[mp][xytrblse]?|sepia|shadow|shrink|size|skew|space|start|stroke|text|to|top|tracking|transition|translate|underline-offset|via|w|will-change|z)(?:-|$)/;

async function readConfig(
  ctx: RuleContext,
  owner: string,
): Promise<TailwindConfigClasses | undefined> {
  const file = [...new Set([owner, "."])]
    .flatMap((dir) => configNames.map((name) => resolve(ctx.project.root, dir, name)))
    .find((path) => ctx.fs.stat(path)?.isFile());
  if (!file) return undefined;
  const { default: createSelectorParser } = await import("postcss-selector-parser");
  const selectors = createSelectorParser();
  const source = ctx.fs.readText(file) ?? "";
  const name = join(owner, file.slice(file.lastIndexOf("/") + 1)).replace(/^\.\//, "");
  const read: TailwindConfigClasses = {
    file: name,
    classes: new Set(),
    prefixes: [],
    unreadPlugins: [],
    unreadTheme: [],
    prefix: "",
  };
  const text = (node: { start: number; end: number }) => {
    const code = source.slice(node.start, node.end).replace(/\s+/g, " ");
    return code.length > 60 ? `${code.slice(0, 57)}...` : code;
  };
  const { program, errors } = parseScriptSync(file, source, { range: true });
  const config = errors.length ? undefined : configObject(program);
  if (!config) {
    read.unreadPlugins.push("its exported config object");
    return read;
  }
  const pluginHelper = pluginImport(program);

  const readRules = (rules: ObjectExpression, prefixed: boolean) => {
    for (const property of rules.properties) {
      const key = property.type === "Property" ? keyName(property) : undefined;
      if (property.type !== "Property" || key === undefined) {
        read.unreadPlugins.push(text(property));
        continue;
      }
      if (!key.startsWith("@")) {
        const found = new Set<string>();
        collectSelectorClasses(selectors, key, found);
        for (const name of found) read.classes.add(prefixed ? `${read.prefix}${name}` : name);
      }
      if (property.value.type === "ObjectExpression") readRules(property.value, prefixed);
    }
  };
  const readPlugin = (plugin: ConfigFunction) => {
    const param = plugin.params.at(0);
    if (!param) return;
    const methods = new Map<string, string>();
    let api: string | undefined;
    if (param.type === "Identifier") api = param.name;
    else if (param.type === "ObjectPattern") {
      for (const property of param.properties) {
        const key = property.type === "Property" ? keyName(property) : undefined;
        const local =
          property.type === "Property" && property.value.type === "Identifier"
            ? property.value.name
            : undefined;
        if (key && local) methods.set(local, key);
        else read.unreadPlugins.push(text(property));
      }
    } else read.unreadPlugins.push(text(param));
    walkScriptLocal(plugin.body, (node) => {
      if (node.type !== "CallExpression") return;
      const { callee } = node;
      const method =
        callee.type === "Identifier"
          ? methods.get(callee.name)
          : callee.type === "MemberExpression" &&
              !callee.computed &&
              callee.object.type === "Identifier" &&
              callee.object.name === api &&
              callee.property.type === "Identifier"
            ? callee.property.name
            : undefined;
      if (!method) return;
      const rules = node.arguments.at(0);
      if (/^add(?:Components|Utilities|Base)$/.test(method)) {
        const objects = rules?.type === "ArrayExpression" ? rules.elements : [rules];
        for (const object of objects) {
          if (object?.type === "ObjectExpression") readRules(object, method !== "addBase");
          else read.unreadPlugins.push(text(node));
        }
      } else if (/^match(?:Components|Utilities)$/.test(method)) {
        if (rules?.type !== "ObjectExpression") read.unreadPlugins.push(text(node));
        else
          for (const property of rules.properties) {
            const key = property.type === "Property" ? keyName(property) : undefined;
            if (key === undefined) read.unreadPlugins.push(text(property));
            else read.prefixes.push(`${read.prefix}${key}-`);
          }
      }
    });
  };
  const readTheme = (theme: ObjectExpression, path: string) => {
    for (const property of theme.properties) {
      const key = property.type === "Property" ? keyName(property) : undefined;
      if (property.type !== "Property" || key === undefined || property.kind !== "init") {
        read.unreadTheme.push(`${text(property)} in ${path}`);
        continue;
      }
      const { value } = property;
      if (key === "extend" && path === "theme") {
        if (value.type === "ObjectExpression") readTheme(value, "theme.extend");
        else read.unreadTheme.push("theme.extend");
      } else if (key === "animation") {
        if (value.type !== "ObjectExpression") {
          read.unreadTheme.push(`${path}.animation`);
          continue;
        }
        for (const animation of value.properties) {
          const name = animation.type === "Property" ? keyName(animation) : undefined;
          if (name === undefined) read.unreadTheme.push(`${text(animation)} in ${path}.animation`);
          else read.classes.add(`${read.prefix}animate${name === "DEFAULT" ? "" : `-${name}`}`);
        }
      }
    }
  };

  const properties = config.properties.flatMap((property) => {
    const key = property.type === "Property" ? keyName(property) : undefined;
    if (property.type === "Property" && key !== undefined) return [{ key, value: property.value }];
    read.unreadPlugins.push(text(property));
    return [];
  });
  const prefix = properties.find(({ key }) => key === "prefix")?.value;
  if (prefix?.type === "Literal" && typeof prefix.value === "string") read.prefix = prefix.value;
  else if (prefix) read.unreadPlugins.push("prefix");
  for (const { key, value } of properties) {
    if (key === "theme") {
      if (value.type === "ObjectExpression") readTheme(value, "theme");
      else read.unreadTheme.push("theme");
    } else if (key === "presets") {
      if (value.type !== "ArrayExpression" || value.elements.length)
        read.unreadPlugins.push("presets");
    } else if (key === "plugins") {
      if (value.type !== "ArrayExpression") {
        read.unreadPlugins.push("plugins");
        continue;
      }
      for (const plugin of value.elements) {
        if (plugin?.type === "FunctionExpression" || plugin?.type === "ArrowFunctionExpression")
          readPlugin(plugin);
        else if (
          plugin?.type === "CallExpression" &&
          plugin.callee.type === "Identifier" &&
          plugin.callee.name === pluginHelper &&
          plugin.arguments.length === 1 &&
          (plugin.arguments[0].type === "FunctionExpression" ||
            plugin.arguments[0].type === "ArrowFunctionExpression")
        )
          readPlugin(plugin.arguments[0]);
        else if (plugin) read.unreadPlugins.push(text(plugin));
      }
    }
  }
  return read;
}

function keyName({ key, computed }: { key: PropertyKey; computed: boolean }): string | undefined {
  if (computed) return undefined;
  if (key.type === "Identifier") return key.name;
  if (key.type === "Literal" && (typeof key.value === "string" || typeof key.value === "number"))
    return String(key.value);
  return undefined;
}

function configObject(program: Program): ObjectExpression | undefined {
  let exported: Expression | undefined;
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") {
      const { declaration } = statement;
      if (declaration.type !== "FunctionDeclaration" && declaration.type !== "ClassDeclaration")
        exported = declaration as Expression;
    } else if (
      statement.type === "ExpressionStatement" &&
      statement.expression.type === "AssignmentExpression" &&
      statement.expression.left.type === "MemberExpression" &&
      statement.expression.left.object.type === "Identifier" &&
      statement.expression.left.object.name === "module" &&
      statement.expression.left.property.type === "Identifier" &&
      statement.expression.left.property.name === "exports"
    )
      exported = statement.expression.right;
  }
  while (exported) {
    if (exported.type === "ObjectExpression") return exported;
    if (exported.type === "TSSatisfiesExpression" || exported.type === "TSAsExpression")
      exported = exported.expression;
    else if (exported.type === "Identifier") {
      const name = exported.name;
      exported =
        program.body
          .flatMap((node) => (node.type === "VariableDeclaration" ? node.declarations : []))
          .find(({ id }) => id.type === "Identifier" && id.name === name)?.init ?? undefined;
    } else return undefined;
  }
  return undefined;
}

/** The local name of `tailwindcss/plugin`, whose `plugin(fn)` wraps an inline plugin. */
function pluginImport(program: Program): string | undefined {
  for (const node of program.body) {
    if (node.type === "ImportDeclaration" && node.source.value === "tailwindcss/plugin") {
      const local = node.specifiers.find(({ type }) => type === "ImportDefaultSpecifier");
      if (local) return local.local.name;
    }
    if (node.type !== "VariableDeclaration") continue;
    for (const { id, init } of node.declarations) {
      if (
        id.type === "Identifier" &&
        init?.type === "CallExpression" &&
        init.callee.type === "Identifier" &&
        init.callee.name === "require" &&
        init.arguments[0]?.type === "Literal" &&
        init.arguments[0].value === "tailwindcss/plugin"
      )
        return id.name;
    }
  }
  return undefined;
}
