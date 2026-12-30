import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, isAbsolute, normalize, resolve } from "pathe";
import type { RuleFileSystem } from "../index.js";
import { analyzeScript, scopeDialect, type ScriptScope } from "./script-scope.js";
import { VITE_CONFIG_FILES } from "./vite-config-file.js";
import { importBinding, objectProperties, resolveConst, staticConfig } from "./static-config.js";
import {
  unwrapExpression,
  TYPE_PARENS_CHAIN,
  staticString,
  TYPE_AND_PARENS,
  type Node,
  memberPath,
} from "../ast.js";

const PATH_MODULES = new Set(["path", "node:path"]);
const URL_MODULES = new Set(["url", "node:url"]);

type StaticViteAlias = [find: string | undefined, replacement: string | undefined];
/** Answers `{}` when an alias Doctor can't read statically may be the match. */
export type ViteAliasLookup = (source: string) => { path?: string } | undefined;

export function readStaticViteAliases(fs: RuleFileSystem, root: string): ViteAliasLookup {
  return readStaticViteResolution(fs, root).matchAlias;
}

export function readStaticViteResolution(
  fs: RuleFileSystem,
  root: string,
): { matchAlias: ViteAliasLookup; tsconfigPaths: boolean } {
  for (const name of VITE_CONFIG_FILES) {
    const file = resolve(root, name);
    const text = fs.readText(file);
    if (text === undefined) continue;
    const scope = analyzeScript(text, scopeDialect(file));
    const config = scope && staticConfig(scope);
    if (!scope || !config) return { matchAlias: () => ({}), tsconfigPaths: false };
    if (!config.has("resolve")) break;
    const options = objectProperties(scope, config.get("resolve"));
    if (!options) return { matchAlias: () => ({}), tsconfigPaths: false };
    const enabled = resolveConst(scope, options.get("tsconfigPaths"));
    const tsconfigPaths = enabled?.type === "Literal" && enabled.value === true;
    return { matchAlias: viteAliasLookup(readAliases(scope, options, file)), tsconfigPaths };
  }
  return { matchAlias: () => undefined, tsconfigPaths: false };
}

function readAliases(
  scope: ScriptScope,
  options: Map<string, Node>,
  file: string,
): StaticViteAlias[] {
  const unresolved: StaticViteAlias = [undefined, undefined];
  if (!options.has("alias")) return [];
  const node = resolveConst(scope, options.get("alias"));
  if (node?.type === "ArrayExpression")
    return node.elements.map((entry): StaticViteAlias => {
      const fields = objectProperties(scope, entry);
      if (!fields) return unresolved;
      const matcher = staticString(resolveConst(scope, fields.get("find")), TYPE_AND_PARENS);
      return [
        matcher,
        matcher !== undefined && !fields.has("customResolver")
          ? aliasReplacement(scope, fields.get("replacement"), file)
          : undefined,
      ];
    });
  const aliases = objectProperties(scope, node);
  return aliases
    ? [...aliases].map(([alias, replacement]) => [
        alias,
        aliasReplacement(scope, replacement, file),
      ])
    : [unresolved];
}

/**
 * The first alias in config order wins. An alias matches a whole specifier or a prefix of it that
 * ends before a `/`, so a lookup only has to try those prefixes.
 */
function viteAliasLookup(aliases: StaticViteAlias[]): ViteAliasLookup {
  const byFind = new Map<string, { order: number; replacement: string | undefined }>();
  let unreadable = false;
  for (let [find, replacement] of aliases) {
    if (find === undefined) {
      unreadable = true;
      break;
    }
    if (find.endsWith("/") && replacement?.endsWith("/")) {
      find = find.slice(0, -1);
      replacement = replacement.slice(0, -1);
    }
    if (!byFind.has(find)) byFind.set(find, { order: byFind.size, replacement });
  }
  return (source) => {
    let length = source.length;
    let match = byFind.get(source);
    for (let end = source.indexOf("/"); end !== -1; end = source.indexOf("/", end + 1)) {
      const alias = byFind.get(source.slice(0, end));
      if (alias && (!match || alias.order < match.order)) {
        match = alias;
        length = end;
      }
    }
    if (!match) return unreadable ? {} : undefined;
    return { path: match.replacement && match.replacement + source.slice(length) };
  };
}

function aliasReplacement(
  scope: ScriptScope,
  node: Node | undefined,
  file: string,
): string | undefined {
  const expression = resolveConst(scope, node, true);
  const literal = staticString(expression, TYPE_AND_PARENS);
  if (literal && isAbsolute(literal)) return literal;
  if (expression?.type !== "CallExpression") return;
  const callee = unwrapExpression(expression.callee, TYPE_PARENS_CHAIN);
  const args = expression.arguments;
  const first = unwrapExpression(args.at(0), TYPE_PARENS_CHAIN);
  const binding = importBinding(scope, callee);
  if (
    binding?.imported === "fileURLToPath" &&
    URL_MODULES.has(binding.source) &&
    args.length === 1 &&
    first?.type === "NewExpression" &&
    first.arguments.length === 2 &&
    memberPath(first.arguments[1]) === "import.meta.url"
  ) {
    const constructor = unwrapExpression(first.callee, TYPE_PARENS_CHAIN);
    const imported = importBinding(scope, constructor);
    const url = staticString(resolveConst(scope, first.arguments[0], true), TYPE_AND_PARENS);
    if (
      url !== undefined &&
      ((imported?.imported === "URL" && URL_MODULES.has(imported.source)) ||
        (constructor.type === "Identifier" &&
          constructor.name === "URL" &&
          !scope.references.get(constructor)?.resolved))
    ) {
      try {
        return normalize(fileURLToPath(new URL(url, pathToFileURL(file))));
      } catch {
        return;
      }
    }
  }
  if (
    first?.type !== "Identifier" ||
    first.name !== "__dirname" ||
    scope.references.get(first)?.resolved
  )
    return;
  if (callee.type === "MemberExpression" && memberPath(callee)?.endsWith(".resolve")) {
    const object = unwrapExpression(callee.object, TYPE_PARENS_CHAIN);
    const binding = importBinding(scope, object);
    const init = resolveConst(scope, object, true);
    const call = init?.type === "CallExpression" ? init : undefined;
    const requireCall = unwrapExpression(call?.callee, TYPE_PARENS_CHAIN);
    const source = staticString(call?.arguments.at(0), TYPE_AND_PARENS);
    if (
      !(binding && PATH_MODULES.has(binding.source)) &&
      !(
        requireCall?.type === "Identifier" &&
        requireCall.name === "require" &&
        !scope.references.get(requireCall)?.resolved &&
        source &&
        PATH_MODULES.has(source)
      )
    )
      return;
  } else {
    if (binding?.imported !== "resolve" || !PATH_MODULES.has(binding.source)) return;
  }
  const segments = args
    .slice(1)
    .map((part) => staticString(resolveConst(scope, part, true), TYPE_AND_PARENS));
  return segments.every((part) => typeof part === "string")
    ? resolve(dirname(file), ...segments)
    : undefined;
}
