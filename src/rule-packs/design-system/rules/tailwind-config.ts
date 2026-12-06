import { join, resolve } from "pathe";
import type {
  Argument,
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
  arbitrary: { stem: string; negative: boolean; typeGap?: string }[];
  /** Parts that can add any class, such as a plugin from a package. */
  unreadPlugins: string[];
  /** Classes the config adds only if a part Doctor could not read allows it, with that part. */
  uncertain: Map<string, string>;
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
  if (config.classes.has(base)) return "known";
  let arbitraryGap: string | undefined;
  for (const { stem, negative, typeGap } of config.arbitrary) {
    if (!base.startsWith(stem) || !base.endsWith("]")) continue;
    const raw = base.slice(stem.length, -1);
    const value = raw.startsWith("--") ? `var(${raw})` : raw.replaceAll("_", " ").trim();
    if (!value) continue;
    if (typeGap) arbitraryGap ??= typeGap;
    else if (!negative || negatable(value)) return "known";
  }
  const utility = base.replace(/^-/, "");
  const themed =
    unknownVariant ||
    (utility.startsWith(config.prefix) &&
      themeUtility.test(utility.slice(config.prefix.length).replace(/^-/, "")));
  const uncertain = config.uncertain.get(base) ?? arbitraryGap;
  const unread = config.unreadPlugins.length
    ? config.unreadPlugins
    : uncertain
      ? [uncertain]
      : config.unreadTheme.length && themed
        ? config.unreadTheme
        : [];
  if (!unread.length) return undefined;
  return {
    gap: `Doctor reads ${config.file} without running it and could not read ${unread.join(", ")}, so it did not report classes that could come from there as unknown.`,
  };
}

