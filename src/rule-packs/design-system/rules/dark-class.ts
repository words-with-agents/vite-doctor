import { join, relative, resolve } from "pathe";
import type { RuleContext, ScriptAstNode } from "../../../core/index.js";
import { hasNode, memberName, type Node } from "../../../core/ast.js";
import { projectWorkspacePackages } from "../../../core/internal/applicability.js";
import { loadVueCompilerSfc } from "../../../core/internal/lazy-parsers.js";
import { readExportedNuxtOption } from "../../../core/internal/nuxt-config.js";
import {
  analyzeScript,
  analyzeScriptProgram,
  scopeDialect,
  type ScriptScope,
} from "../../../core/internal/script-scope.js";
import { parseScriptSync } from "../../../core/internal/script.js";
import {
  importBinding,
  objectProperties,
  resolveConst,
  staticConfig,
} from "../../../core/internal/static-config.js";
import { owningWorkspacePackage } from "../../../core/internal/workspace-packages.js";
import { walkScriptLocal } from "../../../core/rule-authoring.js";
import { ownerRoot } from "./inventory.js";

export function projectAppliesDarkClass(ctx: RuleContext): boolean {
  const owner = ownerRoot(ctx);
  const key = `design-system:dark-class:${owner}`;
  const cached = ctx.cache.get<boolean>(key);
  if (cached !== undefined) return cached;
  const cwd = resolve(ctx.project.root, owner);
  const found = nuxtUiAppliesDarkClass(ctx, cwd) || hasDarkClassSetter(ctx, cwd, owner);
  ctx.cache.set(key, found);
  return found;
}

function nuxtUiAppliesDarkClass(ctx: RuleContext, cwd: string): boolean {
  for (const extension of ["ts", "mts", "js", "mjs", "cjs", "cts"]) {
    const file = join(cwd, `nuxt.config.${extension}`);
    const text = ctx.fs.readText(file);
    if (text === undefined) continue;
    const modules = readExportedNuxtOption(file, text, "modules", undefined, true);
    if (
      modules?.type !== "ArrayExpression" ||
      !modules.elements.some((entry) => entry?.type === "Literal" && entry.value === "@nuxt/ui")
    )
      return false;
    const enabled = readExportedNuxtOption(file, text, "ui", "colorMode", true);
    if (enabled !== undefined && (enabled?.type !== "Literal" || enabled.value !== true))
      return false;
    return ["classPrefix", "classSuffix"].every((field) => {
      const option = readExportedNuxtOption(file, text, "colorMode", field, true);
      return option === undefined || (option?.type === "Literal" && option.value === "");
    });
  }
  return false;
}

function viteUiColorModeEnabled(ctx: RuleContext, cwd: string): boolean {
  for (const extension of ["ts", "mts", "js", "mjs", "cjs", "cts"]) {
    const file = join(cwd, `vite.config.${extension}`);
    const text = ctx.fs.readText(file);
    if (text === undefined) continue;
    if (!text.includes("@nuxt/ui/vite")) return false;
    const scope = analyzeScript(text, scopeDialect(file));
    if (!scope) return false;
    const plugins = resolveConst(scope, staticConfig(scope)?.get("plugins"));
    if (plugins?.type !== "ArrayExpression") return false;
    return plugins.elements.some((entry) => {
      const plugin = resolveConst(scope, entry);
      if (plugin?.type !== "CallExpression" || plugin.optional) return false;
      const binding = importBinding(scope, plugin.callee);
      if (
        binding?.source !== "@nuxt/ui/vite" ||
        binding.type !== "ImportDefaultSpecifier" ||
        binding.typeOnly
      )
        return false;
      if (!plugin.arguments.length) return true;
      const options = objectProperties(scope, plugin.arguments[0]);
      if (!options) return false;
      const colorMode = resolveConst(scope, options.get("colorMode"), true);
      return (
        !options.has("colorMode") || (colorMode?.type === "Literal" && colorMode.value === true)
      );
    });
  }
  return false;
}

