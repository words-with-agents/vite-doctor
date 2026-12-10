import type { ExportSpecifier, ImportDeclarationSpecifier } from "oxc-parser";
import { isTypeSpecifier, owningPackage, type ModuleReference } from "./nitro-package.js";
import { createRule, report } from "./shared.js";

export const noV2Imports = createRule({
  meta: {
    id: "nitro/migration/no-v2-imports",
    title: "Replace Nitro 2 package imports",
    description:
      "Nitro 3 only. Reports imports and re-exports from nitropack, nitropack/*, nitro/rollup, and nitro/deps/*.",
    why: "Nitro 3 is published as nitro with a smaller export map. nitropack specifiers resolve only if the old package is still installed, and then load Nitro 2 code next to Nitro 3. nitro/rollup and nitro/deps/* were removed from the export map.",
    recommendedReplacement:
      "nitropack and nitropack/config -> nitro (defineNitroConfig is now defineConfig). nitropack/types -> nitro/types. nitropack/core and nitro/rollup -> nitro/builder. nitropack/runtime -> the Nitro 3 subpath that owns the API, such as nitro/storage, nitro/runtime-config, nitro/cache, nitro/task, nitro/h3, or nitro. nitropack/kit and nitropack/presets have no direct replacement. nitro/deps/x -> import x directly.",
    category: "migration",
    severity: "error",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://nitro.build/docs/migration",
    requires: { script: true, nitro: true },
    applicability: {
      runtimes: { nitro: ">=3.0.0-0" },
      includePrerelease: true,
    },
  },
  create(ctx) {
    const owner = owningPackage(ctx);
    const supportsNitro2 =
      owner &&
      typeof owner.manifest.peerDependencies?.nitropack === "string" &&
      !ctx.project.nitropackReplacementRoots?.has(owner.dir);
    const visit = (node: ModuleReference) => {
      if (!node.source) return;
      const source = node.source.value;
      if (supportsNitro2 && (source === "nitropack" || source.startsWith("nitropack/"))) return;
      const replacement = v3Replacement(source, node);
      if (!replacement) return;
      report(
        ctx,
        node.source,
        "nitro/migration/no-v2-imports",
        "error",
        "migration",
        `${source} is not a supported Nitro 3 public import.`,
        replacement,
      );
    };
    return {
      ImportDeclaration: visit,
      ExportNamedDeclaration: visit,
      ExportAllDeclaration: visit,
    };
  },
});

/** The specifiers of an import or re-export; `export * from` has none. */
function specifiersOf(
  node: ModuleReference,
): readonly (ImportDeclarationSpecifier | ExportSpecifier)[] | undefined {
  return node.type === "ExportAllDeclaration" ? undefined : node.specifiers;
}

/** The imported name, or the local one when it is not an identifier: `"a" as b` gives `b`. */
function specifierName(specifier: ImportDeclarationSpecifier | ExportSpecifier) {
  if (specifier.type === "ImportSpecifier" && specifier.imported.type !== "Literal")
    return specifier.imported.name;
  return specifier.local.type === "Literal" ? undefined : specifier.local.name;
}

function v3Replacement(source: string, node: ModuleReference): string | null {
  if (source === "nitropack") return rootPackageReplacement(node);
  if (source === "nitropack/config") {
    const importsDefineNitroConfig = specifiersOf(node)?.some(
      (specifier) => specifierName(specifier) === "defineNitroConfig",
    );
    return importsDefineNitroConfig
      ? 'Replace defineNitroConfig with defineConfig and import it from "nitro".'
      : 'Import configuration APIs from "nitro".';
  }
  if (source === "nitropack/types") return 'Import types from "nitro/types".';
  if (source === "nitro/rollup" || source === "nitropack/core") {
    return 'Import builder APIs from "nitro/builder".';
  }
  if (source === "nitropack/kit" || source === "nitropack/presets") {
    return "Remove this import and migrate to a supported Nitro 3 API; this subpath has no direct replacement.";
  }
  if (source.startsWith("nitropack/runtime")) {
    return 'Import from the Nitro 3 subpath that owns the API, such as "nitro/storage", "nitro/runtime-config", "nitro/cache", "nitro/task", "nitro/h3", or "nitro".';
  }
  if (source.startsWith("nitro/deps/")) {
    return "Import the dependency directly; Nitro 3 removed nitro/deps subpaths.";
  }
  return null;
}

function rootPackageReplacement(node: ModuleReference): string {
  const typeOnlyDeclaration =
    (node.type === "ImportDeclaration" ? node.importKind : node.exportKind) === "type";
  const specifiers = specifiersOf(node);
  const typeImports = typeOnlyDeclaration || specifiers?.some(isTypeSpecifier);
  const valueImports =
    !typeOnlyDeclaration &&
    (specifiers?.length === 0 || specifiers?.some((specifier) => !isTypeSpecifier(specifier)));

  if (typeImports && valueImports) {
    return 'Import runtime values from "nitro" and types from "nitro/types".';
  }
  if (typeImports) return 'Import types from "nitro/types".';
  return 'Import from "nitro".';
}
