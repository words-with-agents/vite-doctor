import { relative } from "pathe";
import { createRule, type RuleContext, type SourceRange } from "../../../core/index.js";
import { PARENS, unwrapExpression, walk, type Node } from "../../../core/ast.js";
import { keepsFindingsIn } from "../../../core/internal/rule-execution.js";
import { parseScript } from "../../../core/internal/script.js";
import { diagnostics } from "../diagnostics.js";
import { isConstAssertion, isTypeAssertion } from "./shared.js";

const ruleId = "typescript/evidence/no-restated-union";
const minimumMembers = 3;
const driftMinimumMembers = 5;
const sourceFile = /\.(?:[cm]?ts|tsx)$/i;
const generatedFile = /\.d\.[cm]?ts$|\.generated\.|(?:^|\/)(?:generated|\.nuxt|\.output|dist)\//;

type SourceKind = "union" | "enum" | "object" | "tuple";

interface Located {
  file: string;
  start: number;
  end: number;
}

interface ListSource extends Located {
  kind: SourceKind;
  name: string;
  members: ReadonlySet<string>;
}

interface RestatedList extends Located {
  members: ReadonlySet<string>;
  name?: string;
  annotations: readonly Node[];
}

interface SourceMatch {
  source: ListSource;
  missing?: string;
}

export const noRestatedUnion = createRule({
  meta: {
    id: ruleId,
    title: "Derive a list from the union it restates",
    description:
      "Report a hand-typed array of three or more string literals that matches a related exported string union, string enum, or `as const` object or tuple, or may have drifted from it by one member.",
    why: "When a declaration and a list represent the same contract, adding a member to the declaration can leave the list behind without a type error. Derive one from the other so they stay in sync.",
    recommendedReplacement:
      "If the list and declaration should stay in sync, derive one from the other without changing list order, multiplicity, or mutability.",
    examples: [
      {
        title: "Derive the list instead of retyping the union",
        language: "ts",
        filename: "src/roles.ts",
        invalid:
          "export type Role = 'admin' | 'editor' | 'viewer'\nexport const roles = ['admin', 'editor', 'viewer']",
        valid:
          "export const roles = ['admin', 'editor', 'viewer'] as const\nexport type Role = (typeof roles)[number]",
      },
    ],
    category: "evidence",
    severity: "info",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript#restated-unions",
    execution: "workspace",
    cacheScope: "none",
    requires: { crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["ast"],
    cost: "medium",
  },
  create(ctx) {
    return {
      async onWorkspaceEnd() {
        const sources = new Map<string, ListSource[]>();
        const lists: RestatedList[] = [];
        const imports = new Map<string, Map<string, Set<string>>>();
        const graph = await ctx.inventory.importGraph();
        const paths = await ctx.inventory.sourcePaths();
        // A finding is located at the list and at its declarations, so a scoped run keeps lists in a
        // reported file or in one that imports it. Each still compares against everything it imports.
        const listFiles = new Set<string>();
        for (const file of paths) {
          if (!keepsFindingsIn(ctx, file)) continue;
          listFiles.add(file);
          for (const edge of graph.importersOf(file))
            if (edge.kind === "import") listFiles.add(edge.from);
        }
        const declarationFiles = new Set(listFiles);
        for (const file of listFiles)
          for (const edge of graph.importsOf(file))
            if (edge.kind === "import" && edge.to) declarationFiles.add(edge.to);
        for (const file of paths) {
          if (!declarationFiles.has(file)) continue;
          if (!sourceFile.test(file) || generatedFile.test(relative(ctx.project.root, file)))
            continue;
          const text = ctx.fs.readText(file);
          if (!text?.includes("'") && !text?.includes('"')) continue;
          const program = parseScript(file, text);
          if (!program) continue;
          const merged = namespaceNames(program.body);
          sources.set(
            file,
            program.body.flatMap((statement) => exportedSources(file, statement, merged)),
          );
          if (!listFiles.has(file)) continue;
          collectLists(file, program, lists);
          const targets = new Map(
            graph
              .importsOf(file)
              .filter((edge) => edge.kind === "import")
              .map((edge) => [edge.specifier, edge.to]),
          );
          for (const statement of program.body) {
            if (statement.type !== "ImportDeclaration") continue;
            const target = targets.get(statement.source.value);
            if (!target) continue;
            let byTarget = imports.get(file);
            if (!byTarget) imports.set(file, (byTarget = new Map()));
            let names = byTarget.get(target);
            if (!names) byTarget.set(target, (names = new Set()));
            for (const specifier of statement.specifiers) {
              if (specifier.type === "ImportSpecifier")
                names.add(
                  specifier.imported.type === "Identifier"
                    ? specifier.imported.name
                    : specifier.imported.value,
                );
            }
          }
        }
        const order = new Map([...sources.keys()].map((file, index) => [file, index]));
        const related = new Map<string, ListSource[]>();
        for (const file of new Set(lists.map((list) => list.file))) {
          const byTarget = imports.get(file);
          related.set(
            file,
            [...new Set([file, ...(byTarget?.keys() ?? [])])]
              .filter((target) => order.has(target))
              .sort((a, b) => order.get(a)! - order.get(b)!)
              .flatMap((target) =>
                sources
                  .get(target)!
                  .filter((source) => target === file || byTarget?.get(target)?.has(source.name)),
              ),
          );
        }
        for (const list of lists) {
          const found = related.get(list.file)!.flatMap((source) =>
            list.file !== source.file || sameFileLink(list, source)
              ? matchSource(source, list).filter(
                  // An import only shows the file knows the union; a drift claim also needs the list's name to tie to it.
                  ({ missing }) => missing === undefined || nameLink(list, source),
                )
              : [],
          );
          // A drifted list is a guess about intent: it needs one unambiguous source, and an exact
          // match elsewhere means the list is a copy of that one instead.
          const exact = found.filter(({ missing }) => missing === undefined);
          const matches = exact.length
            ? exact
            : found.length === 1 && !list.annotations.length
              ? found
              : [];
          if (matches.length) report(ctx, list, matches);
        }
      },
    };
  },
});

function matchSource(source: ListSource, list: RestatedList): SourceMatch[] {
  if (source.members.size === list.members.size) {
    return [...list.members].every((member) => source.members.has(member)) ? [{ source }] : [];
  }
  // Below five members a list missing one is usually a deliberate subset, not drift.
  if (source.members.size < driftMinimumMembers || source.members.size !== list.members.size + 1)
    return [];
  if (![...list.members].every((member) => source.members.has(member))) return [];
  return [{ source, missing: [...source.members].find((member) => !list.members.has(member)) }];
}

function stringValue(node: Node | null | undefined): string | undefined {
  return node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
}

function stringMembers(values: readonly (string | undefined)[]): Set<string> | undefined {
  const members = new Set<string>();
  for (const value of values) {
    if (value === undefined) return undefined;
    members.add(value);
  }
  return members.size >= minimumMembers ? members : undefined;
}

function namespaceNames(body: readonly Node[]): Set<string> {
  const names = new Set<string>();
  for (const statement of body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type === "TSModuleDeclaration" && declaration.id.type === "Identifier")
      names.add(declaration.id.name);
  }
  return names;
}