// Tailwind v3 utilities whose values come from the theme, so an unread theme part can add one.
const themeUtility =
  /^(?:accent|animate|aspect|auto-(?:cols|rows)|backdrop-[a-z-]+|basis|bg|blur|border|bottom|brightness|caret|col|columns|content|contrast|cursor|decoration|delay|divide|drop-shadow|duration|ease|end|fill|flex|font|from|gap|grayscale|grid-(?:cols|rows)|grow|h|hue-rotate|indent|inset|invert|leading|left|line-clamp|list|m[xytrblse]?|max-[wh]|min-[wh]|object|opacity|order|origin|outline|p[xytrblse]?|placeholder|right|ring|rotate|rounded|row|saturate|scale|scroll-[mp][xytrblse]?|sepia|shadow|shrink|size|skew|space|start|stroke|text|to|top|tracking|transition|translate|underline-offset|via|w|will-change|z)(?:-|$)/;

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
    arbitrary: [],
    uncertain: new Map(),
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

  const readRules = (rules: ObjectExpression, prefix: string) => {
    for (const property of rules.properties) {
      const key = property.type === "Property" ? keyName(property) : undefined;
      if (property.type !== "Property" || key === undefined) {
        read.unreadPlugins.push(text(property));
        continue;
      }
      if (!key.startsWith("@")) {
        const found = new Set<string>();
        collectSelectorClasses(selectors, key, found);
        for (const name of found) read.classes.add(`${prefix}${name}`);
      }
      if (property.value.type === "ObjectExpression") readRules(property.value, prefix);
    }
  };
  /** A plugin call's literal options, or undefined when Doctor cannot read them. */
  const pluginOptions = (options: Argument | undefined, names: readonly string[]) => {
    const found = new Map<string, Expression>();
    if (!options) return found;
    if (options.type !== "ObjectExpression") return undefined;
    for (const property of options.properties) {
      const key = property.type === "Property" ? keyName(property) : undefined;
      if (property.type !== "Property" || key === undefined || !names.includes(key)) return;
      found.set(key, property.value);
    }
    return found;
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
    // Every use of the plugin API must be a call Doctor reads, or a registration could hide behind it.
    let uses = 0;
    let calls = 0;
    walkScriptLocal(plugin.body, (node) => {
      if (node.type === "Identifier" && (node.name === api || methods.has(node.name))) uses++;
      if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier")
        if (node.property.name === api || methods.has(node.property.name)) uses--;
      if (node.type === "Property" && !node.computed && node.key.type === "Identifier")
        if (node.key.name === api || methods.has(node.key.name)) uses--;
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
      calls++;
      const [rules, second] = [node.arguments.at(0), node.arguments.at(1)];
      if (/^add(?:Components|Utilities|Base)$/.test(method)) {
        const options = pluginOptions(second, ["respectPrefix", "respectImportant"]);
        const prefixed =
          method === "addBase" ? false : options && literal(options.get("respectPrefix"), true);
        const objects = rules?.type === "ArrayExpression" ? rules.elements : [rules];
        for (const object of objects) {
          if (object?.type === "ObjectExpression" && prefixed !== undefined)
            readRules(object, prefixed ? read.prefix : "");
          else read.unreadPlugins.push(text(node));
        }
      } else if (/^match(?:Components|Utilities)$/.test(method)) {
        const options = pluginOptions(second, [
          "values",
          "type",
          "respectPrefix",
          "respectImportant",
          "supportsNegativeValues",
        ]);
        const values = options?.get("values");
        const prefixed = literal(options?.get("respectPrefix"), true);
        const negative = literal(options?.get("supportsNegativeValues"), false);
        const entries =
          values === undefined
            ? []
            : values.type === "ObjectExpression"
              ? values.properties.map((value) =>
                  value.type === "Property"
                    ? { name: keyName(value), value: value.value }
                    : { name: undefined },
                )
              : [{ name: undefined }];
        if (
          !options ||
          rules?.type !== "ObjectExpression" ||
          prefixed === undefined ||
          negative === undefined ||
          entries.some(({ name }) => name === undefined)
        ) {
          read.unreadPlugins.push(text(node));
          return;
        }
        for (const property of rules.properties) {
          const key = property.type === "Property" ? keyName(property) : undefined;
          if (key === undefined) {
            read.unreadPlugins.push(text(property));
            continue;
          }
          const prefix = prefixed ? read.prefix : "";
          // Tailwind v3 writes a negative as `-tw-mt-2` or `tw--mt-2`, and only for values it can negate.
          const negatives = negative ? [...new Set([`-${prefix}${key}`, `${prefix}-${key}`])] : [];
          const type = options.get("type");
          const typeGap =
            type && !(type.type === "Literal" && type.value === "any")
              ? `the arbitrary value constraints in ${text(type)}`
              : undefined;
          read.arbitrary.push({ stem: `${prefix}${key}-[`, negative: false, typeGap });
          for (const stem of negatives)
            read.arbitrary.push({ stem: `${stem}-[`, negative: true, typeGap });
          for (const { name, value } of entries) {
            const suffix = name === "DEFAULT" ? "" : `-${name}`;
            read.classes.add(`${prefix}${key}${suffix}`);
            const css =
              value?.type === "Literal" &&
              (typeof value.value === "string" || typeof value.value === "number")
                ? String(value.value)
                : undefined;
            for (const stem of negatives) {
              if (css === undefined) read.uncertain.set(`${stem}${suffix}`, text(property));
              else if (negatable(css)) read.classes.add(`${stem}${suffix}`);
            }
          }
        }
      }
    });
    if (uses !== calls) read.unreadPlugins.push(`the plugin API in ${text(plugin)}`);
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
      } else if (key === "animation" && animations !== false) {
        if (value.type !== "ObjectExpression") {
          read.unreadTheme.push(`${path}.animation`);
          continue;
        }
        for (const animation of value.properties) {
          const name = animation.type === "Property" ? keyName(animation) : undefined;
          if (name === undefined) read.unreadTheme.push(`${text(animation)} in ${path}.animation`);
          else {
            const animate = `${read.prefix}animate${name === "DEFAULT" ? "" : `-${name}`}`;
            if (animations) read.classes.add(animate);
            else read.uncertain.set(animate, "corePlugins");
          }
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
  const animations = animationPlugin(properties.find(({ key }) => key === "corePlugins")?.value);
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

/** Whether `corePlugins` keeps Tailwind's animation plugin, or undefined when Doctor cannot read it. */
function animationPlugin(corePlugins: Expression | undefined): boolean | undefined {
  if (!corePlugins) return true;
  if (corePlugins.type === "ArrayExpression") {
    if (!corePlugins.elements.every((item) => item?.type === "Literal")) return undefined;
    return corePlugins.elements.some((item) => item.value === "animation");
  }
  if (corePlugins.type !== "ObjectExpression") return undefined;
  let animation: boolean | undefined = true;
  for (const property of corePlugins.properties) {
    const key = property.type === "Property" ? keyName(property) : undefined;
    if (property.type !== "Property" || key === undefined) return undefined;
    if (key === "animation") animation = literal(property.value, true);
  }
  return animation;
}

function literal(value: Expression | undefined, fallback: boolean) {
  if (value === undefined) return fallback;
  return value.type === "Literal" && typeof value.value === "boolean" ? value.value : undefined;
}

/** Tailwind v3's `negateValue`: numbers and numeric functions negate, keywords such as `auto` do not. */
function negatable(value: string) {
  return (
    /^[+-]?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?(?:%|\w+)?$/.test(value) ||
    /(?:var|calc|min|max|clamp)\(/.test(value)
  );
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
