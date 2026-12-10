import type { RuleContext } from "../../../../../core/primitives.js";
import type { Directive, Program, Statement } from "oxc-parser";
import { basename, dirname, join, resolve } from "pathe";
import {
  defaultExportOf,
  isNode,
  moduleExportName,
  staticString,
  type Node,
  type NodeOf,
} from "../../../../../core/ast.js";
import { isTransformedNitroFile } from "../../../../../core/internal/auto-import-edges.js";
import { readExportedNuxtOption } from "../../../../../core/internal/nuxt-config.js";
import { parseScriptSync } from "../../../../../core/internal/script.js";
import { configFiles } from "../../../../nitro/rules/nitro-static-config.js";
import { nuxtAppSources, nuxtInventoryRoot } from "../file-classification.js";
import { sourceAutoImportScan } from "../nested-auto-import-scan.js";
import { toPosixPath } from "../shared.js";
import {
  bindsName,
  isCurrentRequest,
  readProjectFile,
  resolveProjectModule,
  scriptReferences,
} from "./modules.js";

const OAUTH_FACTORY = /^defineOAuth\w+EventHandler$/;
const AUTH_UTILS = "nuxt-auth-utils";

// nuxt-auth-utils' `defineOAuth<Provider>EventHandler(...)` is the login and callback endpoint of an
// OAuth flow, so it has to be reachable without a session.
export function isOAuthLoginHandler(ctx: RuleContext, file: string): boolean {
  const text = readProjectFile(ctx.fs, file);
  const parsed = parseScriptSync(file, text, {
    astType: "ts",
    range: true,
  });
  if (parsed.errors.length) return false;
  const factory = defaultExportOf(parsed.program);
  if (factory?.type !== "CallExpression" || factory.callee.type !== "Identifier") return false;
  const reference = scriptReferences(parsed.program).get(factory.callee);
  if (!reference) return false;
  const explicit = !!reference.resolved;
  let name = factory.callee.name;
  if (reference.resolved) {
    const binding = reference.resolved.defs.at(0);
    if (
      binding?.type !== "ImportBinding" ||
      binding.node.type !== "ImportSpecifier" ||
      binding.node.importKind === "type" ||
      binding.parent.type !== "ImportDeclaration" ||
      binding.parent.importKind === "type"
    )
      return false;
    const imported = binding.node.imported;
    name = imported.type === "Identifier" ? imported.name : imported.value;
    const source = binding.parent.source.value;
    if (source === AUTH_UTILS || source === "#auth-utils") return OAUTH_FACTORY.test(name);
    if (source !== "#imports") return false;
  }

  const nitro = ctx.project.nuxt?.nitroAutoImports;
  if (nitro?.authoritative) {
    const entry = nitro.entries?.find((entry) => !entry.type && (entry.as ?? entry.name) === name);
    return Boolean(
      (explicit || nitro.enabled) &&
      entry &&
      OAUTH_FACTORY.test(entry.name) &&
      (entry.from === AUTH_UTILS ||
        entry.from.startsWith(`${AUTH_UTILS}/`) ||
        /(?:^|\/)node_modules\/nuxt-auth-utils\//.test(toPosixPath(entry.from))) &&
      (explicit ||
        !nitro.transform ||
        isTransformedNitroFile(resolve(ctx.project.root, file), text, nitro.transform)),
    );
  }
  if (!OAUTH_FACTORY.test(name)) return false;
  const fallback = staticOAuthImports(ctx);
  return (
    !!fallback &&
    !fallback.shadowed.has(name) &&
    (explicit ||
      (!fallback.injectionDisabled &&
        isTransformedNitroFile(resolve(ctx.project.root, file), text, fallback.transform)))
  );
}

function staticOAuthImports(ctx: RuleContext) {
  const root = nuxtInventoryRoot(ctx);
  const key = `nuxt:static-oauth-imports:${root}`;
  const cached = ctx.cache.get<ReturnType<typeof readStaticOAuthImports> | null>(key);
  if (cached !== undefined) return cached;
  const fallback = readStaticOAuthImports(ctx, root) ?? null;
  ctx.cache.set(key, fallback);
  return fallback;
}

function readStaticOAuthImports(ctx: RuleContext, root: string) {
  const sources = nuxtAppSources(ctx).filter(({ root: sourceRoot }) => sourceRoot === root);
  const scan = sourceAutoImportScan(ctx, root, sources);
  if (
    !scan.nitroKnown ||
    scan.nitroRegistryDisabled ||
    ctx.fs.readDir(join(root, "layers"))?.length
  )
    return;
  const configured = configFiles("nuxt.config").some((file) => {
    const path = join(root, file);
    const text = ctx.fs.readText(path);
    if (text === undefined) return false;
    const modules = readExportedNuxtOption(path, text, "modules");
    return (
      modules?.type === "ArrayExpression" &&
      modules.elements.some(
        (entry) =>
          staticString(entry?.type === "ArrayExpression" ? entry.elements[0] : entry) ===
          AUTH_UTILS,
      )
    );
  });
  if (!configured) return;
  const shadowed = new Set<string>();
  const seen = new Set<string>();
  for (const file of ctx.fs.glob("**/*.{ts,js,mts,mjs,cts,cjs,tsx,jsx}", {
    cwd: root,
    exclude: ["**/node_modules/**", "**/.*/**"],
  })) {
    if (
      !(scan.nitroScans(file) || file.startsWith(`${join(root, "app/server/utils")}/`)) ||
      /\.d\.[cm]?ts$/.test(file)
    )
      continue;
    if (!collectOAuthExports(ctx, file, shadowed, seen)) return;
  }
  return { shadowed, injectionDisabled: scan.nitroDisabled, transform: scan.nitroTransform };
}

function collectOAuthExports(
  ctx: RuleContext,
  file: string,
  shadowed: Set<string>,
  seen: Set<string>,
): boolean {
  if (seen.has(file) || /\.d\.[cm]?ts$/.test(file)) return true;
  seen.add(file);
  const text = ctx.fs.readText(file);
  if (text === undefined) return false;
  const parsed = parseScriptSync(file, text);
  if (parsed.errors.length) return false;
  for (const { entries } of parsed.module.staticExports) {
    for (const entry of entries) {
      if (entry.isType) continue;
      let name = entry.exportName.name;
      if (entry.importName.kind === "AllButDefault" && !name) {
        const source = entry.moduleRequest?.value;
        const target = source?.startsWith(".") && resolve(dirname(file), source);
        if (!target) return false;
        const resolved = [
          ...["mts", "cts", "ts", "tsx", "mjs", "cjs", "js", "jsx"].flatMap((extension) => [
            `${target}.${extension}`,
            join(target, `index.${extension}`),
          ]),
          target,
        ].find((candidate) => ctx.fs.stat(candidate)?.isFile());
        if (!resolved || !collectOAuthExports(ctx, resolved, shadowed, seen)) return false;
      } else if (entry.exportName.kind === "Default") {
        const stem = basename(file).replace(/\.[^.]+$/, "");
        name = (stem === "index" ? basename(dirname(file)) : stem).replace(
          /[-_.](\w)/g,
          (_, letter: string) => letter.toUpperCase(),
        );
      }
      if (name && OAUTH_FACTORY.test(name)) shadowed.add(name);
    }
  }
  return true;
}

export function isAuthProviderHandler(ctx: RuleContext, file: string, route?: string): boolean {
  if (
    !/(?:^|\/)auth\/\[\.\.\.[^/\]]+\](?:\.[cm]?[jt]s)?$/.test(toPosixPath(file)) &&
    !/(?:^|\/)auth\/(?:\*\*|\[\.\.\.[^/\]]+\])$/.test(route ?? "")
  )
    return false;
  try {
    const parsed = parseScriptSync(file, readProjectFile(ctx.fs, file));
    if (parsed.errors.length) return false;
    if (isPackageAuthMount(ctx, file, parsed.program)) return true;
    const factory = defaultExportOf(parsed.program);
    if (
      factory?.type !== "CallExpression" ||
      factory.callee.type !== "Identifier" ||
      !["defineEventHandler", "eventHandler"].includes(factory.callee.name) ||
      (factory.callee.name === "eventHandler" &&
        !hasFrameworkEventHandlerBinding(parsed.program, factory.callee.name))
    )
      return false;
    const callback = factory.arguments.at(0);
    if (callback?.type !== "ArrowFunctionExpression" && callback?.type !== "FunctionExpression")
      return false;
    const event = callback.params.at(0);
    if (event?.type !== "Identifier" || callback.params.length !== 1) return false;
    let body: Node | null | undefined = callback.body;
    if (body?.type === "BlockStatement") {
      const last = body.body.at(-1);
      if (
        !body.body
          .slice(0, -1)
          .every((statement) =>
            ["ExpressionStatement", "VariableDeclaration"].includes(statement.type),
          ) ||
        last?.type !== "ReturnStatement"
      )
        return false;
      body = last.argument;
    }
    if (body?.type === "AwaitExpression") body = body.argument;
    if (body?.type !== "CallExpression") return false;
    const { callee, arguments: args } = body;
    if (
      callee.type !== "MemberExpression" ||
      callee.computed ||
      callee.object.type !== "Identifier" ||
      callee.property.type !== "Identifier" ||
      callee.property.name !== "handler"
    )
      return false;
    const provider = callee.object.name;
    const statements = callback.body?.type === "BlockStatement" ? callback.body.body : [];
    const declares = (name: string) =>
      statements.some(
        (statement) =>
          statement.type === "VariableDeclaration" &&
          statement.declarations.some((declaration) => bindsName(declaration.id, name)),
      );
    const request = args.at(0);
    return (
      provider !== event.name &&
      callback.id?.name !== provider &&
      !declares(provider) &&
      isProviderBinding(ctx, file, parsed.program, provider) &&
      args.length === 1 &&
      isCurrentRequest(request, event.name) &&
      event.name !== request.callee.name &&
      callback.id?.name !== request.callee.name &&
      !declares(request.callee.name) &&
      hasSupportedRequestConverter(parsed.program, request.callee.name)
    );
  } catch {
    return false;
  }
}