function valueWrapper(
  node: Node,
): node is Extract<
  Node,
  { type: "ParenthesizedExpression" | "TSSatisfiesExpression" | "TSNonNullExpression" }
> {
  return (
    node.type === "ParenthesizedExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression"
  );
}

function exportedSources(file: string, statement: Node, merged: ReadonlySet<string>): ListSource[] {
  if (statement.type !== "ExportNamedDeclaration" || !statement.declaration) return [];
  const declaration = statement.declaration;
  const located = { file, start: declaration.start, end: declaration.end };
  if (declaration.type === "TSTypeAliasDeclaration") {
    const union = declaration.typeAnnotation;
    if (union.type !== "TSUnionType") return [];
    const members = stringMembers(
      union.types.map((member) =>
        member.type === "TSLiteralType" ? stringValue(member.literal) : undefined,
      ),
    );
    return members ? [{ ...located, kind: "union", name: declaration.id.name, members }] : [];
  }
  if (declaration.type === "TSEnumDeclaration") {
    // `Object.values` rejects a `const enum`, and a merged namespace adds values the enum lacks.
    if (declaration.const || declaration.declare || merged.has(declaration.id.name)) return [];
    const members = stringMembers(
      declaration.body.members.map((member) => stringValue(member.initializer)),
    );
    return members ? [{ ...located, kind: "enum", name: declaration.id.name, members }] : [];
  }
  if (declaration.type !== "VariableDeclaration" || declaration.kind !== "const") return [];
  return declaration.declarations.flatMap((declarator): ListSource[] => {
    let init = declarator.init;
    if (declarator.id.type !== "Identifier") return [];
    while (init && valueWrapper(init)) init = init.expression;
    if (!isTypeAssertion(init) || !isConstAssertion(init)) return [];
    const name = declarator.id.name;
    const value = unwrapExpression(init.expression, PARENS);
    if (value.type === "ArrayExpression") {
      const members = stringMembers(value.elements.map(stringValue));
      return members?.size === value.elements.length
        ? [{ ...located, kind: "tuple", name, members }]
        : [];
    }
    if (value.type !== "ObjectExpression") return [];
    const keys: (string | undefined)[] = [];
    for (const property of value.properties) {
      if (property.type !== "Property" || property.computed) return [];
      const key =
        property.key.type === "Identifier" ? property.key.name : stringValue(property.key);
      if (key === "__proto__") return [];
      keys.push(key);
    }
    const members = stringMembers(keys);
    return members ? [{ ...located, kind: "object", name, members }] : [];
  });
}

