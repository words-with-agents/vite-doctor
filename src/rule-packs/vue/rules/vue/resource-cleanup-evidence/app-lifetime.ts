import type { Node } from "../../../../../core/ast.js";
import { acquiresOnlyOnClient, insideClientGuard, isMountCallback } from "./control-flow.js";
import { componentOption, owner, parentNode, type Resource, type ResourceState } from "./state.js";
import { isScopeHook } from "./vue-owner.js";

const APP_ROOT_PATH = /(?:^|\/)src\/App\.vue$|^App\.vue$/;
const NUXT_APP_ROOT_PATH = /^(?:app\/)?app\.vue$/;
const NUXT_PLUGIN_PATH = /^(?:app\/)?plugins\/[^/]+\.[cm]?[jt]s$/;

export function isNuxtAppRoot(path: string): boolean {
  return NUXT_APP_ROOT_PATH.test(path);
}

export function livesWithApp(state: ResourceState, resource: Resource): boolean {
  if (!resource.event?.browser) return false;
  const path = state.ctx.file.relativePath.replace(/\\/g, "/");
  const scope = owner(state, resource.node, false);
  if (!runsAtMostOnceWithin(state, resource.node, scope)) return false;

  const nuxt = state.ctx.project.framework === "nuxt";
  if (nuxt && NUXT_PLUGIN_PATH.test(path) && !path.includes(".server.")) {
    const plugin = parentNode(state, scope);
    return (
      isScopeHook(state, plugin, scope) &&
      parentNode(state, plugin)?.type === "ExportDefaultDeclaration" &&
      insideClientGuard(state, resource.node)
    );
  }

  if (!(nuxt ? isNuxtAppRoot(path) : APP_ROOT_PATH.test(path))) return false;
  const registration = parentNode(state, scope);
  if (registration?.type === "CallExpression" && isMountCallback(state, scope)) {
    const setup = owner(state, registration, false);
    return (
      registration.arguments.length === 1 &&
      isRootSetup(state, setup) &&
      runsAtMostOnceWithin(state, registration, setup)
    );
  }
  const option = rootOptionName(state, scope);
  return (
    option === "mounted" ||
    option === "beforeMount" ||
    (isRootSetup(state, scope) &&
      (nuxt ? insideClientGuard(state, resource.node) : acquiresOnlyOnClient(state, resource.node)))
  );
}

function isRootSetup(state: ResourceState, scope: Node): boolean {
  return state.setupPrograms.has(scope) || rootOptionName(state, scope) === "setup";
}

function rootOptionName(state: ResourceState, scope: Node): string | undefined {
  const option = componentOption(state, scope);
  if (!option) return undefined;
  const container = parentNode(state, option.options);
  const exported = option.factory === "defineComponent" ? parentNode(state, container) : container;
  return exported?.type === "ExportDefaultDeclaration" ? option.name : undefined;
}

function runsAtMostOnceWithin(state: ResourceState, node: Node, scope: Node): boolean {
  for (let parent = parentNode(state, node); parent; parent = parentNode(state, parent)) {
    if (parent === scope) return true;
    switch (parent.type) {
      case "BlockStatement":
      case "ExpressionStatement":
      case "ReturnStatement":
      case "IfStatement":
      case "ConditionalExpression":
      case "LogicalExpression":
        break;
      default:
        return false;
    }
  }
  return false;
}