// `import type` and `export type` statements bind nothing at runtime.
function isTypeOnlyStatement(statement: Directive | Statement): boolean {
  return (
    (statement.type === "ExportNamedDeclaration" && statement.exportKind === "type") ||
    (statement.type === "ImportDeclaration" && statement.importKind === "type")
  );
}

// `export { default } from "vite-hub/auth/server"`: a framework module's Better Auth mount. Count it
// only when the specifier names an auth entry and the installed package depends on Better Auth.
function isPackageAuthMount(ctx: RuleContext, file: string, program: Program): boolean {
  const statements = program.body.filter((statement) => !isTypeOnlyStatement(statement));
  const statement = statements.at(0);
  if (
    statements.length !== 1 ||
    statement?.type !== "ExportNamedDeclaration" ||
    !statement.source ||
    statement.specifiers.length !== 1
  )
    return false;
  const [specifier] = statement.specifiers;
  if (
    moduleExportName(specifier.local) !== "default" ||
    moduleExportName(specifier.exported) !== "default"
  )
    return false;
  const source = statement.source.value;
  const match = source.match(/^((?:@[^/]+\/)?[^/.#~@][^/]*)(\/.*)?$/);
  const packageName = match?.[1];
  if (!packageName || !/(?:^|[/@-])(?:auth|better-auth)(?:$|[/-])/.test(source)) return false;
  const manifest = installedPackageManifest(ctx, dirname(file), packageName);
  if (!manifest) return false;
  if (manifest.name === "better-auth" || dependsOn(manifest.json, "better-auth")) return true;
  // One hop for umbrella packages, such as vite-hub re-exporting @vite-hub/auth.
  return [
    ...new Set([
      ...dependencyNames(manifest.json.dependencies),
      ...dependencyNames(manifest.json.peerDependencies),
    ]),
  ]
    .filter((name) => /(?:^|[/@-])auth(?:$|[/-])/.test(name))
    .some((name) => {
      const dependency = installedPackageManifest(ctx, dirname(manifest.path), name);
      return dependency !== undefined && dependsOn(dependency.json, "better-auth");
    });
}

interface PackageJson {
  name?: unknown;
  dependencies?: unknown;
  peerDependencies?: unknown;
}

function dependencyNames(dependencies: unknown): string[] {
  return dependencies === undefined || dependencies === null ? [] : Object.keys(dependencies);
}

function dependsOn(json: PackageJson, name: string): boolean {
  return [json.dependencies, json.peerDependencies].some(
    (dependencies) => dependencies && typeof dependencies === "object" && name in dependencies,
  );
}

function installedPackageManifest(
  ctx: RuleContext,
  from: string,
  name: string,
): { name: string; path: string; json: PackageJson } | undefined {
  for (let directory = from; ; directory = dirname(directory)) {
    const candidate = join(directory, "node_modules", name, "package.json");
    if (ctx.fs.exists(candidate)) {
      const path = ctx.fs.realpath(candidate) ?? candidate;
      const json: unknown = ctx.fs.readJson(path);
      if (!json || typeof json !== "object") return undefined;
      const manifest: PackageJson = json;
      return {
        name: typeof manifest.name === "string" ? manifest.name : name,
        path,
        json: manifest,
      };
    }
    if (dirname(directory) === directory) return undefined;
  }
}

const HOISTING_BOUNDARIES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ClassDeclaration",
  "ClassExpression",
]);

// Whether a `var` outside any function or class binds `name`, so it shadows a module binding.
function hasHoistedVar(node: unknown, name: string): boolean {
  if (!node || typeof node !== "object") return false;
  if (isNode(node)) {
    if (HOISTING_BOUNDARIES.has(node.type)) return false;
    if (
      node.type === "VariableDeclaration" &&
      node.kind === "var" &&
      node.declarations.some((item) => bindsName(item.id, name))
    )
      return true;
  }
  return Object.values(node).some((value) =>
    Array.isArray(value)
      ? value.some((item) => hasHoistedVar(item, name))
      : hasHoistedVar(value, name),
  );
}

// The binding a statement declares at module scope: a function, class or other named declaration.
function declaredId(node: Node | null | undefined): Node | null | undefined {
  return node && "id" in node ? node.id : undefined;
}

function hasFrameworkEventHandlerBinding(program: Program, name: string): boolean {
  if (hasHoistedVar(program, name)) return false;
  return program.body.every((statement) => {
    if (statement.type === "ImportDeclaration")
      return statement.specifiers.every(
        (specifier) =>
          specifier.local.name !== name ||
          (specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "eventHandler" &&
            ["h3", "#imports"].includes(statement.source.value)),
      );
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type === "VariableDeclaration")
      return declaration.declarations.every((item) => !bindsName(item.id, name));
    return !bindsName(declaredId(declaration), name);
  });
}