function installsVueUi(file: string, text: string): boolean {
  const scope = analyzeScript(text, scopeDialect(file));
  return (
    !!scope &&
    hasNode(scope.ast, (node) => {
      if (
        node.type !== "CallExpression" ||
        node.optional ||
        node.callee.type !== "MemberExpression"
      )
        return false;
      if (node.callee.optional || memberName(node.callee) !== "use") return false;
      const plugin = resolveConst(scope, node.arguments[0], true);
      const binding = plugin && importBinding(scope, plugin);
      return (
        binding?.source === "@nuxt/ui/vue-plugin" &&
        binding.type === "ImportDefaultSpecifier" &&
        !binding.typeOnly &&
        isVueApp(scope, node.callee.object)
      );
    })
  );
}

function isVueApp(scope: ScriptScope, input: Node): boolean {
  let app = resolveConst(scope, input, true);
  const seen = new Set<Node>();
  while (app?.type === "CallExpression" && !app.optional) {
    if (seen.has(app)) return false;
    seen.add(app);
    if (
      app.callee.type === "MemberExpression" &&
      !app.callee.optional &&
      memberName(app.callee) === "use"
    ) {
      app = resolveConst(scope, app.callee.object, true);
    } else {
      const binding = importBinding(scope, app.callee);
      return (
        binding?.source === "vue" &&
        !binding.typeOnly &&
        (binding.imported === "createApp" || binding.imported === "createSSRApp")
      );
    }
  }
  return false;
}

function hasDarkClassSetter(ctx: RuleContext, cwd: string, owner: string): boolean {
  const packages = projectWorkspacePackages(ctx.project);
  const viteUi = viteUiColorModeEnabled(ctx, cwd);
  return ctx.fs
    .glob("**/*.{vue,js,mjs,cjs,jsx,ts,mts,cts,tsx}", {
      cwd,
      exclude: [
        "**/{node_modules,.git,.nuxt,.output,dist,coverage,test,tests,fixtures,__tests__,server}/**",
        "**/*.{test,spec}.*",
      ],
    })
    .some((file) => {
      if (owningWorkspacePackage(packages, relative(ctx.project.root, file)) !== owner)
        return false;
      const text = ctx.fs.readText(file);
      if (
        viteUi &&
        text?.includes("@nuxt/ui/vue-plugin") &&
        !file.endsWith(".vue") &&
        installsVueUi(file, text)
      )
        return true;
      if (!text?.includes("classList") || !text.includes("dark")) return false;
      if (!file.endsWith(".vue")) return setsDarkClass(file, text);
      const { script, scriptSetup } = loadVueCompilerSfc().parse(text).descriptor;
      return [script, scriptSetup].some(
        (block) => block && setsDarkClass(`${file}.${block.lang ?? "js"}`, block.content),
      );
    });
}

function setsDarkClass(file: string, text: string): boolean {
  const { program, errors } = parseScriptSync(file, text, {
    astType: "ts",
    range: true,
    preserveParens: false,
  });
  if (errors.length) return false;
  const globals = new Set<unknown>(
    analyzeScriptProgram(
      program,
      program.sourceType === "module" ? "module" : "script",
    ).globalScope?.through.map(({ identifier }) => identifier),
  );
  let found = false;
  walkScriptLocal(program, (node: ScriptAstNode) => {
    if (found || node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return;
    const { object, property, computed } = node.callee;
    if (computed || property.type !== "Identifier") return;
    const isDark = (argument: ScriptAstNode | undefined) =>
      argument?.type === "Literal" && argument.value === "dark";
    if (property.name === "add") {
      if (!node.arguments.some(isDark)) return;
    } else if (property.name === "toggle") {
      if (!isDark(node.arguments[0])) return;
      const force = node.arguments.at(1);
      if (force?.type === "Literal" && !force.value) return;
    } else return;
    const element = memberReceiver(object, "classList");
    const document = element && memberReceiver(element, "documentElement");
    found =
      document?.type === "Identifier" && document.name === "document" && globals.has(document);
  });
  return found;
}

function memberReceiver(node: ScriptAstNode, name: string) {
  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.property.type === "Identifier" &&
    node.property.name === name
  )
    return node.object;
}
