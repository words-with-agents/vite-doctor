import { relative } from "pathe";
import { createRule, type RuleContext, type SourceRange } from "../../../core/index.js";
import { walk, type Node } from "../../../core/ast.js";
import { parseScript } from "../../../core/internal/script.js";
import { diagnostics } from "../diagnostics.js";
import { isConstAssertion } from "./shared.js";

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
  typed: boolean;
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
      "Report a hand-typed array of three or more string literals that equals the members of an exported string union, string enum, or `as const` object or tuple, or lacks exactly one of them.",
    why: "A list typed out next to the union it repeats drifts: adding a member to the union leaves the list behind, and nothing fails. A list that already omits one member shows the drift has happened. The list and the union are one fact written twice, so derive one from the other and the type checker keeps them equal.",
    recommendedReplacement:
      "Derive the list from its source: `Object.values(Enum)`, `Object.keys(table) as (keyof typeof table)[]`, or the exported `as const` tuple. For a union, declare the values once as an `as const` tuple and derive the union from it.",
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
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vite-doctor.onmax.me/typescript#restated-unions",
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
        const sources: ListSource[] = [];
        const lists: RestatedList[] = [];
        for (const file of await ctx.inventory.sourcePaths()) {
          if (!sourceFile.test(file) || generatedFile.test(relative(ctx.project.root, file)))
            continue;
          const text = ctx.fs.readText(file);
          if (!text?.includes("'") && !text?.includes('"')) continue;
          const program = parseScript(file, text);
          if (!program) continue;
          for (const statement of program.body) sources.push(...exportedSources(file, statement));
          collectLists(file, program, lists);
        }
        for (const list of lists) {
          const found = sources.flatMap((source) => matchSource(source, list));
          // A drifted list is a guess about intent: it needs one unambiguous source, and an exact
          // match elsewhere means the list is a copy of that one instead.
          const exact = found.filter(({ missing }) => missing === undefined);
          const matches = exact.length ? exact : found.length === 1 ? found : [];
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

function exportedSources(file: string, statement: Node): ListSource[] {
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
    const members = stringMembers(
      declaration.body.members.map((member) => stringValue(member.initializer)),
    );
    return members ? [{ ...located, kind: "enum", name: declaration.id.name, members }] : [];
  }
  if (declaration.type !== "VariableDeclaration" || declaration.kind !== "const") return [];
  return declaration.declarations.flatMap((declarator): ListSource[] => {
    const init = declarator.init;
    if (declarator.id.type !== "Identifier" || init?.type !== "TSAsExpression") return [];
    if (!isConstAssertion(init)) return [];
    const name = declarator.id.name;
    const value = init.expression;
    if (value.type === "ArrayExpression") {
      const members = stringMembers(value.elements.map(stringValue));
      return members ? [{ ...located, kind: "tuple", name, members }] : [];
    }
    if (value.type !== "ObjectExpression") return [];
    const keys: (string | undefined)[] = [];
    for (const property of value.properties) {
      if (property.type !== "Property" || property.computed) return [];
      keys.push(property.key.type === "Identifier" ? property.key.name : stringValue(property.key));
    }
    const members = stringMembers(keys);
    return members ? [{ ...located, kind: "object", name, members }] : [];
  });
}

function collectLists(file: string, program: Node, lists: RestatedList[]): void {
  walk(program, (node, parent) => {
    if (node.type !== "ArrayExpression") return;
    if (parent?.type === "TSAsExpression" && isConstAssertion(parent)) return;
    const members = stringMembers(node.elements.map(stringValue));
    if (!members) return;
    const typed =
      parent?.type === "TSSatisfiesExpression" ||
      (parent?.type === "VariableDeclarator" && !!parent.id.typeAnnotation);
    lists.push({ file, start: node.start, end: node.end, members, typed });
  });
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
  if (source.kind === "tuple") return `\`${source.name}\` itself`;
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
  const typedHint =
    !list.typed && matches.every(({ source }) => source.kind === "union")
      ? " If the union must stay as written, add `satisfies readonly " +
        `${matches[0].source.name}[]` +
        "` so a removed member fails type checking."
      : "";
  const location = range(ctx, list);
  ctx.report(
    diagnostics.TS0036({
      why: `This list ${named.join(" and ")}. The list and its source are one fact typed twice, so a member added to the source does not reach this list${exact ? "" : ". If the omission is deliberate, this list is a subset: name it with a type so the intent is checked"}.${alone ? "" : " More than one declaration matches, so Doctor does not pick one."}`,
      fix: `Derive the list from ${matches.map(derive).join(" or ")} instead of retyping it.${typedHint}`,
    }),
    {
      ruleId,
      severity: ctx.severity,
      category: "evidence",
      file: list.file,
      range: location,
      confidence: exact && alone ? "heuristic-high" : "heuristic-medium",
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