function hasSupportedRequestConverter(program: Program, converter: string): boolean {
  if (hasHoistedVar(program, converter)) return false;
  let imported = false;
  const validBindings = program.body.every((statement) => {
    if (statement.type === "ImportDeclaration") {
      return statement.specifiers.every((item) => {
        if (item.local.name !== converter) return true;
        const supported =
          item.type === "ImportSpecifier" &&
          item.imported.type === "Identifier" &&
          item.imported.name === "toWebRequest" &&
          ["h3", "#imports"].includes(statement.source.value);
        imported ||= supported;
        return supported;
      });
    }
    const declaration =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if (declaration?.type === "VariableDeclaration")
      return declaration.declarations.every((item) => !bindsName(item.id, converter));
    return !bindsName(declaredId(declaration), converter);
  });
  return validBindings && (converter === "toWebRequest" || imported);
}

function createsProvider(program: Program, name: string, exported = false): boolean {
  const factories = program.body.flatMap((node) =>
    node.type === "ImportDeclaration" && node.source.value === "better-auth"
      ? node.specifiers.flatMap((item) =>
          item.type === "ImportSpecifier" &&
          item.imported.type === "Identifier" &&
          item.imported.name === "betterAuth"
            ? [item.local.name]
            : [],
        )
      : [],
  );
  return program.body.some((statement) => {
    if (exported && name === "default" && statement.type === "ExportDefaultDeclaration") {
      const value = statement.declaration;
      return value.type === "Identifier"
        ? createsProvider(program, value.name)
        : value.type === "CallExpression" &&
            value.callee.type === "Identifier" &&
            factories.includes(value.callee.name);
    }
    if (
      exported &&
      statement.type === "ExportNamedDeclaration" &&
      !statement.source &&
      statement.exportKind !== "type" &&
      statement.specifiers.some(
        (specifier) =>
          specifier.exportKind !== "type" &&
          moduleExportName(specifier.exported) === name &&
          specifier.local.type === "Identifier" &&
          createsProvider(program, specifier.local.name),
      )
    )
      return true;
    if (exported && statement.type !== "ExportNamedDeclaration") return false;
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    return (
      declaration?.type === "VariableDeclaration" &&
      declaration.kind === "const" &&
      declaration.declarations.some(
        (item) =>
          item.id.type === "Identifier" &&
          item.id.name === name &&
          item.init?.type === "CallExpression" &&
          item.init.callee.type === "Identifier" &&
          factories.includes(item.init.callee.name),
      )
    );
  });
}