function collectLists(file: string, program: Node, lists: RestatedList[]): void {
  const tuples = new Set<Node>();
  const branches = new Set<Node>();
  const context = new Map<Node, { name?: string; annotations: readonly Node[] }>();
  walk(program, (node) => {
    const info = context.get(node) ?? { annotations: [] };
    // A conditional's branch is one state of a value, not the whole contract.
    if (node.type === "ConditionalExpression") {
      branches.add(node.consequent);
      branches.add(node.alternate);
    }
    if (branches.has(node) && (valueWrapper(node) || isTypeAssertion(node)))
      branches.add(node.expression);
    if (node.type === "VariableDeclarator" && node.init && node.id.type === "Identifier") {
      const annotation = node.id.typeAnnotation?.typeAnnotation;
      context.set(node.init, { name: node.id.name, annotations: annotation ? [annotation] : [] });
    } else if (valueWrapper(node) || isTypeAssertion(node)) {
      const annotation = "typeAnnotation" in node ? node.typeAnnotation : undefined;
      context.set(
        node.expression,
        annotation ? { ...info, annotations: [...info.annotations, annotation] } : info,
      );
      if ((isTypeAssertion(node) && isConstAssertion(node)) || tuples.has(node))
        tuples.add(node.expression);
    }
    if (node.type !== "ArrayExpression" || tuples.has(node) || branches.has(node)) return;
    const members = stringMembers(node.elements.map(stringValue));
    // A repeated member makes the set comparison blind to what the list holds.
    if (!members || members.size !== node.elements.length) return;
    lists.push({ file, start: node.start, end: node.end, members, ...info });
  });
}

function hasElementType(annotation: Node, name: string): boolean {
  if (annotation.type === "TSTypeOperator" && annotation.operator === "readonly")
    return hasElementType(annotation.typeAnnotation, name);
  const element =
    annotation.type === "TSArrayType"
      ? annotation.elementType
      : annotation.type === "TSTypeReference" &&
          annotation.typeName.type === "Identifier" &&
          (annotation.typeName.name === "Array" || annotation.typeName.name === "ReadonlyArray")
        ? annotation.typeArguments?.params[0]
        : undefined;
  return (
    element?.type === "TSTypeReference" &&
    element.typeName.type === "Identifier" &&
    element.typeName.name === name
  );
}

function sameFileLink(list: RestatedList, source: ListSource): boolean {
  if (source.kind === "union" && list.annotations.some((type) => hasElementType(type, source.name)))
    return true;
  return nameLink(list, source);
}

function nameLink(list: RestatedList, source: ListSource): boolean {
  const name = list.name?.replaceAll("_", "").toLowerCase();
  const base = source.name.replaceAll("_", "").toLowerCase();
  return [base, `${base}s`, `${base}es`].some((stem) =>
    ["", "options", "values", "names", "keys", "list"].some((suffix) => name === stem + suffix),
  );
}

function describe(ctx: RuleContext, location: Located): string {
  return relative(ctx.project.root, location.file);
}

function range(ctx: RuleContext, location: Located): SourceRange {
  return ctx.helpers.rangeFromOffsets(
    location.file,
    ctx.fs.readText(location.file) ?? "",
    location.start,
    location.end,
  );
}

function derive({ source }: SourceMatch): string {
  if (source.kind === "enum") return `\`Object.values(${source.name})\``;
  if (source.kind === "object")
    return `\`Object.keys(${source.name}) as (keyof typeof ${source.name})[]\``;
  if (source.kind === "tuple") return `\`[...${source.name}]\``;
  return `an \`as const\` tuple that \`${source.name}\` derives from with \`(typeof tuple)[number]\``;
}

function report(ctx: RuleContext, list: RestatedList, matches: SourceMatch[]) {
  const named = matches.map(({ source, missing }) => {
    const label = {
      union: "union type",
      enum: "enum",
      object: "`as const` object",
      tuple: "`as const` tuple",
    }[source.kind];
    const where = `${label} \`${source.name}\` in ${describe(ctx, source)}`;
    return missing === undefined
      ? `equals the members of ${where}`
      : `lacks "${missing}", the one member of ${where} it does not repeat`;
  });
  const exact = matches.every(({ missing }) => missing === undefined);
  const alone = matches.length === 1;
  const location = range(ctx, list);
  ctx.report(
    diagnostics.TS0036({
      why: `This list ${named.join(" and ")}. If it is meant to follow that declaration, writing the members separately lets the list drift.${exact ? "" : " If the omission is deliberate, name the subset with a type so its intent is checked."}${alone ? "" : " More than one declaration matches, so Doctor does not pick one."}`,
      fix: `If they represent the same contract, derive the list using ${matches.map(derive).join(" or ")}. Keep an independent mutable array and preserve its order and multiplicity unless intentionally changing them; set matching does not prove a direct replacement is equivalent.`,
    }),
    {
      ruleId,
      severity: ctx.severity,
      category: "evidence",
      file: list.file,
      range: location,
      related: matches.map(({ source }) => ({
        file: source.file,
        range: range(ctx, source),
        message: `Declares ${source.name}`,
      })),
      evidence: matches.map(({ source }) => ({
        kind: "ast" as const,
        file: source.file,
        range: range(ctx, source),
        summary: `${source.name} declares ${source.members.size} string members.`,
      })),
    },
  );
}
