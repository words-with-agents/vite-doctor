import { createRule, defineRulePack, type DoctorRule } from "../../../core/index.js";
import { subset, validRange } from "semver";
import { projectWorkspacePackages } from "../../../core/internal/applicability.js";
import { fileScriptScope, type ScopeReference } from "../../../core/internal/script-scope.js";
import { owningWorkspacePackage } from "../../../core/internal/workspace-packages.js";
import { diagnostics } from "../diagnostics.js";
import { requireInitOnMountedStorage } from "./vueuse-storage.js";
import { vueuseRecommendedRuleIds } from "./vueuse-presets.js";
import { isNonReference } from "./nuxt/nuxt-config-ast.js";
import { isVueUseRuntimeFile } from "./vueuse-runtime.js";
import {
  isEventListenerCalleeNode,
  isLayoutSnapshot,
  isPromiseWait,
  isSkippedNuxtVueUsePath,
  isStorageEnumeration,
  isUnshadowedBrowserRoot,
  isWithinVueUseComposable,
  onComputedMemberKey,
  shouldCheckVueUsePreference,
  storageReference,
} from "./vueuse/evidence.js";
import {
  parentOf,
  unwrapExpression,
  TYPE_AND_PARENS,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";

export { requireInitOnMountedStorage };

const VUEUSE_TIMER_REPLACEMENTS: Readonly<Record<string, string>> = {
  setTimeout: "useTimeoutFn",
  "window.setTimeout": "useTimeoutFn",
  setInterval: "useIntervalFn",
  "window.setInterval": "useIntervalFn",
  requestAnimationFrame: "useRafFn",
  "window.requestAnimationFrame": "useRafFn",
};

const VUEUSE_OBSERVER_REPLACEMENTS: Record<string, string> = {
  IntersectionObserver: "useIntersectionObserver",
  ResizeObserver: "useResizeObserver",
  MutationObserver: "useMutationObserver",
};

export const preferUseWindowSize = createRule({
  meta: {
    id: "vueuse/prefer-usewindow-size",
    title: "Use useWindowSize for reactive viewport size",
    examples: [
      {
        title: "Track the window size reactively",
        language: "vue",
        filename: "app/components/Layout.vue",
        dependencies: {
          "@vueuse/core": "^14.0.0",
        },
        invalid:
          '<script setup lang="ts">\nconst width = window.innerWidth\nconst wide = width > 1024\n</script>',
        valid:
          "<script setup lang=\"ts\">\nimport { useWindowSize } from '@vueuse/core'\n\nconst { width } = useWindowSize()\nconst wide = computed(() => width.value > 1024)\n</script>",
      },
    ],
    category: "hydration",
    severity: "info",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vueuse.org/core/useWindowSize/#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    if (!isVueUseRuntimeFile(ctx)) return {};
    const visit = (node: Node) => {
      const name = ctx.helpers.getNodeName(node);
      if (name !== "window.innerWidth" && name !== "window.innerHeight") return;
      if (ctx.helpers.isTypeOnlyContext(node)) return;
      if (ctx.helpers.isClientOnlyExecutionContext(node, ctx.file.text, ctx.project.nuxt)) return;
      ctx.helpers.report(
        ctx,
        node,
        diagnostics.NUXT0072({
          why: "window does not exist during server rendering, so the read throws there, and the value does not update when the window is resized.",
          fix: "Use const { width, height } = useWindowSize(). On the server the refs hold initialWidth and initialHeight (Infinity by default); pass those options when the first render depends on the size.",
        }),
        {
          ruleId: "vueuse/prefer-usewindow-size",
          severity: "info",
          category: "hydration",
        },
      );
    };
    return { MemberExpression: visit, Literal: onComputedMemberKey(visit) };
  },
});

export const preferUseBreakpoints = createRule({
  meta: {
    id: "vueuse/prefer-usebreakpoints",
    title: "Use useBreakpoints for responsive state",
    examples: [
      {
        title: "Read the viewport width through useBreakpoints",
        language: "vue",
        filename: "app/components/Nav.vue",
        dependencies: {
          "@vueuse/core": "^14.0.0",
        },
        invalid:
          "<script setup lang=\"ts\">\nconst isMobile = window.matchMedia('(max-width: 768px)').matches\n</script>",
        valid:
          "<script setup lang=\"ts\">\nimport { breakpointsTailwind, useBreakpoints } from '@vueuse/core'\n\nconst breakpoints = useBreakpoints(breakpointsTailwind)\nconst isMobile = breakpoints.smaller('md')\n</script>",
      },
    ],
    category: "hydration",
    severity: "info",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://vueuse.org/core/useBreakpoints/#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    if (!isVueUseRuntimeFile(ctx)) return {};
    const visit = (call: NodeOf<"CallExpression">) => {
      const node = unwrapExpression(call.callee, TYPE_AND_PARENS);
      if (node.type !== "Identifier" && node.type !== "MemberExpression") return;
      const name = ctx.helpers.getNodeName(node);
      if (name !== "window.matchMedia" && name !== "matchMedia") return;
      if (
        ctx.helpers.hasLocalBinding(node.type === "MemberExpression" ? node.object : node) ||
        (node.type === "MemberExpression" && node.computed && node.property.type !== "Literal")
      )
        return;
      const query = call.arguments.at(0);
      const width =
        query?.type === "Literal" &&
        typeof query.value === "string" &&
        /^\(\s*(?:min|max)-width\s*:\s*\d+(?:\.\d+)?(?:px|em|rem)\s*\)$/i.test(query.value.trim());
      ctx.helpers.report(
        ctx,
        node,
        diagnostics.NUXT0069({
          why: "VueUse composables expose reactive media query state and manage change listeners for you.",
          fix: width
            ? "Use VueUse useBreakpoints() for reactive viewport width."
            : "Pass the same media query to VueUse useMediaQuery() for a reactive match.",
        }),
        {
          ruleId: "vueuse/prefer-usebreakpoints",
          severity: "info",
          category: "hydration",
        },
      );
    };
    return { CallExpression: visit };
  },
});

const CLIPBOARD_WRITES: Record<string, { composable: string; fix: string }> = {
  writeText: {
    composable: "useClipboard",
    fix: "Keep the direct write if error handling or a success message depends on rejection. useClipboard() can fall back to a legacy copy and set copied without confirming a successful write. For a best-effort copy, use `const { copy, copied, isSupported } = useClipboard()` and call `copy(text)`. Pass `{ copiedDuring }` to set the copied indicator's duration.",
  },
  write: {
    composable: "useClipboardItems",
    fix: "Use `const { copy, copied, isSupported } = useClipboardItems()` and call `copy(items)`.",
  },
};

export const preferUseClipboard = createRule({
  meta: {
    id: "vueuse/prefer-useclipboard",
    title: "Use useClipboard for clipboard writes",
    examples: [
      {
        title: "Copy through useClipboard",
        language: "vue",
        filename: "app/components/CopyLink.vue",
        dependencies: {
          "@vueuse/core": "^14.0.0",
        },
        invalid:
          '<script setup lang="ts">\nasync function copy(url: string) {\n  await navigator.clipboard.writeText(url)\n}\n</script>',
        valid:
          "<script setup lang=\"ts\">\nimport { useClipboard } from '@vueuse/core'\n\nconst { copy, copied } = useClipboard()\n</script>",
      },
    ],
    category: "browser-api",
    severity: "info",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vueuse.org/core/useClipboard/#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    if (isSkippedNuxtVueUsePath(ctx, ctx.file.relativePath.replace(".client.", "."))) return {};
    // A file that already calls useClipboard keeps a direct write on purpose, usually as a fallback.
    if (/\buseClipboard(?:Items)?\s*\(/.test(ctx.file.text)) return {};
    if (!isVueUseRuntimeFile(ctx)) return {};
    const packages = projectWorkspacePackages(ctx.project);
    const owner = owningWorkspacePackage(packages, ctx.file.relativePath);
    const deps = packages.find((item) => item.root === owner)?.packages;
    const range = deps?.["@vueuse/core"] ?? deps?.["@vueuse/nuxt"];
    const hasItems = range && validRange(range) && subset(range, ">=10.6.0");
    return {
      CallExpression(node) {
        const method = /^(?:window\.)?navigator\.clipboard\.(\w+)$/.exec(
          ctx.helpers.getCalleeName(node) ?? "",
        )?.[1];
        const write = method ? CLIPBOARD_WRITES[method] : undefined;
        if (!write || (method === "write" && !hasItems) || ctx.helpers.isTypeOnlyContext(node))
          return;
        ctx.helpers.report(
          ctx,
          node,
          diagnostics.NUXT0070({
            why: `VueUse ${write.composable}() exposes isSupported and a copied ref that resets after copiedDuring.`,
            fix: write.fix,
          }),
          {
            ruleId: "vueuse/prefer-useclipboard",
            severity: "info",
            category: "browser-api",
          },
        );
      },
    };
  },
});

export const preferUseEventListener = createRule({
  meta: {
    id: "vueuse/prefer-useevent-listener",
    title: "Use useEventListener for DOM events",
    examples: [
      {
        title: "Bind DOM events through useEventListener",
        language: "vue",
        filename: "app/components/Shortcuts.vue",
        dependencies: {
          "@vueuse/core": "^14.0.0",
        },
        invalid:
          "<script setup lang=\"ts\">\nconst emit = defineEmits<{ close: [] }>()\n\nfunction onKey(event: KeyboardEvent) {\n  if (event.key === 'Escape') emit('close')\n}\n\nwindow.addEventListener('keydown', onKey)\n</script>",
        valid:
          "<script setup lang=\"ts\">\nimport { useEventListener } from '@vueuse/core'\n\nconst emit = defineEmits<{ close: [] }>()\n\nfunction onKey(event: KeyboardEvent) {\n  if (event.key === 'Escape') emit('close')\n}\n\nuseEventListener('keydown', onKey)\n</script>",
      },
    ],
    category: "browser-api",
    severity: "info",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vueuse.org/core/useEventListener/#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    if (!isVueUseRuntimeFile(ctx)) return {};
    const visit = (node: Node) => {
      if (!shouldCheckVueUsePreference(ctx, node)) return;
      const callee = ctx.helpers.getCalleeName(node);
      const name = ctx.helpers.getNodeName(node) ?? "";
      if (
        callee !== "addEventListener" &&
        callee !== "window.addEventListener" &&
        callee !== "document.addEventListener" &&
        !isEventListenerCalleeNode(name, node)
      )
        return;
      if (isWithinVueUseComposable(ctx, node)) return;
      ctx.helpers.report(
        ctx,
        node,
        diagnostics.NUXT0071({
          why: `${callee || name} requires manual lifecycle cleanup.`,
          fix: "Use VueUse useEventListener() to bind and clean up DOM events.",
        }),
        {
          ruleId: "vueuse/prefer-useevent-listener",
          severity: "info",
          category: "browser-api",
        },
      );
    };
    return {
      Identifier: visit,
      Literal: onComputedMemberKey(visit),
      MemberExpression: visit,
      CallExpression: visit,
      NewExpression: visit,
    };
  },
});

export const preferUseObservers = createRule({
  meta: {
    id: "vueuse/prefer-use-observers",
    title: "Use VueUse observer composables",
    examples: [
      {
        title: "Observe visibility through useIntersectionObserver",
        language: "vue",
        filename: "app/components/LazySection.vue",
        dependencies: {
          "@vueuse/core": "^14.0.0",
        },
        invalid:
          '<script setup lang="ts">\nconst el = ref<HTMLElement>()\nconst visible = ref(false)\n\nconst observer = new IntersectionObserver(([entry]) => {\n  visible.value = entry.isIntersecting\n})\n</script>',
        valid:
          "<script setup lang=\"ts\">\nimport { useIntersectionObserver } from '@vueuse/core'\n\nconst el = ref<HTMLElement>()\nconst visible = ref(false)\n\nuseIntersectionObserver(el, ([entry]) => {\n  visible.value = entry.isIntersecting\n})\n</script>",
      },
    ],
    category: "browser-api",
    severity: "info",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vueuse.org/core/useIntersectionObserver/#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    if (!isVueUseRuntimeFile(ctx)) return {};
    return {
      NewExpression(node) {
        if (!shouldCheckVueUsePreference(ctx, node)) return;
        const observer = ctx.helpers.getNodeName(node.callee);
        const replacement = observer ? VUEUSE_OBSERVER_REPLACEMENTS[observer] : null;
        if (!replacement || isWithinVueUseComposable(ctx, node)) return;
        ctx.helpers.report(
          ctx,
          node,
          diagnostics.NUXT0065({
            why: `${observer} requires manual lifecycle cleanup.`,
            fix: `Use VueUse ${replacement}() for reactive observer cleanup.`,
          }),
          {
            ruleId: "vueuse/prefer-use-observers",
            severity: "info",
            category: "browser-api",
          },
        );
      },
    };
  },
});

export const preferUseTimers = createRule({
  meta: {
    id: "vueuse/prefer-use-timers",
    title: "Use VueUse timer composables",
    examples: [
      {
        title: "Poll through useIntervalFn",
        language: "vue",
        filename: "app/components/Status.vue",
        dependencies: {
          "@vueuse/core": "^14.0.0",
        },
        invalid:
          "<script setup lang=\"ts\">\nconst status = ref('unknown')\n\nsetInterval(async () => {\n  status.value = await $fetch('/api/status')\n}, 5000)\n</script>",
        valid:
          "<script setup lang=\"ts\">\nimport { useIntervalFn } from '@vueuse/core'\n\nconst status = ref('unknown')\n\nuseIntervalFn(async () => {\n  status.value = await $fetch('/api/status')\n}, 5000)\n</script>",
      },
    ],
    category: "lifecycle",
    severity: "info",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vueuse.org/shared/usetimeoutfn/#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    if (!isVueUseRuntimeFile(ctx)) return {};
    let references: Map<number, ScopeReference> | undefined;
    const referencesToParameter = (identifier: Node, parameter: NodeOf<"Identifier">): boolean => {
      if (identifier.type !== "Identifier" || identifier.name !== parameter.name) return false;
      references ??= new Map(
        [...(fileScriptScope(ctx)?.references.values() ?? [])].map((reference) => [
          reference.identifier.range[0],
          reference,
        ]),
      );
      const binding = references.get(identifier.start)?.resolved;
      return (
        binding?.defs.length === 1 &&
        binding.defs[0].type === "Parameter" &&
        binding.defs[0].name.range[0] === parameter.start &&
        !binding.references.some((reference) => reference.isWrite())
      );
    };
    const visit = (node: NodeOf<"CallExpression" | "NewExpression">) => {
      if (!shouldCheckVueUsePreference(ctx, node)) return;
      const callee = ctx.helpers.getCalleeName(node);
      const replacement =
        callee && Object.hasOwn(VUEUSE_TIMER_REPLACEMENTS, callee)
          ? VUEUSE_TIMER_REPLACEMENTS[callee]
          : null;
      if (!replacement || isWithinVueUseComposable(ctx, node)) return;
      if (
        replacement !== "useIntervalFn" &&
        isPromiseWait(node, ctx.helpers, referencesToParameter, replacement === "useRafFn")
      )
        return;
      ctx.helpers.report(
        ctx,
        node,
        diagnostics.NUXT0068({
          why: `${callee} is easier to clean up through a composable.`,
          fix: `Use VueUse ${replacement}() for lifecycle-aware timing.`,
        }),
        {
          ruleId: "vueuse/prefer-use-timers",
          severity: "info",
          category: "lifecycle",
        },
      );
    };
    return { CallExpression: visit, NewExpression: visit };
  },
});

export const preferUseStorage = createRule({
  meta: {
    id: "vueuse/prefer-use-storage",
    title: "Use VueUse storage composables",
    examples: [
      {
        title: "Keep the preference in useLocalStorage",
        language: "vue",
        filename: "app/components/ThemeToggle.vue",
        dependencies: {
          "@vueuse/core": "^14.0.0",
        },
        invalid:
          "<script setup lang=\"ts\">\nconst theme = ref(localStorage.getItem('theme') ?? 'light')\n\nwatch(theme, (value) => localStorage.setItem('theme', value))\n</script>",
        valid:
          "<script setup lang=\"ts\">\nimport { useLocalStorage } from '@vueuse/core'\n\nconst theme = useLocalStorage('theme', 'light', { initOnMounted: true })\n</script>",
      },
    ],
    category: "browser-api",
    severity: "info",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://vueuse.org/core/useStorage/#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    if (!isVueUseRuntimeFile(ctx)) return {};
    const visit = (reference: NodeOf<"Identifier" | "Literal" | "MemberExpression">) => {
      const node = storageReference(reference);
      if (!node) return;
      if (!shouldCheckVueUsePreference(ctx, node)) return;
      const name = node.type === "Identifier" ? node.name : ctx.helpers.getNodeName(node.property);
      if (name !== "localStorage" && name !== "sessionStorage") return;
      const parent = parentOf(node);
      if (node.type === "Identifier") {
        if (
          isNonReference(node) ||
          ((parent?.type === "MethodDefinition" || parent?.type === "PropertyDefinition") &&
            parent.key === node &&
            !parent.computed) ||
          parent?.type === "ImportSpecifier" ||
          parent?.type === "ExportSpecifier" ||
          ctx.helpers.hasLocalBinding(node)
        )
          return;
      } else if (!isUnshadowedBrowserRoot(ctx, node.object)) {
        return;
      }
      if (ctx.helpers.isTypeofOperand(node) || isWithinVueUseComposable(ctx, node)) return;
      if (parent?.type === "MemberExpression" && parent.object === node) {
        const key = ctx.helpers.getNodeName(parent.property);
        if (
          (!parent.computed || parent.property.type === "Literal") &&
          (key === "length" || key === "key")
        )
          return;
      }
      if (isStorageEnumeration(ctx, node)) return;
      const replacement = name === "sessionStorage" ? "useSessionStorage" : "useLocalStorage";
      const ssr = ctx.project.ssr
        ? ` In SSR apps, pass { initOnMounted: true } so the first client render matches the server, or use useCookie() for state the server must render.`
        : "";
      ctx.helpers.report(
        ctx,
        node,
        diagnostics.NUXT0067({
          why: `${name} is browser-only and imperative.`,
          fix: `Use VueUse ${replacement}() for reactive client storage state.${ssr}`,
        }),
        {
          ruleId: "vueuse/prefer-use-storage",
          severity: "info",
          category: "browser-api",
        },
      );
    };
    return { Identifier: visit, Literal: onComputedMemberKey(visit), MemberExpression: visit };
  },
});

export const preferUseScrollAndElement = createRule({
  meta: {
    id: "vueuse/prefer-use-scroll-and-element",
    title: "Use VueUse scroll and element composables",
    examples: [
      {
        title: "Track scroll position through useWindowScroll",
        language: "vue",
        filename: "app/components/BackToTop.vue",
        dependencies: {
          "@vueuse/core": "^14.0.0",
        },
        invalid:
          '<script setup lang="ts">\nconst scrolled = computed(() => window.scrollY > 400)\n</script>',
        valid:
          "<script setup lang=\"ts\">\nimport { useWindowScroll } from '@vueuse/core'\n\nconst { y } = useWindowScroll()\nconst scrolled = computed(() => y.value > 400)\n</script>",
      },
    ],
    category: "browser-api",
    severity: "info",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vueuse.org/core/useScroll/#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    if (!isVueUseRuntimeFile(ctx)) return {};
    const visit = (node: Node) => {
      if (!shouldCheckVueUsePreference(ctx, node)) return;
      if (isWithinVueUseComposable(ctx, node)) return;

      const name = ctx.helpers.getNodeName(node);
      const callee = ctx.helpers.getCalleeName(node);
      let replacement: string | null = null;

      if (name === "window.scrollX" || name === "window.scrollY") replacement = "useWindowScroll";
      if (
        callee === "getBoundingClientRect" ||
        callee === "Element.getBoundingClientRect" ||
        callee?.endsWith(".getBoundingClientRect")
      )
        replacement = "useElementBounding";
      if (!replacement) return;
      if (isLayoutSnapshot(ctx, node)) return;

      ctx.helpers.report(
        ctx,
        node,
        diagnostics.NUXT0066({
          why: `${callee || name} is browser-only and imperative.`,
          fix: `Use VueUse ${replacement}() if the value needs to stay reactive. Keep native reads for one-time measurements.`,
        }),
        {
          ruleId: "vueuse/prefer-use-scroll-and-element",
          severity: "info",
          category: "browser-api",
        },
      );
    };
    return {
      MemberExpression: visit,
      Literal: onComputedMemberKey(visit),
      CallExpression: visit,
      NewExpression: visit,
    };
  },
});

const rules: DoctorRule[] = [
  preferUseWindowSize,
  preferUseBreakpoints,
  preferUseClipboard,
  preferUseEventListener,
  preferUseObservers,
  preferUseTimers,
  preferUseStorage,
  preferUseScrollAndElement,
  requireInitOnMountedStorage,
];

export const vueUseRulePack = defineRulePack({
  name: "vite-doctor/vueuse",
  version: "0.0.0",
  activation: { nuxt: ">=4", packages: ["@vueuse/core", "@vueuse/nuxt"] },
  rules,
  presets: {
    recommended: vueuseRecommendedRuleIds,
    strict: rules.map((rule) => rule.meta.id),
  },
});

export default vueUseRulePack;