function isProviderBinding(
  ctx: RuleContext,
  file: string,
  program: Program,
  name: string,
  visited = new Set<string>(),
  exported = false,
): boolean {
  if (visited.has(`${file}:${name}`)) return false;
  visited.add(`${file}:${name}`);
  if (createsProvider(program, name, exported)) return true;
  const exportedImports = new Set(
    exported
      ? program.body.flatMap((statement) =>
          statement.type === "ExportNamedDeclaration" &&
          !statement.source &&
          statement.exportKind !== "type"
            ? statement.specifiers.flatMap((specifier) =>
                specifier.exportKind !== "type" &&
                moduleExportName(specifier.exported) === name &&
                specifier.local.type === "Identifier"
                  ? [specifier.local.name]
                  : [],
              )
            : [],
        )
      : [],
  );
  for (const node of program.body) {
    if (
      node.type !== "ImportDeclaration" &&
      node.type !== "ExportNamedDeclaration" &&
      node.type !== "ExportAllDeclaration"
    )
      continue;
    if (!node.source || (node.type === "ExportNamedDeclaration" && node.exportKind === "type"))
      continue;
    if (node.type === "ExportAllDeclaration" && (!exported || node.exported || name === "default"))
      continue;
    const targetName = reexportedName(node, name, exported, exportedImports);
    if (targetName === undefined) continue;
    const target = resolveProjectModule(ctx, file, node.source.value);
    if (!target) continue;
    const parsed = parseScriptSync(target, readProjectFile(ctx.fs, target));
    if (parsed.errors.length) continue;
    if (
      createsProvider(parsed.program, targetName, true) ||
      isProviderBinding(ctx, target, parsed.program, targetName, visited, true)
    )
      return true;
  }
  return false;
}

// The name `node` imports or re-exports for `name`, or undefined when it binds nothing for it.
// A string-literal name (`import { "a" as b }`) can never lead to a provider, so it gives none.
function reexportedName(
  node: NodeOf<"ImportDeclaration" | "ExportNamedDeclaration" | "ExportAllDeclaration">,
  name: string,
  exported: boolean,
  exportedImports: Set<string>,
): string | undefined {
  if (node.type === "ExportAllDeclaration") return name;
  if (node.type === "ImportDeclaration") {
    const binding = node.specifiers.find(
      (item) =>
        (item.type === "ImportSpecifier" || item.type === "ImportDefaultSpecifier") &&
        (exported ? exportedImports.has(item.local.name) : item.local.name === name),
    );
    if (binding?.type === "ImportDefaultSpecifier") return "default";
    return binding?.type === "ImportSpecifier" && binding.imported.type === "Identifier"
      ? binding.imported.name
      : undefined;
  }
  const binding = node.specifiers.find(
    (item) => item.exportKind !== "type" && moduleExportName(item.exported) === name,
  );
  return binding?.local.type === "Identifier" ? binding.local.name : undefined;
}
