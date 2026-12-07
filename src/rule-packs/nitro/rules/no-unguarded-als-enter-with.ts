import { join } from "pathe";
import type { RuleContext } from "../../../core/index.js";
import { projectWorkspacePackages } from "../../../core/internal/applicability.js";
import { owningWorkspacePackage } from "../../../core/internal/workspace-packages.js";
import { createRule, report } from "./shared.js";
import { isRecord } from "../../../core/internal/utils.js";
import {
  parentOf,
  staticString,
  type Node,
  type NodeOf,
  type FunctionNode,
  isFunctionNode,
} from "../../../core/ast.js";

const RULE_ID = "nitro/cloudflare/no-unguarded-als-enterwith";
const CLOUDFLARE_PACKAGES = [
  "wrangler",
  "miniflare",
  "@cloudflare/workers-types",
  "@cloudflare/vite-plugin",
  "@cloudflare/vitest-pool-workers",
  "@cloudflare/vitest-plugin",
  "nitro-cloudflare-dev",
];
const CLOUDFLARE_KEYWORDS = new Set(["cloudflare", "cloudflare-workers", "workerd"]);
const WRANGLER_CONFIGS = ["wrangler.toml", "wrangler.json", "wrangler.jsonc"];
const HOST_CONFIGS = ["nitro", "nuxt", "vite"].flatMap((name) =>
  ["ts", "mts", "cts", "js", "mjs", "cjs"].map((extension) => `${name}.config.${extension}`),
);
const CLOUDFLARE_PRESET = /\bpreset\s*:\s*["'`]cloudflare/i;
const CLOUDFLARE_PRESET_ENV = /\bNITRO_PRESET=["']?cloudflare/i;
const CLOUDFLARE_MODULE = /\b(?:from|import|require)\s*\(?\s*["'`]cloudflare:/;
const ASYNC_LOCAL_STORAGE = /\bAsyncLocalStorage\b|\basync_hooks\b/;
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|e2e)\/|\.(?:spec|test)\.[cm]?[jt]sx?$/;

export const noUnguardedAlsEnterWith = createRule({
  meta: {
    id: RULE_ID,
    title: "Guard AsyncLocalStorage#enterWith on Cloudflare",
    category: "runtime",
    severity: "error",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://developers.cloudflare.com/workers/runtime-apis/nodejs/asynclocalstorage/",
    requires: { script: true, nitro: true },
    prefilter: { names: ["enterWith"] },
  },
  create(ctx) {
    if (TEST_FILE.test(ctx.file.relativePath.replace(/\\/g, "/"))) return;
    if (!ASYNC_LOCAL_STORAGE.test(ctx.file.text)) return;
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== "MemberExpression") return;
        const property = callee.computed ? staticString(callee.property) : callee.property.name;
        if (property !== "enterWith") return;
        const evidence = cloudflareEvidence(ctx);
        if (isInsideTry(node) || !evidence) return;
        report(
          ctx,
          callee.property,
          RULE_ID,
          "error",
          "runtime",
          `enterWith() is not implemented in workerd and throws \`asyncLocalStorage.enterWith() is not implemented\`, even with nodejs_compat. Doctor treats this package as Cloudflare-targeted because of ${evidence}.`,
          "Run the work inside als.run(store, callback). If the call must stay, wrap it in try/catch and fall back to state that does not depend on enterWith().",
        );
      },
    };
  },
});

function isInsideTry(node: Node) {
  for (let child = node, current = parentOf(node); current;) {
    if (isFunctionNode(current) && !isInvokedInPlace(current)) return false;
    if (current.type === "TryStatement" && current.block === child && current.handler)
      return !alwaysThrows(current.handler);
    child = current;
    current = parentOf(current);
  }
  return false;
}

