import { join, relative, resolve } from "pathe";
import type { RuleContext, ScriptAstNode } from "../../../core/index.js";
import { projectWorkspacePackages } from "../../../core/internal/applicability.js";
import { loadVueCompilerSfc } from "../../../core/internal/lazy-parsers.js";
import { readExportedNuxtOption } from "../../../core/internal/nuxt-config.js";
import { analyzeScriptProgram } from "../../../core/internal/script-scope.js";
import { parseScriptSync } from "../../../core/internal/script.js";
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

function hasDarkClassSetter(ctx: RuleContext, cwd: string, owner: string): boolean {
  const packages = projectWorkspacePackages(ctx.project);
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
      if (!text?.includes("classList") || !text.includes("dark")) return false;
      if (!file.endsWith(".vue")) return setsDarkClass(file, text);
      const { script, scriptSetup } = loadVueCompilerSfc().parse(text).descriptor;
      return [script, scriptSetup].some(
        (block) => block && setsDarkClass(`${file}.${block.lang ?? "js"}`, block.content),
      );
    });
}

function setsDarkClass(file: string, text: string): boolean {
  const { program, errors } = parseScriptSync(file, text);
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
