import { createHash } from "node:crypto";
import { dirname, join } from "pathe";
import { createRule, type RuleContext } from "../../../core/index.js";
import {
  TYPE_AND_PARENS,
  isNodeOf,
  staticString,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import { analyzeScript, scopeDialect } from "../../../core/internal/script-scope.js";
import { diagnostics } from "../diagnostics.js";
import { readCanonicalOptions, type CanonicalHelper } from "./canonical-options.js";

const ruleId = "typescript/strict/no-divergent-guards";

const sourceFile = /\.(?:[cm]?[jt]sx?)$/;
const declarationFile = /\.d\.[cm]?ts$/;
const testPath = /(?:^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const equality = new Set(["===", "!==", "==", "!="]);
const inputWitnesses = [
  undefined,
  null,
  false,
  true,
  0,
  1,
  0n,
  1n,
  "",
  "x",
  Symbol(),
  [],
  {},
  () => {},
] as const;
const allInputs = (1 << inputWitnesses.length) - 1;

interface Check {
  text: string;
  accepted: number;
}

interface Guard {
  file: string;
  relativePath: string;
  name: string;
  /** Parameter and return type syntax: guards with different signatures are different functions. */
  signature: string;
  checks: Check[];
  accepted: number;
  namedExport: boolean;
  nameStart: number;
  nameEnd: number;
}

type GuardIndex = Map<string, Guard[]>;

export const noDivergentGuards = createRule({
  meta: {
    id: ruleId,
    title: "Same-name guards that accept different inputs",
    description:
      "Report a module-level guard that shares its name and signature with guards elsewhere in the project but checks different things, such as an `isRecord` that accepts arrays next to one that rejects them. It also reads test files. Opt-in: no Preset turns it on.",
    why: "Two guards with one name read as one contract. When one accepts an array or `undefined` that the other rejects, the same value passes in one package and fails in the next, and a test that defines its own copy checks a contract the code does not have. Doctor reads only guards made of conjuncts it understands, such as `typeof`, null checks and `Array.isArray`, so a guard it cannot read is never reported.",
    recommendedReplacement:
      "Use the same guard where the contract should match. Import the reference if it is available, or share a common implementation. If the difference is on purpose, give the function a name that says what it accepts.",
    examples: [
      {
        title: "Test guard that accepts arrays",
        language: "ts",
        invalid:
          "// test/replies.test.ts\nconst isRecord = (value: unknown): value is Record<string, unknown> =>\n  typeof value === 'object' && value !== null\n\n// src/object.ts rejects arrays\nexport const isRecord = (value: unknown): value is Record<string, unknown> =>\n  typeof value === 'object' && value !== null && !Array.isArray(value)",
        valid: "// test/replies.test.ts\nimport { isRecord } from '../src/object.js'",
      },
    ],
    category: "strict",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: false,
    includeTestFiles: true,
    reportScope: "project",
    cacheScope: "none",
    requires: { script: true, crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["ast"],
    cost: "large",
    aiGeneratedCodeRisk: "high",
  },
  validateOptions: (options) => readCanonicalOptions(ruleId, options),
  async create(ctx) {
    const { canonical } = readCanonicalOptions(ruleId, ctx.options);
    if (!sourceFile.test(ctx.file.path) || declarationFile.test(ctx.file.path)) return;
    const own = readGuards(ctx.file.path, ctx.project.root, ctx.file.text);
    if (!own.length) return;
    const index = await guardIndex(ctx);
    return {
      Program() {
        for (const guard of own) reportDivergence(ctx, guard, index, canonical);
      },
    };
  },
});

function guardIndex(ctx: RuleContext): Promise<GuardIndex> {
  const key = "typescript:guard-index";
  const cached = ctx.cache.get<Promise<GuardIndex>>(key);
  if (cached) return cached;
  const built = buildIndex(ctx);
  ctx.cache.set(key, built);
  return built;
}

async function buildIndex(ctx: RuleContext): Promise<GuardIndex> {
  const index: GuardIndex = new Map();
  const { files } = await ctx.inventory.importGraph();
  for (const file of files) {
    if (!sourceFile.test(file) || declarationFile.test(file)) continue;
    if (testPath.test(file.slice(ctx.project.root.length + 1))) continue;
    const text = ctx.fs.readText(file);
    if (text === undefined) continue;
    for (const guard of readGuards(file, ctx.project.root, text)) {
      const entry = index.get(guard.name);
      if (entry) entry.push(guard);
      else index.set(guard.name, [guard]);
    }
  }
  return index;
}

function reportDivergence(
  ctx: RuleContext,
  guard: Guard,
  index: GuardIndex,
  canonical: readonly CanonicalHelper[],
): void {
  const peers = (index.get(guard.name) ?? []).filter(
    (other) => other.signature === guard.signature,
  );
  if (!peers.length) return;
  const named = canonical.find((entry) => peers.some((peer) => isCanonical(entry, peer)));
  const kept = named && peers.find((peer) => isCanonical(named, peer));
  const groups = contractGroups(peers);
  const tied = groups.filter((group) => group.length === groups[0].length);
  const majority = kept
    ? groups.find((group) => group.includes(kept))
    : tied.length === 1
      ? tied[0]
      : undefined;
  if (!majority) return reportNoMajority(ctx, guard, groups);
  if (majority[0].accepted === guard.accepted) return;
  const candidates = kept
    ? [kept]
    : majority.toSorted((left, right) => left.relativePath.localeCompare(right.relativePath));
  const ownerPackage = packageRoot(ctx, guard.file);
  const importable = candidates.find(
    (other) => other.namedExport && packageRoot(ctx, other.file) === ownerPackage,
  );
  const reference = importable ?? candidates[0];
  const configuredImport = reference === kept ? named?.import : undefined;
  const missing = failingChecks(reference, guard.accepted);
  const extra = failingChecks(guard, reference.accepted);
  const ownChecks = guard.checks.map(({ text }) => text);
  const referenceChecks = reference.checks.map(({ text }) => text);

  const referenceText = ctx.fs.readText(reference.file);
  const referenceRange =
    referenceText === undefined
      ? undefined
      : ctx.helpers.rangeFromOffsets(
          reference.file,
          referenceText,
          reference.nameStart,
          reference.nameEnd,
        );
  const place = `${reference.relativePath}${referenceRange ? `:${referenceRange.line}` : ""}`;
  const range = ctx.helpers.rangeFromOffsets(
    ctx.file.path,
    ctx.file.text,
    guard.nameStart,
    guard.nameEnd,
  );
  const difference = [
    missing.length ? `does not check ${list(missing)}` : "",
    extra.length ? `also checks ${list(extra)}` : "",
  ].filter(Boolean);
  ctx.report(
    diagnostics.TS0024({
      why: `\`${guard.name}\` ${difference.join(" and ")}, unlike the reference guard \`${reference.name}\` in ${place}. A value can pass one and fail the other, and nothing in either name says so.`,
      fix: `${
        configuredImport
          ? `Import \`${reference.name}\` from "${configuredImport}" instead of defining it again.`
          : importable
            ? `Import \`${reference.name}\` from ${place} instead of defining it again.`
            : `Align this guard with \`${reference.name}\` in ${place}, or move the shared implementation somewhere both files can use it.`
      } If this guard should accept different values, rename it for what it accepts.`,
    }),
    {
      file: ctx.file.path,
      range,
      confidence: "heuristic-high",
      fingerprint: createHash("sha256")
        .update(`${ruleId}\0${guard.relativePath}\0${guard.name}\0${ownChecks.join("\0")}`)
        .digest("hex"),
      related: referenceRange
        ? [
            {
              file: reference.file,
              range: referenceRange,
              message: `\`${reference.name}\` checks ${list(referenceChecks)}`,
            },
          ]
        : [],
      data: {
        name: guard.name,
        reference: { file: reference.relativePath, name: reference.name },
        missing,
        extra,
      },
      evidence: [
        {
          kind: "ast",
          file: ctx.file.path,
          range,
          summary: `Checks ${list(ownChecks)}; the guard of the same name in ${place} checks ${list(referenceChecks)}.`,
        },
      ],
    },
  );
}

function packageRoot(ctx: RuleContext, file: string): string {
  const root = ctx.project.root;
  const relativeDirectories = file
    .slice(root.length + 1)
    .split("/")
    .slice(0, -1);
  for (let directory = dirname(file); relativeDirectories.length; directory = dirname(directory)) {
    if (ctx.fs.exists(join(directory, "package.json"))) return directory;
    relativeDirectories.pop();
  }
  return root;
}

function failingChecks(guard: Guard, accepted: number): string[] {
  return [
    ...new Set(guard.checks.filter((check) => accepted & ~check.accepted).map(({ text }) => text)),
  ];
}

function isCanonical(entry: CanonicalHelper, guard: Guard): boolean {
  return entry.name === guard.name && entry.file === guard.relativePath;
}

/** Same-name source guards grouped by what they accept, largest group first. */
function contractGroups(guards: readonly Guard[]): Guard[][] {
  const groups = new Map<number, Guard[]>();
  for (const guard of guards) {
    const group = groups.get(guard.accepted);
    if (group) group.push(guard);
    else groups.set(guard.accepted, [guard]);
  }
  return [...groups.values()].toSorted((a, b) => b.length - a.length);
}

/** Two contracts share the top count, so no guard is the reference: report every one of them. */
function reportNoMajority(ctx: RuleContext, guard: Guard, groups: readonly Guard[][]): void {
  const contracts = groups.map((group) => ({
    checks: group[0].checks.map(({ text }) => text),
    guards: group.toSorted((left, right) => left.relativePath.localeCompare(right.relativePath)),
  }));
  const ownChecks = guard.checks.map(({ text }) => text);
  const total = groups.reduce((sum, group) => sum + group.length, 0);
  const split = contracts
    .map(({ checks, guards }) => `${guards.length} check ${list(checks)}`)
    .join(" and ");
  const range = ctx.helpers.rangeFromOffsets(
    ctx.file.path,
    ctx.file.text,
    guard.nameStart,
    guard.nameEnd,
  );
  const related = contracts
    .filter(({ guards }) => guards[0].accepted !== guard.accepted)
    .flatMap(({ guards: [other], checks }) => {
      const text = ctx.fs.readText(other.file);
      return text === undefined
        ? []
        : [
            {
              file: other.file,
              range: ctx.helpers.rangeFromOffsets(other.file, text, other.nameStart, other.nameEnd),
              message: `\`${other.name}\` checks ${list(checks)}`,
            },
          ];
    });
  ctx.report(
    diagnostics.TS0024({
      why: `\`${guard.name}\` has no majority contract: ${total} source guards of this name and signature split ${split}. None of them is the reference, so a value can pass one and fail another.`,
      fix: `Pick one contract and make every \`${guard.name}\` match it, then share one implementation. To record the choice, name the guard to keep in this rule's \`canonical\` option. If a guard should accept different values, rename it for what it accepts.`,
    }),
    {
      file: ctx.file.path,
      range,
      confidence: "heuristic-high",
      fingerprint: createHash("sha256")
        .update(`${ruleId}\0${guard.relativePath}\0${guard.name}\0${ownChecks.join("\0")}`)
        .digest("hex"),
      related,
      data: {
        name: guard.name,
        contracts: contracts.map(({ checks, guards }) => ({
          checks,
          files: guards.map(({ relativePath }) => relativePath),
        })),
      },
      evidence: [
        {
          kind: "ast",
          file: ctx.file.path,
          range,
          summary: `Checks ${list(ownChecks)}; source guards of the same name split ${split}.`,
        },
      ],
    },
  );
}

function list(atoms: readonly string[]): string {
  return atoms.map((atom) => `\`${atom}\``).join(", ");
}

/** The module-level guards of one file: one parameter, and a body that is one `&&` chain of known checks. */
function readGuards(file: string, root: string, text: string): Guard[] {
  const scope = analyzeScript(text, scopeDialect(file, true));
  if (!scope) return [];
  const isGlobal = (id: NodeOf<"Identifier">) => !scope.references.get(id)?.resolved?.defs.length;
  const relativePath = file.slice(root.length + 1);
  const guards: Guard[] = [];
  for (const statement of scope.ast.body) {
    const declaration =
      (statement.type === "ExportNamedDeclaration" ||
        statement.type === "ExportDefaultDeclaration") &&
      "declaration" in statement
        ? statement.declaration
        : statement;
    if (!declaration) continue;
    for (const { fn, id } of declaredFunctions(declaration)) {
      const parameter = fn.params.length === 1 ? fn.params[0] : undefined;
      if (parameter?.type !== "Identifier" || fn.async || ("generator" in fn && fn.generator))
        continue;
      const returned = returnedExpression(fn);
      const checks = returned && conjuncts(returned, parameter.name, isGlobal);
      if (!checks?.length) continue;
      guards.push({
        file,
        relativePath,
        name: id.name,
        signature: signatureOf(fn, parameter),
        checks,
        accepted: checks.reduce((accepted, check) => accepted & check.accepted, allInputs),
        namedExport: statement.type === "ExportNamedDeclaration",
        nameStart: id.start,
        nameEnd: id.end,
      });
    }
  }
  return guards;
}

type FunctionLike = NodeOf<
  "FunctionDeclaration" | "ArrowFunctionExpression" | "FunctionExpression"
>;

function declaredFunctions(
  declaration: Node,
): Array<{ fn: FunctionLike; id: NodeOf<"Identifier"> }> {
  if (declaration.type === "FunctionDeclaration") {
    return declaration.id ? [{ fn: declaration, id: declaration.id }] : [];
  }
  if (declaration.type !== "VariableDeclaration") return [];
  return declaration.declarations.flatMap(({ id, init }) =>
    id.type === "Identifier" &&
    (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression")
      ? [{ fn: init, id }]
      : [],
  );
}

function signatureOf(fn: FunctionLike, parameter: NodeOf<"Identifier">): string {
  const annotation: unknown = Reflect.get(parameter, "typeAnnotation");
  const optional = Boolean(Reflect.get(parameter, "optional"));
  const returnType = fn.returnType;
  const predicate = returnType?.typeAnnotation;
  const result =
    predicate?.type === "TSTypePredicate" &&
    predicate.parameterName.type === "Identifier" &&
    predicate.parameterName.name === parameter.name
      ? [predicate.asserts ? "asserts" : "is", predicate.typeAnnotation]
      : returnType;
  return JSON.stringify(
    [optional, annotation, fn.typeParameters, result],
    (key, value: unknown) => {
      if (key === "start" || key === "end" || key === "range" || key === "loc") return undefined;
      return typeof value === "bigint" ? value.toString() : value;
    },
  );
}

function returnedExpression(fn: FunctionLike): Node | undefined {
  const { body } = fn;
  if (!body) return undefined;
  if (body.type !== "BlockStatement") return body;
  const [only] = body.body;
  return body.body.length === 1 && only.type === "ReturnStatement"
    ? (only.argument ?? undefined)
    : undefined;
}

type GlobalReference = (id: NodeOf<"Identifier">) => boolean;

/** Reads each `&&` operand as a check on `value`, or skips the guard if one is unknown. */
function conjuncts(
  expression: Node,
  parameter: string,
  isGlobal: GlobalReference,
): Check[] | undefined {
  const node = unwrapExpression(expression, TYPE_AND_PARENS);
  if (node.type === "LogicalExpression" && node.operator === "&&") {
    const left = conjuncts(node.left, parameter, isGlobal);
    const right = conjuncts(node.right, parameter, isGlobal);
    return left && right ? [...left, ...right] : undefined;
  }
  const check = checkOf(node, parameter, isGlobal);
  return check ? [check] : undefined;
}

function check(text: string, passes: (input: (typeof inputWitnesses)[number]) => boolean): Check {
  let accepted = 0;
  for (const [index, input] of inputWitnesses.entries()) {
    if (passes(input)) accepted |= 1 << index;
  }
  return { text, accepted };
}

function checkOf(node: Node, parameter: string, isGlobal: GlobalReference): Check | undefined {
  const isParameter = (candidate: Node | null | undefined) => {
    const inner = unwrapExpression(candidate, TYPE_AND_PARENS);
    return inner?.type === "Identifier" && inner.name === parameter;
  };
  if (isParameter(node)) return check("value", Boolean);
  if (node.type === "UnaryExpression" && node.operator === "!") {
    const inner = unwrapExpression(node.argument, TYPE_AND_PARENS);
    return isArrayCheck(inner, isParameter, isGlobal)
      ? check("!Array.isArray(value)", (input) => !Array.isArray(input))
      : undefined;
  }
  if (isArrayCheck(node, isParameter, isGlobal))
    return check("Array.isArray(value)", Array.isArray);
  if (node.type !== "BinaryExpression" || !equality.has(node.operator)) return undefined;
  const negated = node.operator === "!==" || node.operator === "!=";
  const loose = node.operator === "==" || node.operator === "!=";
  const sides: Array<[Node, Node]> = [
    [node.left, node.right],
    [node.right, node.left],
  ];
  for (const [subject, other] of sides) {
    const left = unwrapExpression(subject, TYPE_AND_PARENS);
    const right = unwrapExpression(other, TYPE_AND_PARENS);
    if (
      isNodeOf(left, "UnaryExpression") &&
      left.operator === "typeof" &&
      isParameter(left.argument)
    ) {
      const kind = staticString(right, TYPE_AND_PARENS);
      if (kind !== undefined)
        return check(
          `typeof value ${node.operator} ${JSON.stringify(kind)}`,
          (input) => (typeof input === kind) !== negated,
        );
    }
    if (isParameter(left)) {
      const isNull = isNodeOf(right, "Literal") && right.value === null && right.raw === "null";
      const isUndefined =
        isNodeOf(right, "Identifier") && right.name === "undefined" && isGlobal(right);
      if (isNull || isUndefined) {
        const target = isNull ? null : undefined;
        return check(
          `value ${node.operator} ${target}`,
          (input) => (loose ? input === null || input === undefined : input === target) !== negated,
        );
      }
    }
  }
  return undefined;
}

function isArrayCheck(
  node: Node | undefined,
  isParameter: (candidate: Node | null | undefined) => boolean,
  isGlobal: GlobalReference,
): boolean {
  if (node?.type !== "CallExpression" || node.arguments.length !== 1) return false;
  const { callee } = node;
  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    callee.object.name === "Array" &&
    isGlobal(callee.object) &&
    callee.property.type === "Identifier" &&
    callee.property.name === "isArray" &&
    isParameter(node.arguments[0])
  );
}