// `(() => storage.enterWith(event))()` runs inside the surrounding try.
function isInvokedInPlace(fn: FunctionNode) {
  if (fn.async || fn.generator) return false;
  let node: Node = fn;
  let parent = parentOf(fn);
  while (parent?.type === "ParenthesizedExpression") {
    node = parent;
    parent = parentOf(parent);
  }
  return parent?.type === "CallExpression" && parent.callee === node;
}

function alwaysThrows(handler: NodeOf<"CatchClause">) {
  return statementOutcomes(handler.body).some((outcome) => outcome === OUTCOME_THROW);
}

const OUTCOME_NORMAL = 1;
const OUTCOME_THROW = 2;
const OUTCOME_OTHER = 4;

function statementOutcomes(statement: Node): number[] {
  if (statement.type === "ThrowStatement") return [OUTCOME_THROW];
  if (
    statement.type === "ReturnStatement" ||
    statement.type === "BreakStatement" ||
    statement.type === "ContinueStatement"
  )
    return [OUTCOME_OTHER];
  if (statement.type === "BlockStatement") return sequenceOutcomes(statement.body);
  if (statement.type === "IfStatement") {
    return [
      ...statementOutcomes(statement.consequent),
      ...(statement.alternate ? statementOutcomes(statement.alternate) : [OUTCOME_NORMAL]),
    ];
  }
  return [OUTCOME_NORMAL];
}

function sequenceOutcomes(statements: readonly Node[]): number[] {
  let outcomes = [OUTCOME_NORMAL];
  for (const statement of statements) {
    const next: number[] = [];
    for (const outcome of outcomes) {
      if (outcome === OUTCOME_NORMAL) next.push(...statementOutcomes(statement));
      else next.push(outcome);
    }
    outcomes = next;
  }
  return outcomes;
}

// Project Inventory evidence that the code owned by this workspace package runs in workerd.
function cloudflareEvidence(ctx: RuleContext): string | null {
  if (CLOUDFLARE_MODULE.test(ctx.file.text)) return "a `cloudflare:` import";
  const packages = projectWorkspacePackages(ctx.project);
  const root = owningWorkspacePackage(packages, ctx.file.relativePath.replace(/\\/g, "/"));
  const key = `nitro:cloudflare-target:${root}`;
  let target = ctx.cache.get<string | null>(key);
  if (target === undefined) {
    target = findCloudflareEvidence(
      ctx,
      root,
      packages.find((item) => item.root === root)?.packages ?? {},
    );
    ctx.cache.set(key, target);
  }
  return target;
}

function findCloudflareEvidence(
  ctx: RuleContext,
  root: string,
  packages: Record<string, string>,
): string | null {
  const pkg = CLOUDFLARE_PACKAGES.find((name) => name in packages);
  if (pkg) return `dependency "${pkg}"`;
  const directory = join(ctx.project.root, root);
  const wrangler = WRANGLER_CONFIGS.find((file) => ctx.fs.exists(join(directory, file)));
  if (wrangler) return wrangler;
  const json = ctx.fs.readJson(join(directory, "package.json"));
  const manifest = isRecord(json) ? json : undefined;
  if (
    Array.isArray(manifest?.keywords) &&
    manifest.keywords.some(
      (keyword) => typeof keyword === "string" && CLOUDFLARE_KEYWORDS.has(keyword.toLowerCase()),
    )
  )
    return "a Cloudflare package keyword";
  const scriptsField = manifest?.scripts;
  const scripts =
    typeof scriptsField === "object" && scriptsField !== null ? Object.values(scriptsField) : [];
  if (scripts.some((script) => typeof script === "string" && CLOUDFLARE_PRESET_ENV.test(script)))
    return "a NITRO_PRESET=cloudflare script";
  const config = HOST_CONFIGS.find((file) =>
    CLOUDFLARE_PRESET.test(stripComments(ctx.fs.readText(join(directory, file)) ?? "")),
  );
  if (config) return `a Cloudflare preset in ${config}`;
  return null;
}

function stripComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}
