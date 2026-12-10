import type { RuleExample, RuleSeverity } from "./source/types.js";

export interface RuleDocumentationMetadata {
  description?: string;
  why?: string;
  recommendedReplacement?: string;
  examples?: RuleExample[];
}

export interface DiagnosticDocumentationOverride {
  title?: string;
  description?: string;
  why?: string;
  fix?: string;
  severity?: RuleSeverity;
  examples?: RuleExample[];
  omitPage?: boolean;
}

export const diagnosticDocumentationMetadata: Record<string, DiagnosticDocumentationOverride> = {
  NITRO0019: {
    title: "Default-export a handler from every Nitro route file",
    description:
      "A file in api/ or routes/ has no default export, or its default export cannot handle an event (object, constant, class, or a function typed to take data).",
    why: "Nitro registers every file under server/api/ and server/routes/ as an HTTP endpoint and invokes its default export as an event handler. A helper module placed there becomes a public URL with no working handler.",
    fix: "Move helper modules out of server/api/ and server/routes/ into server/utils/ (or another non-route directory), or default-export defineEventHandler() (Nitro 2) / defineHandler() (Nitro 3).",
    examples: [
      {
        title: "Keep helper modules outside server/api/",
        language: "ts",
        invalid:
          "// server/api/db.ts\nexport function findUsers() {\n  return db.select().from(users)\n}",
        valid:
          "// server/utils/db.ts\nexport function findUsers() {\n  return db.select().from(users)\n}",
      },
    ],
  },
  NITRO0020: {
    title: "Keep named runtime exports out of Nitro route files",
    description: "A route file with a valid handler also has runtime named exports.",
    why: "Nitro only uses a route file's default export. Another module that imports a named export from it also loads the handler and everything the handler imports.",
    fix: "Move the named exports to server/utils/. Type exports can stay. List exports a build step reads on purpose in allowedExports.",
    severity: "warn",
    examples: [
      {
        title: "Move shared constants to server/utils/",
        language: "ts",
        invalid:
          "// server/api/users.get.ts\nexport const PAGE_SIZE = 20\nexport default defineEventHandler(() => listUsers(PAGE_SIZE))",
        valid:
          "// server/utils/pagination.ts\nexport const PAGE_SIZE = 20\n\n// server/api/users.get.ts\nexport default defineEventHandler(() => listUsers(PAGE_SIZE))",
      },
    ],
  },
  NITRO0022: {
    omitPage: true,
  },
  NUXT0079: {
    title: "Match named composable export to its file name",
    description:
      "A scanned composable file named use* exports one or more use* composables, none of which matches the name implied by the file name.",
    why: "Nuxt auto-imports named exports from top-level composables/ files under their own names. When useCart.ts exports useShoppingCart, readers looking for useShoppingCart cannot find it by file name, and callers expecting useCart get an unresolved reference.",
    fix: "Rename the main composable export to match the file name (useCart.ts exports useCart; use-cart.ts also maps to useCart), or rename the file after the composable it exports.",
    examples: [
      {
        title: "Export the composable the file name promises",
        language: "ts",
        invalid:
          "// app/composables/useCart.ts\nexport function useShoppingCart() {\n  return useState('cart', () => [])\n}",
        valid:
          "// app/composables/useCart.ts\nexport function useCart() {\n  return useState('cart', () => [])\n}",
      },
    ],
  },
  NUXT0080: {
    title: "Prefix default-exported composable file names with use",
    description:
      "A scanned composable file has a default export whose derived auto-import name does not start with use.",
    why: "Nuxt derives the auto-import name of a default export in composables/ from the file name. When fetch-user.ts default-exports a composable, Nuxt auto-imports it as fetchUser, so callers cannot tell it is a composable that depends on Vue or Nuxt context.",
    fix: "Rename the file so its derived auto-import name starts with use (for example use-user.ts), or replace the default export with a named export starting with use.",
    examples: [
      {
        title: "Name default-export files with use",
        language: "ts",
        invalid:
          "// app/composables/fetch-user.ts (auto-imported as fetchUser)\nexport default function () {\n  return useFetch('/api/user')\n}",
        valid:
          "// app/composables/use-user.ts (auto-imported as useUser)\nexport default function () {\n  return useFetch('/api/user')\n}",
      },
    ],
  },
  PKG0001: {
    title: "Declare packages imported by published JavaScript",
    description:
      "Published JavaScript reachable from a package entrypoint imports an external package that is absent from dependencies, peerDependencies, and optionalDependencies.",
    why: "pnpm and Yarn PnP install only what a package declares. If dist/index.js imports h3 and h3 is only in devDependencies, or arrives through another dependency, the consumer's install has no h3 for your package and the import throws at runtime.",
    fix: "Declare the package in dependencies if the library owns it, or in peerDependencies if the host supplies it. Use an optional peer only for a guarded integration that handles its absence. Rebuild and rerun Doctor.",
    examples: [
      {
        title: "Declare a package that dist/index.js imports",
        language: "ts",
        invalid:
          '// dist/index.js\nimport { defineEventHandler } from "h3";\n// package.json: { "main": "dist/index.js", "devDependencies": { "h3": "^1.15.0" } }',
        valid: '// package.json\n{ "main": "dist/index.js", "dependencies": { "h3": "^1.15.0" } }',
      },
    ],
  },
  PKG0002: {
    title: "Declare packages referenced by published declarations",
    description:
      "Published .d.ts files reachable from a package entrypoint reference an external package that is absent from dependencies, peerDependencies, and optionalDependencies.",
    why: "pnpm and Yarn PnP install only what a package declares. If dist/index.d.ts imports types from h3 and h3 (or @types/h3) is only in devDependencies, the consumer's TypeScript compiler cannot resolve the module.",
    fix: "Declare the referenced package (or its @types/* provider) in dependencies or peerDependencies, or remove the external reference from emitted declarations. Consumers do not install devDependencies.",
    examples: [
      {
        title: "Declare a package that dist/index.d.ts references",
        language: "ts",
        invalid:
          '// dist/index.d.ts\nimport type { H3Event } from "h3";\nexport declare function readUser(event: H3Event): Promise<User>;\n// package.json: { "types": "dist/index.d.ts", "devDependencies": { "h3": "^1.15.0" } }',
        valid:
          '// package.json\n{ "types": "dist/index.d.ts", "peerDependencies": { "h3": "^1.15.0" } }',
      },
    ],
  },
  PKG0005: {
    title: "Declare singleton peer dependencies as a range",
    description:
      "A published workspace package declares an exact version of a singleton package such as vue, nuxt, nitro, h3, vite, react, or drizzle-orm in peerDependencies.",
    why: "An app shares a singleton only when every peer declaration accepts the app's version. An exact peer version fails strict peer checks or causes the package manager to install a second copy next to the app's. Two copies of Vue, Pinia, Nuxt, or React each keep their own app context, so inject(), stores, and composables called from one copy find nothing the other provided.",
    fix: 'Declare the peer as a range that accepts the app\'s version, such as "^3.5.44", or point catalog: at a catalog entry that is a range.',
    examples: [
      {
        title: "Accept the app's Vue",
        language: "json",
        invalid: '{ "peerDependencies": { "vue": "3.5.44" } }',
        valid: '{ "peerDependencies": { "vue": "^3.5.44" } }',
      },
    ],
  },
  PKG0006: {
    title: "Avoid pinning a singleton package in dependencies",
    description:
      "A published workspace package declares an exact version of a singleton package such as vue, nuxt, nitro, h3, vite, react, or drizzle-orm in dependencies or optionalDependencies.",
    why: "An exact dependency installs its own copy whenever the app uses another version of the singleton. Two copies of Vue, Pinia, Nuxt, or React each keep their own app context, so inject(), stores, and composables called from one copy find nothing the other provided.",
    fix: 'Move the singleton to peerDependencies with a range such as "^3.5.44" so the app provides the single copy, or depend on a range through a range specifier or catalog entry.',
    examples: [
      {
        title: "Take Vue from the app, not from dependencies",
        language: "json",
        invalid: '{ "name": "@acme/ui", "dependencies": { "vue": "3.5.44" } }',
        valid:
          '{ "name": "@acme/ui", "peerDependencies": { "vue": "^3.5.44" }, "devDependencies": { "vue": "^3.5.44" } }',
      },
    ],
  },
};

export const ruleDocumentationMetadata = {
  "package/no-migrated-import": {
    description:
      "In `--changed` and `--since` runs, report a new import of a package that recent commits replaced with another one in at least three files.",
    why: "When a project swaps one package for another file by file, the commits that did it are the migration plan, and nobody wrote it down. A new import of the old package in a changed file adds to the work still to do, and an agent that copies a neighbouring import has no way to know the neighbours are being rewritten. Git history is the only place the direction is recorded.",
    recommendedReplacement:
      "Import the same names from the module the project moved to, as the commits named in the report did.",
    examples: [
      {
        title: "Import from the package the project moved to",
        language: "ts",
        invalid: 'import { debounce } from "lodash"\n\nexport const save = debounce(write, 200)',
        valid: 'import { debounce } from "lodash-es"\n\nexport const save = debounce(write, 200)',
      },
    ],
  },
  "design-system/no-restyle": {
    why: "Appearance classes at a component call site can override the variants and sizes owned by the design system. The Rule checks recognized components against the configured class policy.",
    recommendedReplacement:
      "Use the component's variants or sizes. Allow layout classes explicitly when the project's component policy permits them.",
    examples: [
      {
        title: "Use a component variant for appearance",
        language: "tsx",
        invalid:
          'import { Button } from "@/components/ui/button"\n\n<Button className="bg-pink-500">Delete account</Button>',
        valid:
          'import { Button } from "@/components/ui/button"\n\n<Button variant="destructive">Delete account</Button>',
      },
    ],
  },
  "design-system/no-raw-colors": {
    why: "A color class the theme does not declare produces no CSS at all, and a palette color that differs from DESIGN.md renders another color than the documented one. Doctor needs a readable Tailwind theme to check undeclared tokens and to suggest the nearest theme token. Palette classes with a hand-written `dark:` pair are in the strict-only no-hand-paired-colors and no-raw-status-colors Rules, and palette classes with no pair, SVG paint and `<style>` literals are in no-fixed-colors.",
    recommendedReplacement:
      "Declare the color in the theme, or replace the class with a theme token that preserves the color and opacity at the use site.",
    examples: [
      {
        title: "Use a declared theme token instead of an undeclared color class",
        language: "vue",
        invalid: '<template>\n  <div class="bg-surface-raised">Account settings</div>\n</template>',
        valid: '<template>\n  <div class="bg-primary">Account settings</div>\n</template>',
      },
    ],
  },
  "design-system/no-hand-paired-colors": {
    why: "A palette class that switches for dark mode only through a hand-written `dark:` pair does not follow the theme, so a theme change leaves it behind. Projects often pair palette classes on purpose when their theme declares one token or none, and on the pinned public apps a share of these findings was wrong, so the Rule runs in the strict preset only. Red, amber and emerald pairs are checked by no-raw-status-colors, and palette classes with no pair are checked by no-fixed-colors.",
    recommendedReplacement:
      "Use a theme token that carries both modes and preserves the color and opacity at the use site.",
    examples: [
      {
        title: "Use a theme token instead of a hand-paired palette class",
        language: "tsx",
        invalid: '<div className="bg-gray-100 dark:bg-gray-800">Account settings</div>',
        valid: '<div className="bg-muted">Account settings</div>',
      },
    ],
  },
  "design-system/no-fixed-colors": {
    why: "A palette class with no `dark:` pair, or a literal color in SVG paint or a `<style>` block, does not change when the theme or dark mode changes, so it can clash with the rest of the interface or lose contrast. Whether it does depends on what paints behind it, often a fixed panel in another component that Doctor cannot follow, so the Rule runs in the strict preset only. SVGs with three or more colors, files named like a logo, colors inside SVG masks, fixed text on its own fixed fill, and fixed colors inside a fixed dark panel are skipped.",
    recommendedReplacement:
      "Use a theme token that preserves the color and opacity at the use site. Use currentColor with a theme color class only for a monochrome SVG; otherwise use a matching theme variable for each paint.",
    examples: [
      {
        title: "Use a theme token instead of a palette class",
        language: "tsx",
        invalid: '<button className="bg-pink-500">Delete account</button>',
        valid: '<button className="bg-destructive">Delete account</button>',
      },
      {
        title: "Color a single-color SVG from a theme class",
        language: "tsx",
        invalid: '<svg><path fill="#ec4899" d="M0 0h10v10H0z" /></svg>',
        valid: '<svg className="text-primary"><path fill="currentColor" d="M0 0h10v10H0z" /></svg>',
      },
    ],
  },
  "design-system/no-arbitrary-values": {
    why: "Arbitrary utility values bypass theme tokens and scale values, making appearance harder to change consistently. Exceptions follow the configured class policy.",
    recommendedReplacement:
      "Choose an existing theme token or scale utility that matches the intended design. Review suggested replacements before applying them.",
    examples: [
      {
        title: "Use the spacing scale",
        language: "tsx",
        invalid: '<div className="p-[16px]">Account settings</div>',
        valid: '<div className="p-4">Account settings</div>',
      },
    ],
  },
  "design-system/no-inline-styles": {
    why: "Ordinary inline properties bypass class-based styling. The Rule checks JSX elements, hardcoded colors in custom properties, and style elements.",
    recommendedReplacement:
      "Use classes for styling. Pass dynamic values through CSS custom properties when needed, and use theme variables for colors.",
    examples: [
      {
        title: "Replace an inline color with a theme class",
        language: "tsx",
        invalid: '<div style={{ color: "#3b82f6" }}>Account settings</div>',
        valid: '<div className="text-primary">Account settings</div>',
      },
    ],
  },
  "design-system/no-dynamic-inline-styles": {
    why: "A style object built at runtime is never checked against the theme, so an off-theme color or size can reach the page unnoticed. Most of these bindings carry measured geometry that no class could hold, so the Rule runs in the strict preset only.",
    recommendedReplacement:
      "Bind classes chosen in code, or pass the runtime value through a CSS custom property that a class reads.",
    examples: [
      {
        title: "Bind classes instead of a computed style object",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst props = defineProps<{ tone: string }>()\nconst style = computed(() => ({ color: props.tone }))\n</script>\n\n<template>\n  <span :style="style">New</span>\n</template>',
        valid:
          "<script setup lang=\"ts\">\nconst props = defineProps<{ tone: string }>()\n</script>\n\n<template>\n  <span :class=\"props.tone === 'warn' ? 'text-warning' : 'text-primary'\">New</span>\n</template>",
      },
    ],
  },
  "design-system/no-raw-status-colors": {
    why: "A red, amber or emerald class with a `dark:` pair already adapts to dark mode, and projects often write error, warning and success states that way when their theme declares one token or none. The pair does not follow a theme change, so the Rule runs in the strict preset only. Other hand-paired palette classes are checked by the strict-only no-hand-paired-colors Rule, and unpaired palette classes by the strict-only no-fixed-colors Rule.",
    recommendedReplacement:
      "Use the theme's error, warning and success tokens, which carry both modes in one class.",
    examples: [
      {
        title: "Use a status token instead of a hand-paired palette color",
        language: "vue",
        invalid:
          '<template>\n  <p class="text-red-600 dark:text-red-400">Upload failed</p>\n</template>',
        valid: '<template>\n  <p class="text-error">Upload failed</p>\n</template>',
      },
    ],
  },
  "design-system/require-static-classes": {
    why: "Unreadable class values on recognized components prevent other design-system Rules from checking those classes. Complete static strings and conditional choices between them remain analyzable.",
    recommendedReplacement:
      "Choose between complete class strings instead of assembling class names from dynamic fragments. Keep component-owned variant calls inside the component implementation.",
    examples: [
      {
        title: "Choose between complete class names",
        language: "tsx",
        invalid:
          'import { Button } from "@/components/ui/button"\n\nexport function SaveButton({ width }: { width: string }) {\n  return <Button className={`w-${width}`}>Save</Button>\n}',
        valid:
          'import { Button } from "@/components/ui/button"\n\nexport function SaveButton({ wide }: { wide: boolean }) {\n  return <Button className={wide ? "w-full" : "w-auto"}>Save</Button>\n}',
      },
    ],
  },
  "design-system/no-unknown-classes": {
    why: "Misspelled utilities have no styling effect. Doctor checks the Tailwind theme, class selectors in statically referenced global stylesheets, literal DOM selectors, and exact class selectors documented in Markdown. When the Tailwind theme cannot be built, Doctor uses the bundled utility grammar, which cannot validate theme tokens or suggest spellings.",
    recommendedReplacement:
      "Keep intentional hooks. For styling, verify the intended utility against the theme and correct its spelling or declare a new utility.",
    examples: [
      {
        title: "Fix a misspelled utility",
        language: "tsx",
        invalid: '<div className="flex-cols" />',
        valid: '<div className="flex-col" />',
      },
    ],
  },
  "design-system/prefer-project-component": {
    why: "A raw element skips the component the project built or installed for it, so its focus ring, size, disabled and loading states, and form field wiring can differ from every other instance. Doctor learns which component replaces which element from a Component Contract (`defineOptions({ doctor: { replaces: \"button\" } })` or the rule's `contracts` option), from Nuxt UI's component table when the project depends on `@nuxt/ui`, or from a project SFC named after the element and available through a local import or registration. It skips elements that are statically invisible, the root element of a wrapper component, native inputs styled as placeholders in local CSS when Nuxt UI is the replacement, and elements with more than one possible replacement. One config setting covers buttons and form controls: `off` disables both checks.",
    recommendedReplacement:
      "Render the replacing component, keep its attributes, v-model, listeners, and content, and move styling classes to the component's props. For Nuxt UI text inputs and textareas, use ui.base for classes that style the native element.",
    examples: [
      {
        title: "Use UButton in a Nuxt UI app",
        language: "vue",
        invalid: '<template>\n  <button type="button" @click="save">Save</button>\n</template>',
        valid: '<template>\n  <UButton @click="save">Save</UButton>\n</template>',
      },
    ],
  },
  "design-system/limit-per-view": {
    why: "Nothing is reported until a component declares a limit (through `defineOptions({ doctor: { limits } })` or the rule's `contracts` option in `doctor.config.json`). A limit says how many matching usages one view may render, for example one solid primary button, with the reason and fix written by the project. Doctor builds each Nuxt route's view from `app.vue`, the layout, parent pages, and the page, follows the components they render, and counts only usages that render every time the view does. It does not count usages behind `v-if`, `v-show`, or `v-for`, hidden by a class such as `lg:hidden`, inside `<dialog>`, `<details>`, modals, menus, teleports, or dynamic components, or with props it cannot read. Routes whose layout is chosen with `setPageLayout()` or an `appLayout` route rule get no view. A report therefore names usages that are on screen together.",
    recommendedReplacement:
      "Change the extra usages as the limit's `fix` says, usually to a quieter variant, so the view keeps one. The message lists every counted usage with file, line, and column. If the limit is wrong for this view, change the limit in the Component Contract instead of suppressing the finding.",
    examples: [
      {
        title: "Keep one primary UButton per view",
        language: "vue",
        invalid:
          '<!-- app/pages/settings.vue (with a UButton limit of max: 1 for variant: ["solid", null] in doctor.config.json) -->\n<template>\n  <UButton @click="save">Save</UButton>\n  <UButton @click="publish">Publish</UButton>\n</template>',
        valid:
          '<!-- app/pages/settings.vue (with the same UButton limit in doctor.config.json) -->\n<template>\n  <UButton @click="save">Save</UButton>\n  <UButton variant="outline" @click="publish">Publish</UButton>\n</template>',
      },
    ],
  },
  "design-system/unreadable-contract": {
    why: "Doctor reads Component Contracts statically from the SFC. A variable, function call, or unknown key in the `doctor` option leaves the contract unread, so design-system/prefer-project-component cannot point raw elements to the component and design-system/limit-per-view cannot count its usages. A limit that misses `max`, `why`, or `fix`, or whose `fix` repeats its `why`, is unreadable too.",
    recommendedReplacement:
      'Write the `doctor` option as an object literal with literal values only, such as `defineOptions({ doctor: { replaces: "button" } })`: no variables, function calls, spreads, or computed keys. If a spread or computed key comes after `doctor` in the options object, move it before `doctor` so the literal is the value Vue keeps. Give every limit a `max`, a `why`, and a `fix` that differs from the `why`.',
    examples: [
      {
        title: "Write the contract as a literal",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst element = "button";\ndefineOptions({ doctor: { replaces: element } });\n</script>\n\n<template>\n  <button class="app-button"><slot /></button>\n</template>',
        valid:
          '<script setup lang="ts">\ndefineOptions({ doctor: { replaces: "button" } });\n</script>\n\n<template>\n  <button class="app-button"><slot /></button>\n</template>',
      },
    ],
  },
  "docus/appconfig/no-unknown-key": {
    description: "Finds top-level defineAppConfig() keys that Docus does not read.",
    why: "Docus reads a fixed set of top-level app config keys. A misspelled or misplaced key, such as social for socials, is accepted without an error and has no effect.",
    recommendedReplacement:
      "Rename the key to the Docus key you meant, or keep it only if your own components read it with useAppConfig().",
    examples: [
      {
        title: "Use a key Docus reads",
        language: "ts",
        invalid: "export default defineAppConfig({\n  social: { github: 'acme/docs' },\n})",
        valid:
          "export default defineAppConfig({\n  socials: { github: 'https://github.com/acme/docs' },\n})",
      },
    ],
  },
  "docus/layers/no-empty-app-vue-shadow": {
    description:
      "Finds an app/app.vue in a Docus project that only renders <NuxtPage> or <NuxtLayout>.",
    why: "A project file with the same path replaces the layer's file. Docus's app.vue renders the header, footer, search, and <UApp>; an app/app.vue with only <NuxtPage /> removes all of them from every page.",
    recommendedReplacement:
      "Delete app/app.vue so Docus's own is used. To customize the shell, copy Docus's app.vue and edit it, or override single components such as AppHeader.vue.",
    examples: [
      {
        title: "Let Docus provide app.vue",
        language: "text",
        invalid: "// app/app.vue\n<template>\n  <NuxtPage />\n</template>",
        valid: "Delete app/app.vue so Docus's layer app.vue is used.",
      },
    ],
  },
  "nitro/cloudflare/no-unguarded-als-enterwith": {
    description:
      "Report AsyncLocalStorage#enterWith() calls whose failure is not handled, outside a try/catch or in one whose catch throws, in code that targets Cloudflare Workers.",
    why: "workerd implements AsyncLocalStorage run(), exit(), getStore(), bind(), and snapshot(), but enterWith() throws `asyncLocalStorage.enterWith() is not implemented`, with nodejs_compat or nodejs_als enabled. Code that works in Node.js then fails the request on Cloudflare. The rule runs when Project Inventory shows a Cloudflare target for the workspace package: a wrangler config, a cloudflare Nitro preset, Cloudflare tooling dependencies such as wrangler or @cloudflare/workers-types, a cloudflare package keyword, or `cloudflare:` imports in the file.",
    recommendedReplacement:
      "Run the work inside als.run(store, callback) so the store is scoped to the callback. If the call has to stay for Node.js runtimes, wrap it in try/catch and keep a fallback that does not depend on enterWith().",
    examples: [
      {
        title: "Scope the store with run()",
        language: "ts",
        invalid:
          "// wrangler.toml present, or nitro preset 'cloudflare-module'\nimport { AsyncLocalStorage } from 'node:async_hooks'\n\nconst eventStorage = new AsyncLocalStorage<H3Event>()\n\nexport function enterEvent(event: H3Event) {\n  eventStorage.enterWith(event)\n}",
        valid:
          "// wrangler.toml present, or nitro preset 'cloudflare-module'\nimport { AsyncLocalStorage } from 'node:async_hooks'\n\nconst eventStorage = new AsyncLocalStorage<H3Event>()\n\nexport function runWithEvent<T>(event: H3Event, callback: () => T): T {\n  return eventStorage.run(event, callback)\n}",
      },
    ],
  },
  "nitro/cache/no-module-scope-response-cache": {
    description:
      "Report module-scope Maps and reassigned variables that server code uses as hand-rolled TTL caches for upstream responses.",
    why: "Each server instance or worker isolate keeps its own module-scope cache outside Nitro's cache storage and invalidation controls. The cache's size, lifetime and sharing depend on how the code stores and reuses entries.",
    recommendedReplacement:
      "Keep credentials and other sensitive values in memory. Consider defineCachedFunction() only for values that are safe to serialize to cache storage and have a lifetime a fixed maxAge can preserve. Keep any per-value expiry and explicit invalidation the code relies on. If you migrate, include all inputs that vary the response in getKey, including user or tenant when applicable.",
    examples: [
      {
        title: "Cache upstream responses with defineCachedFunction",
        language: "ts",
        invalid:
          "const labelCache = new Map<string, { labels: string[]; expiry: number }>()\n\nexport async function getLabels(group: string) {\n  const cached = labelCache.get(group)\n  if (cached && cached.expiry > Date.now()) return cached.labels\n  const labels = await $fetch<string[]>(`/labels/${group}`)\n  labelCache.set(group, { labels, expiry: Date.now() + 60_000 })\n  return labels\n}",
        valid:
          "export const getLabels = defineCachedFunction(\n  (group: string) => $fetch<string[]>(`/labels/${group}`),\n  { name: 'labels', maxAge: 60, getKey: (group: string) => group },\n)",
      },
    ],
  },
  "nitro/cache/require-varies-for-header-read": {
    description:
      "Reports request headers and cookies read inside a cached event handler when Nitro strips them from the request it passes to that handler. Covers getHeader, getRequestHeader, getCookie, parseCookies, event.headers.get, event.req.headers.get, and event.node.req.headers with a literal name. Nitro 2 handlers are defineCachedEventHandler and cachedEventHandler; Nitro 3 handlers are defineCachedHandler from nitro/cache. Dynamic options, spreads, headersOnly, Nitro 3 shouldBypassCache, and unresolved Nitro 3 cache defaults are evidence gaps and stay quiet.",
    why: "Nitro narrows the request to the headers listed in varies. Nitro 3 also keeps host, keeps authorization when allowAuthorization is true, and filters cookies to the names in a nonempty allowCookies list, even if varies includes cookie. Nitro 3 uses the live request when it bypasses the cache, for example for non-GET/HEAD methods or requests with a Range header. Without a varying input in the cache key, requests for different tenants, languages, or users can share one response.",
    recommendedReplacement:
      "Add each header the handler reads to varies to pass it through to the cached handler. Nitro's default cache key varies by these headers. If you supply a custom getKey, include the inputs the response varies on in that key, or remove it to use Nitro's default key. In Nitro 3, use allowCookies to pass through named cookies instead of varying on the whole cookie header.",
    examples: [
      {
        title: "List the header in varies",
        language: "ts",
        invalid:
          "export default defineCachedEventHandler((event) => {\n  const tenant = getHeader(event, 'x-tenant')\n  return loadDashboard(tenant)\n}, { maxAge: 60 })",
        valid:
          "export default defineCachedEventHandler((event) => {\n  const tenant = getHeader(event, 'x-tenant')\n  return loadDashboard(tenant)\n}, { maxAge: 60, varies: ['x-tenant'] })",
      },
    ],
  },
  "nitro/config/require-absolute-generated-paths": {
    description:
      "Finds Nitro handlers and plugins that Vite plugins, Nuxt modules or Nitro modules register with relative paths.",
    why: "Nitro resolves a registered handler or plugin path against its own rootDir, not against the file that registers it or the directory the file was written to. A file written to resolve(root, '.generated/handler.ts') and registered as '.generated/handler.ts' loads only when root equals Nitro's rootDir. In a monorepo, with a custom srcDir, or with a Vite root that differs from the Nitro root, Nitro looks in the wrong directory and the build fails to resolve the handler. Doctor checks files that import from vite, nitro, nitropack, @nuxt/kit, or @nuxt/schema: relative literals and const paths in handler objects (with a route, middleware, method, or lazy key), in nitro.plugins arrays, and in addPlugin/addServerPlugin calls on createNitroServerKit/createNitroConfigKit builders. It skips config files, tests, runtime directories, and @nuxt/kit helper arguments (reported by nuxt/module/resolve-runtime-paths).",
    recommendedReplacement:
      "Register the absolute path you wrote the file to, for example resolve(root, '.generated/handler.ts'). For a file shipped in the package, use createResolver(import.meta.url).resolve('./runtime/handler').",
    examples: [
      {
        title: "Register generated handlers with the path they were written to",
        language: "ts",
        invalid:
          "const middleware = '.generated/nitro/middleware.ts'\nawait writeFile(resolve(root, middleware), code)\nnitroConfig.handlers.push({ handler: middleware, middleware: true })",
        valid:
          "const middleware = resolve(root, '.generated/nitro/middleware.ts')\nawait writeFile(middleware, code)\nnitroConfig.handlers.push({ handler: middleware, middleware: true })",
      },
    ],
  },
  "nitro/context/no-navigateto-in-nitro": {
    examples: [
      {
        title: "Redirect in Nitro 2 / H3 v1",
        language: "ts",
        invalid: "export default defineEventHandler(() => {\n  return navigateTo('/login')\n})",
        valid:
          "export default defineEventHandler((event) => {\n  return sendRedirect(event, '/login', 302)\n})",
      },
      {
        title: "Redirect in Nitro 3 / H3 v2",
        language: "ts",
        invalid: "export default defineHandler(() => {\n  return navigateTo('/login')\n})",
        valid:
          "import { defineHandler, redirect } from 'nitro/h3'\n\nexport default defineHandler(() => redirect('/login', 302))",
      },
    ],
  },
  "nitro/context/no-usenuxtapp-in-nitro": {
    examples: [
      {
        title: "Read runtime config from the event instead of useNuxtApp()",
        language: "ts",
        invalid:
          "export default defineEventHandler(() => {\n  const { $config } = useNuxtApp()\n  return { apiBase: $config.public.apiBase }\n})",
        valid:
          "export default defineEventHandler((event) => {\n  const config = useRuntimeConfig(event)\n  return { apiBase: config.public.apiBase }\n})",
      },
    ],
  },
  "h3/request/prefer-assert-method": {
    examples: [
      {
        title: "Use assertMethod",
        language: "ts",
        invalid:
          'import { defineHandler, HTTPError } from "h3"\n\nexport const webhook = defineHandler(async (event) => {\n  if (event.req.method !== "POST") {\n    throw new HTTPError({ status: 405 })\n  }\n  return handleWebhook(await event.req.json())\n})',
        valid:
          'import { assertMethod, defineHandler } from "h3"\n\nexport const webhook = defineHandler(async (event) => {\n  assertMethod(event, "POST")\n  return handleWebhook(await event.req.json())\n})',
      },
    ],
  },
  "h3/request/prefer-validated-body": {
    examples: [
      {
        title: "Combine body reading and validation",
        language: "ts",
        invalid:
          'import { defineHandler, readBody } from "h3"\nimport { z } from "zod"\n\nconst User = z.object({ name: z.string().min(1) })\n\nexport default defineHandler(async (event) => {\n  const user = User.parse(await readBody(event))\n  return createUser(user)\n})',
        valid:
          'import { defineHandler, readValidatedBody } from "h3"\nimport { z } from "zod"\n\nconst User = z.object({ name: z.string().min(1) })\n\nexport default defineHandler(async (event) => {\n  const user = await readValidatedBody(event, (input) => User.parse(input))\n  return createUser(user)\n})',
      },
    ],
  },
  "h3/request/prefer-validated-query": {
    examples: [
      {
        title: "Combine query reading and validation",
        language: "ts",
        invalid:
          'import { defineHandler, getQuery } from "h3"\nimport { z } from "zod"\n\nconst Search = z.object({ q: z.string().min(1) })\n\nexport default defineHandler(async (event) => {\n  const { q } = Search.parse(getQuery(event))\n  return search(q)\n})',
        valid:
          'import { defineHandler, getValidatedQuery } from "h3"\nimport { z } from "zod"\n\nconst Search = z.object({ q: z.string().min(1) })\n\nexport default defineHandler(async (event) => {\n  const { q } = await getValidatedQuery(event, (input) => Search.parse(input))\n  return search(q)\n})',
      },
    ],
  },
  "h3/request/prefer-validated-router-params": {
    examples: [
      {
        title: "Combine route param reading and validation",
        language: "ts",
        invalid:
          'import { defineHandler, getRouterParams } from "h3"\nimport { z } from "zod"\n\nconst Params = z.object({ id: z.string().uuid() })\n\nexport default defineHandler(async (event) => {\n  const { id } = Params.parse(getRouterParams(event))\n  return loadItem(id)\n})',
        valid:
          'import { defineHandler, getValidatedRouterParams } from "h3"\nimport { z } from "zod"\n\nconst Params = z.object({ id: z.string().uuid() })\n\nexport default defineHandler(async (event) => {\n  const { id } = await getValidatedRouterParams(event, (input) => Params.parse(input))\n  return loadItem(id)\n})',
      },
    ],
  },
  "h3/request/prefer-get-request-ip": {
    examples: [
      {
        title: "Use getRequestIP",
        language: "ts",
        invalid:
          'import { defineHandler } from "h3"\n\nexport default defineHandler((event) => {\n  return rateLimit(event.req.headers.get("x-forwarded-for"))\n})',
        valid:
          'import { defineHandler, getRequestIP } from "h3"\n\nexport default defineHandler((event) => {\n  return rateLimit(getRequestIP(event))\n})',
      },
    ],
  },
  "nitro/runtime/no-process-env-in-server": {
    examples: [
      {
        title: "Read the mail sender from runtime config",
        language: "ts",
        invalid:
          "// server/api/contact.post.ts\nexport default defineEventHandler(async (event) => {\n  const from = process.env.MAIL_FROM\n  return sendMail({ from, ...(await readBody(event)) })\n})",
        valid:
          "// nuxt.config.ts has runtimeConfig: { mailFrom: '' }; deploy with NUXT_MAIL_FROM\n// server/api/contact.post.ts\nexport default defineEventHandler(async (event) => {\n  const { mailFrom } = useRuntimeConfig(event)\n  return sendMail({ from: mailFrom, ...(await readBody(event)) })\n})",
      },
    ],
  },
  "nitro/runtime/no-runtime-config-in-response": {
    description:
      "Report Nitro handlers that return the whole object useRuntimeConfig() gives them: the config itself or a const bound to it, an object literal ending in a spread of it, or an object literal with it as a property value, also when serialized with JSON.stringify() or Response.json().",
    why: "useRuntimeConfig() returns every runtimeConfig key, including the private ones that stay on the server and that Nitro fills from NITRO_ and NUXT_ environment variables, such as API secrets and database URLs. Nuxt only sends runtimeConfig.public and app to the browser; a handler that returns the whole object sends the rest to any client that calls the route. Doctor only checks what the handler's own return statements send. It does not report single keys or groups such as config.stripe, values nested deeper than one object literal, or properties a later spread or key can overwrite.",
    recommendedReplacement:
      "Return only the fields the client needs, such as config.public.siteUrl, and keep values meant for the client under runtimeConfig.public.",
    examples: [
      {
        title: "Return the public value the client needs",
        language: "ts",
        invalid:
          "export default defineEventHandler((event) => {\n  const config = useRuntimeConfig(event)\n  return { ok: true, config }\n})",
        valid:
          "export default defineEventHandler((event) => {\n  const config = useRuntimeConfig(event)\n  return { ok: true, site: config.public.siteUrl }\n})",
      },
    ],
  },
  "nitro/handler/require-waituntil-for-background-work": {
    description:
      "Report $fetch(), fetch(), event.fetch() and storage calls that a Nitro handler starts as a bare statement, without awaiting, returning or passing them to event.waitUntil(), on deployment presets where Nitro forwards waitUntil to the platform.",
    why: "Cloudflare Workers and Vercel Functions can stop running once the response is sent, so a request or storage write the handler did not wait for can be cut off without an error. Nitro forwards event.waitUntil() to the platform's waitUntil on the Cloudflare presets (Nitro 2 and 3) and on Vercel (Nitro 3 only). Doctor reports only when the config names one of those presets statically and stays quiet for other or unknown presets. This is not a generic no-floating-promises check: a floating promise is fine in a long-lived Node.js server, and the fix here is event.waitUntil(), which only exists because of the platform. Doctor only counts calls it knows return a promise, and only statements in the handler body itself.",
    recommendedReplacement:
      "Pass the promise to event.waitUntil() so the platform keeps the request alive until it settles, or await it when the response depends on it.",
    examples: [
      {
        title: "Keep the webhook alive with event.waitUntil()",
        language: "ts",
        invalid:
          "// nitro.config.ts: export default defineNitroConfig({ preset: 'cloudflare-module' })\n\n// server/api/order.post.ts\nexport default defineEventHandler(async (event) => {\n  const order = await readBody(event)\n  $fetch('https://hooks.example.com/order', { method: 'POST', body: order })\n  return { ok: true }\n})",
        valid:
          "// nitro.config.ts: export default defineNitroConfig({ preset: 'cloudflare-module' })\n\n// server/api/order.post.ts\nexport default defineEventHandler(async (event) => {\n  const order = await readBody(event)\n  event.waitUntil($fetch('https://hooks.example.com/order', { method: 'POST', body: order }))\n  return { ok: true }\n})",
      },
    ],
  },
  "nitro/storage/no-undeclared-mount": {
    description:
      "Reports useStorage() and useKV() calls whose base no production storage mount covers.",
    why: "unstorage sends a key to the longest matching mount, then falls back to the root mount, which defaults to an in-memory driver. A mount declared only in devStorage does not apply in production. Doctor checks Nitro 2 storage and bundledStorage, Nitro 3 kv (or its storage alias), and the built-in mounts for the detected version and preset. A parent base can list its mounted descendants, but a specific item key only uses a mount that covers that key. In a Nuxt app with a current Doctor manifest, Doctor reads the mounts Nitro resolved after every module and layer ran, so only a runtime plugin that mounts storage leaves a gap. Otherwise Doctor records an evidence gap and skips the check when unreadable config, a module or layer, or a runtime storage mount could change the production mount table.",
    recommendedReplacement:
      "Declare a production mount for the base under nitro.storage (Nitro 2 and Nuxt) or kv (Nitro 3), or move the keys to a base you already mount.",
    examples: [
      {
        title: "Mount the base for production, not only dev",
        language: "ts",
        invalid:
          "// nuxt.config.ts\nexport default defineNuxtConfig({\n  nitro: { devStorage: { sessions: { driver: 'fs', base: './.data/sessions' } } },\n})\n\n// server/api/session.get.ts\nexport default defineEventHandler(() => useStorage('sessions').getKeys())",
        valid:
          "// nuxt.config.ts\nexport default defineNuxtConfig({\n  nitro: {\n    storage: { sessions: { driver: 'redis', url: process.env.REDIS_URL } },\n    devStorage: { sessions: { driver: 'fs', base: './.data/sessions' } },\n  },\n})\n\n// server/api/session.get.ts\nexport default defineEventHandler(() => useStorage('sessions').getKeys())",
      },
    ],
  },
  "nitro/security/require-declared-guard": {
    description:
      "For every Nitro route that a Declared Guard in Doctor config matches, prove that the guard runs before the route reads the request body or storage: awaited at the top of the handler, in h3's onRequest hook, or in server middleware mounted on a route that covers it. A call through a renamed import or as a method of the same name, such as auth.requireAdmin(event), counts as the guard. Reports a missing guard (NITRO0038), a guard that runs after a body or storage read or only behind a condition (NITRO0039), and a declaration that matches no route (NITRO0040).",
    why: "A guard function is only as good as the routes that call it. Nitro runs server middleware for every request and then the route handler, so a guard protects a route only when one of them calls it before the route touches data. A new file under server/api/admin/ that forgets the call is public. Doctor checks the routes the project says need the guard, by name, instead of guessing which helpers authorize. It reads route files from Nitro's scan directories and, in Nuxt, the routes a current Doctor manifest lists. A guard behind any condition other than a request path prefix Doctor can evaluate, a project function the route calls before it reads (which may call the guard where Doctor does not look), and middleware registered through config Doctor does not read are partial evidence, reported with heuristic confidence; a declaration that matches nothing is only reported when Doctor can list every route.",
    recommendedReplacement:
      "Await the guard as the first statement of the handler, or call it from server middleware without a path condition. Fix or remove a declaration that matches no route.",
    examples: [
      {
        title: "Run the declared guard before reading the body",
        language: "ts",
        invalid:
          '// doctor.config.json: { "guards": [{ "routes": "/api/admin/**", "guard": "requireAdmin" }] }\n\n// server/api/admin/invite.post.ts\nexport default defineEventHandler(async (event) => {\n  const body = await readBody(event)\n  await requireAdmin(event)\n  return useStorage("data").setItem(`invite:${body.email}`, body)\n})',
        valid:
          '// doctor.config.json: { "guards": [{ "routes": "/api/admin/**", "guard": "requireAdmin" }] }\n\n// server/api/admin/invite.post.ts\nexport default defineEventHandler(async (event) => {\n  await requireAdmin(event)\n  const body = await readBody(event)\n  return useStorage("data").setItem(`invite:${body.email}`, body)\n})',
      },
    ],
  },
  "nitro/runtime/require-event-runtime-config-in-server": {
    examples: [
      {
        title: "Pass event to runtime config",
        language: "ts",
        invalid:
          "export default defineEventHandler(async () => {\n  const { apiBase } = useRuntimeConfig()\n  return await $fetch(`${apiBase}/status`)\n})",
        valid:
          "export default defineEventHandler(async (event) => {\n  const { apiBase } = useRuntimeConfig(event)\n  return await $fetch(`${apiBase}/status`)\n})",
      },
    ],
  },
  "nitro/runtime/no-event-runtime-config-in-server": {
    examples: [
      {
        title: "Use the Nitro 3 runtime config signature",
        language: "ts",
        invalid:
          "export default defineHandler(async (event) => {\n  const { apiBase } = useRuntimeConfig(event)\n  return await fetch(`${apiBase}/status`).then((r) => r.json())\n})",
        valid:
          "export default defineHandler(async () => {\n  const { apiBase } = useRuntimeConfig()\n  return await fetch(`${apiBase}/status`).then((r) => r.json())\n})",
      },
    ],
  },
  "nitro/h3/prefer-nitro-h3": {
    examples: [
      {
        title: "Import H3 through Nitro",
        language: "ts",
        invalid: 'import { HTTPError, defineHandler } from "h3"',
        valid: 'import { HTTPError, defineHandler } from "nitro/h3"',
      },
    ],
  },
  "nitro/dependencies/declare-nitro": {
    examples: [
      {
        title: "Declare nitro as a peer for host-runtime imports",
        language: "ts",
        invalid:
          '// package.json\n// { "name": "@acme/blob", "exports": "./dist/index.mjs", "dependencies": { "nitro": "^3.0.0" } }\n\n// src/runtime/blob.ts\nimport { useStorage } from "nitro/storage"\nexport const blobs = () => useStorage("blob")',
        valid:
          '// package.json\n// { "name": "@acme/blob", "exports": "./dist/index.mjs", "peerDependencies": { "nitro": "^3.0.0" }, "devDependencies": { "nitro": "^3.0.0" } }\n\n// src/runtime/blob.ts\nimport { useStorage } from "nitro/storage"\nexport const blobs = () => useStorage("blob")',
      },
      {
        title: "Declare nitro when importing nitro/h3 without any nitro dependency",
        language: "ts",
        invalid:
          '// package.json\n// { "name": "@acme/routes", "exports": "./dist/index.mjs" }\n\n// src/index.ts\nimport { defineHandler } from "nitro/h3"\nexport const ping = defineHandler(() => "pong")',
        valid:
          '// package.json\n// { "name": "@acme/routes", "exports": "./dist/index.mjs", "peerDependencies": { "nitro": "^3.0.0" }, "devDependencies": { "nitro": "^3.0.0" } }\n\n// src/index.ts\nimport { defineHandler } from "nitro/h3"\nexport const ping = defineHandler(() => "pong")',
      },
    ],
  },
  "nitro/migration/no-v2-imports": {
    examples: [
      {
        title: "Use the Nitro 3 package name",
        language: "ts",
        invalid: 'import { defineNitroConfig } from "nitropack/config"',
        valid: 'import { defineConfig } from "nitro"',
      },
    ],
  },
  "nitro/middleware/no-implicit-response": {
    description:
      "Reports server middleware whose default-exported handler returns the result of an assignment, such as an arrow body `event.context.user = user`, `Object.assign(event.context, ...)`, or `return event.context.x = value`. Only files Nitro scans from middleware/ are checked. Explicit return values, such as createError() or sendRedirect(), are left alone. Unresolved layers, environment overrides, custom scan suffixes, ignore options, and .nuxtignore are evidence gaps.",
    why: "Nitro runs every middleware before the route handler and treats any value a middleware returns, other than undefined, as the response. An arrow function with an assignment body returns the assigned value, so a middleware that only meant to set event.context ends every request with that value and the route handler never runs.",
    recommendedReplacement:
      "For an arrow expression body, use a block body that performs the assignment without returning a value. For a return statement, evaluate the assignment and then use a bare return on the same branch to preserve the early exit.",
    examples: [
      {
        title: "Use a block body for context assignments",
        language: "ts",
        invalid:
          "export default defineEventHandler((event) => event.context.user = getUser(event))",
        valid:
          "export default defineEventHandler((event) => {\n  event.context.user = getUser(event)\n})",
      },
    ],
  },
  "nitro/routes/require-default-handler": {
    description:
      "Requires every file in a statically resolved Nitro api/ or routes/ directory to default-export an event handler and keep helpers out of the route tree. Default exports that can never serve an event, such as plain objects, constants, classes, or functions that take data instead of an event, count as missing handlers. List exports a build step reads on purpose, such as route metadata, in the allowedExports option. The rule stays disabled for ambiguous configs or configured scanDirs, apiDir, or routesDir until resolved Runtime Evidence is available.",
    why: "Nitro registers every file under server/api and server/routes as a route. A helper module placed there becomes a public URL with no working handler, and other routes that import it pull in a route module.",
    recommendedReplacement:
      "Default-export a handler from each route file. Move shared helpers to server/utils/, where Nitro 2 and Nuxt auto-import them, and keep only type exports next to the handler.",
    examples: [
      {
        title: "Move route helpers to server/utils",
        language: "ts",
        invalid:
          "// server/api/db.ts\nexport function getDb() {\n  return drizzle(useRuntimeConfig().databaseUrl)\n}",
        valid:
          "// server/utils/db.ts\nexport function getDb() {\n  return drizzle(useRuntimeConfig().databaseUrl)\n}\n\n// server/api/users.get.ts\nexport default defineEventHandler(() => getDb().select().from(users))",
      },
    ],
  },
  "nitro/state/no-request-data-in-module-state": {
    description:
      "Report module-scope variables, objects, and Maps that Nitro server code fills with request data.",
    why: "Nitro imports each server module once per process. A lazy route handler is imported on its first request and h3 keeps the resolved handler, so every later request calls into the same module. Only the event, and the event.context object h3 creates with it, belong to one request. A module-scope let, an object written under a fixed key, or a Map set under a constant key that a handler fills from the event, its query, body, headers, cookies, or session is shared by every concurrent request, so one user's value can end up in another user's response. Doctor reports writes from h3 request utilities and from the event a handler receives. It skips stores keyed per request, such as a Map keyed by the route parameter, values whose origin the file does not show, and files outside a Nitro server directory. For Object.assign, Doctor skips slots when it cannot establish what a local source object contains at copy time; a shallow spread does not protect nested values from mutation.",
    recommendedReplacement:
      "Keep per-request values in local variables, or on event.context when middleware hands them to the route. A module-scope cache is fine when its key covers everything the value depends on; for upstream responses use defineCachedFunction with a getKey that includes the user or tenant.",
    examples: [
      {
        title: "Keep request data on the event",
        language: "ts",
        invalid:
          "let currentUser: string | undefined\n\nexport default defineEventHandler((event) => {\n  currentUser = getCookie(event, 'user-id')\n  return getOrders(currentUser)\n})",
        valid:
          "export default defineEventHandler((event) => {\n  const userId = getCookie(event, 'user-id')\n  event.context.userId = userId\n  return getOrders(userId)\n})",
      },
    ],
  },
  "nitro/routes/no-shadowed-file-handler": {
    description:
      "Reports a route file when another file in the same api/ or routes/ directory resolves to the same route, method, and environment, and Nitro keeps the other one. A method-less handler next to a method handler is not reported, and neither are overrides across Nuxt layers. Unresolved layers, environment overrides, custom scan directories or suffixes, and ignore options are evidence gaps.",
    why: "Nitro registers the first scanned file for each route, method, and environment and silently drops the rest. Two files such as api/users.ts and api/users/index.ts both serve /api/users, so one of them never runs and edits to it have no effect.",
    recommendedReplacement:
      "Delete or rename one of the files. Keep one handler per route, or give each file a method suffix when they handle different methods.",
    examples: [
      {
        title: "Keep one file per route",
        language: "ts",
        invalid:
          "// server/api/users.ts          (kept by Nitro)\nexport default defineEventHandler(() => listUsers())\n\n// server/api/users/index.ts    (same route /api/users, shadowed)\nexport default defineEventHandler(() => listActiveUsers())",
        valid:
          "// Delete server/api/users.ts and keep the handler you meant to serve\n// server/api/users/index.ts\nexport default defineEventHandler(() => listActiveUsers())",
      },
      {
        title: "Use method suffixes when the two files handle different methods",
        language: "ts",
        invalid:
          "// server/api/users.ts\nexport default defineEventHandler(() => listUsers())\n\n// server/api/users/index.ts\nexport default defineEventHandler((event) => createUser(event))",
        valid:
          "// server/api/users.get.ts\nexport default defineEventHandler(() => listUsers())\n\n// server/api/users.post.ts\nexport default defineEventHandler((event) => createUser(event))",
      },
    ],
  },
  "nitro/structure/prefer-server-utils": {
    description:
      "Nitro 2 (including Nuxt 4) with server auto-imports enabled. Suggests moving a helper to server/utils when a route, middleware, plugin, or task imports it by relative path or alias from another directory under the server directory, such as server/lib.",
    why: "Nitro 2 auto-imports the exports of server/utils in server code and generates their types. A helper in server/lib or server/helpers needs an explicit import in every file that uses it. Doctor skips directories with their own meaning (db, database, migrations, types, emails, templates, assets, public, modules), directories listed in imports.dirs, files with use workflow or use step directives, and files whose name is already taken in server/utils.",
    recommendedReplacement:
      "Move the file to server/utils/, delete the import, and update or delete the imports of every other file that used the old path.",
    examples: [
      {
        title: "Let Nitro auto-import server helpers",
        language: "ts",
        invalid:
          "// server/api/admin/users.get.ts\nimport { requireAdmin } from '../../lib/auth'\nimport { paginate } from '../../helpers/paginate'\n\nexport default defineEventHandler(async (event) => {\n  await requireAdmin(event)\n  return paginate(event, users)\n})",
        valid:
          "// server/utils/auth.ts exports requireAdmin\n// server/utils/paginate.ts exports paginate\n\n// server/api/admin/users.get.ts\nexport default defineEventHandler(async (event) => {\n  await requireAdmin(event)\n  return paginate(event, users)\n})",
      },
    ],
  },
  "h3/migration/no-removed-exports": {
    examples: [
      {
        title: "Return the response body",
        language: "ts",
        invalid:
          'import { defineHandler, send } from "h3"\n\nexport default defineHandler((event) => {\n  return send(event, "ready")\n})',
        valid:
          'import { defineHandler } from "h3"\n\nexport default defineHandler(() => {\n  return "ready"\n})',
      },
      {
        title: "Type the app as H3",
        language: "ts",
        invalid: 'import type { App } from "h3"\n\nexport function mount(app: App) {}',
        valid: 'import type { H3 } from "h3"\n\nexport function mount(app: H3) {}',
      },
    ],
  },
  "h3/migration/prefer-redirect-response": {
    examples: [
      {
        title: "Return an H3 v2 redirect",
        language: "ts",
        invalid:
          'import { defineHandler, sendRedirect } from "h3"\n\nexport default defineHandler((event) => {\n  return sendRedirect(event, "/login")\n})',
        valid:
          'import { defineHandler, redirect } from "h3"\n\nexport default defineHandler(() => {\n  return redirect("/login")\n})',
      },
    ],
  },
  "h3/migration/prefer-with-base": {
    examples: [
      {
        title: "Use the H3 v2 path-prefix wrapper",
        language: "ts",
        invalid:
          'import { H3, useBase } from "h3"\n\nconst api = new H3().get("/users", listUsers)\nexport const handler = useBase("/api", api.handler)',
        valid:
          'import { H3, withBase } from "h3"\n\nconst api = new H3().get("/users", listUsers)\nexport const handler = withBase("/api", api.handler)',
      },
    ],
  },
  "h3/response/no-event-first-arg": {
    examples: [
      {
        title: "Return the helper without the event",
        language: "ts",
        invalid:
          'import { defineHandler, redirect } from "h3"\n\nexport default defineHandler((event) => {\n  return redirect(event, "/login")\n})',
        valid:
          'import { defineHandler, redirect } from "h3"\n\nexport default defineHandler(() => {\n  return redirect("/login")\n})',
      },
    ],
  },
  "h3/response/no-discarded-response": {
    examples: [
      {
        title: "Return the redirect",
        language: "ts",
        invalid:
          'import { defineHandler, redirect } from "h3"\n\nexport default defineHandler((event) => {\n  if (!event.context.user) redirect("/login")\n  return "dashboard"\n})',
        valid:
          'import { defineHandler, redirect } from "h3"\n\nexport default defineHandler((event) => {\n  if (!event.context.user) return redirect("/login")\n  return "dashboard"\n})',
      },
    ],
  },
  "h3/response/no-prepared-status-with-response": {
    examples: [
      {
        title: "Set the status on the Response",
        language: "ts",
        invalid:
          'import { defineHandler } from "h3"\n\nexport default defineHandler((event) => {\n  event.res.status = 201\n  return new Response("created")\n})',
        valid:
          'import { defineHandler } from "h3"\n\nexport default defineHandler(() => {\n  return new Response("created", { status: 201 })\n})',
      },
    ],
  },
  "h3/response/no-html-plain-string": {
    examples: [
      {
        title: "Use the html tagged template",
        language: "ts",
        invalid:
          'import { defineHandler, html } from "h3"\n\nexport default defineHandler(() => {\n  return html("<h1>Hello</h1>")\n})',
        valid:
          'import { defineHandler, html } from "h3"\n\nexport default defineHandler(() => {\n  return html`<h1>Hello</h1>`\n})',
      },
    ],
  },
  "h3/errors/no-numeric-create-error": {
    examples: [
      {
        title: "Pass the status in an object (H3 v2)",
        language: "ts",
        invalid:
          'import { createError, defineHandler } from "h3"\n\nexport default defineHandler(() => {\n  throw createError(404)\n})',
        valid:
          'import { createError, defineHandler } from "h3"\n\nexport default defineHandler(() => {\n  throw createError({ status: 404 })\n})',
      },
      {
        title: "Pass the status in an object (H3 v1)",
        language: "ts",
        invalid:
          'import { createError, defineEventHandler } from "h3"\n\nexport default defineEventHandler(() => {\n  throw createError(404)\n})',
        valid:
          'import { createError, defineEventHandler } from "h3"\n\nexport default defineEventHandler(() => {\n  throw createError({ statusCode: 404 })\n})',
      },
    ],
  },
  "h3/errors/no-throw-plain-object": {
    examples: [
      {
        title: "Throw an HTTPError",
        language: "ts",
        invalid:
          'import { defineHandler } from "h3"\n\nexport default defineHandler(() => {\n  throw { statusCode: 404, message: "Not found" }\n})',
        valid:
          'import { defineHandler, HTTPError } from "h3"\n\nexport default defineHandler(() => {\n  throw new HTTPError({ status: 404, message: "Not found" })\n})',
      },
    ],
  },
  "h3/body/no-double-body-read": {
    examples: [
      {
        title: "Read the body once",
        language: "ts",
        invalid:
          'import { defineHandler, readBody } from "h3"\n\nexport default defineHandler(async (event) => {\n  await audit(await readBody(event))\n  return save(await readBody(event))\n})',
        valid:
          'import { defineHandler, readBody } from "h3"\n\nexport default defineHandler(async (event) => {\n  const body = await readBody(event)\n  await audit(body)\n  return save(body)\n})',
      },
    ],
  },
  "h3/security/session-password-too-short": {
    examples: [
      {
        title: "Read the session password from the environment",
        language: "ts",
        invalid:
          'import { defineHandler, useSession } from "h3"\n\nexport default defineHandler((event) => {\n  return useSession(event, { password: "dev-secret" })\n})',
        valid:
          'import { defineHandler, useSession } from "h3"\n\nconst password = process.env.SESSION_PASSWORD\nif (!password) throw new Error("SESSION_PASSWORD is not set")\n\nexport default defineHandler((event) => {\n  return useSession(event, { password })\n})',
      },
    ],
  },
  "h3/migration/no-ignored-hooks": {
    examples: [
      {
        title: "Move handler hooks into middleware",
        language: "ts",
        invalid:
          'import { defineHandler } from "h3"\n\nexport default defineHandler({\n  onRequest: [auth],\n  handler: () => "ok",\n})',
        valid:
          'import { defineHandler } from "h3"\n\nexport default defineHandler({\n  middleware: [auth],\n  handler: () => "ok",\n})',
      },
    ],
  },
  "h3/migration/no-removed-router-api": {
    examples: [
      {
        title: "Register routes on the app",
        language: "ts",
        invalid:
          'import { createApp, createRouter } from "h3"\n\nconst app = createApp()\nconst router = createRouter()\nrouter.add("/items", listItems)\napp.use(router)',
        valid: 'import { H3 } from "h3"\n\nconst app = new H3()\napp.all("/items", listItems)',
      },
    ],
  },
  "h3/middleware/no-exact-path-use": {
    examples: [
      {
        title: "Match nested paths with a wildcard",
        language: "ts",
        invalid:
          'import { H3 } from "h3"\n\nconst app = new H3()\napp.use("/api", (event) => {\n  requireApiKey(event)\n})',
        valid:
          'import { H3 } from "h3"\n\nconst app = new H3()\napp.use("/api/**", (event) => {\n  requireApiKey(event)\n})',
      },
    ],
  },
  "h3/security/no-guard-after-validation": {
    examples: [
      {
        title: "Check access in route middleware",
        language: "ts",
        invalid:
          'import { defineValidatedHandler } from "h3"\n\nexport default defineValidatedHandler({\n  validate: { query: InboxQuery },\n  handler: async (event) => {\n    const { user } = await requireUserSession(event)\n    return listInbox(user.id)\n  },\n})',
        valid:
          'import { defineValidatedHandler, onRequest } from "h3"\n\nexport default defineValidatedHandler({\n  middleware: [onRequest(async (event) => { await requireUserSession(event) })],\n  validate: { query: InboxQuery },\n  handler: async (event) => {\n    const { user } = await requireUserSession(event)\n    return listInbox(user.id)\n  },\n})',
      },
    ],
  },
  "nitro/server/no-browser-api": {
    examples: [
      {
        title: "Avoid browser APIs in server handlers",
        language: "ts",
        invalid: "export default defineEventHandler(() => {\n  return window.location.href\n})",
        valid:
          "export default defineEventHandler((event) => {\n  return getRequestURL(event).href\n})",
      },
    ],
  },
  "nitro/server/no-client-composables": {
    examples: [
      {
        title: "Avoid client composables in server handlers",
        language: "ts",
        invalid: "export default defineEventHandler(() => {\n  return useRoute().path\n})",
        valid:
          "export default defineEventHandler((event) => {\n  return getRequestURL(event).pathname\n})",
      },
    ],
  },
  "nuxt-better-auth/require-standard-auth-handler-mount": {
    description:
      "Finds a betterAuth() instance in a Nuxt project that has no /api/auth/** handler and no Better Auth Nuxt module.",
    why: "The Better Auth client sends sign-in, sign-out, and session requests to /api/auth/*. Nitro only serves that path if a catch-all handler passes the request to auth.handler; without it every auth call returns 404.",
    recommendedReplacement:
      "Add server/api/auth/[...all].ts that calls auth.handler(toWebRequest(event)).",
    examples: [
      {
        title: "Mount Better Auth handler",
        language: "ts",
        invalid:
          "// server/utils/auth.ts (and no server/api/auth/[...all].ts)\nexport const auth = betterAuth({ database: db })",
        valid:
          "// server/api/auth/[...all].ts\nexport default defineEventHandler((event) => auth.handler(toWebRequest(event)))",
      },
    ],
  },
  "nuxt-content/links/no-broken-internal-to-link": {
    description:
      "Flags internal links in Nuxt Content pages, through `to` props or Markdown links, that no content page, app page, server route, public file or redirect serves.",
    why: "A link to a route nothing serves renders a 404. Content pages are served without a `.html` extension, so links kept from a static-site generator break after a move to Nuxt Content.",
    recommendedReplacement:
      "Point the link at the content route, without `.html`, or add the missing page or a redirect route rule.",
    examples: [
      {
        title: "Fix broken content links",
        language: "md",
        invalid: '::card{to="/missing-page"}\nMissing page\n::',
        valid: '::card{to="/guide/getting-started"}\nGetting started\n::',
      },
    ],
  },
  "nuxt-content/no-querycontent-legacy-api": {
    description: "Finds queryContent() calls.",
    why: "Nuxt Content v3 removed queryContent(). Content is now queried per collection with queryCollection(), and collections are declared in content.config.ts.",
    recommendedReplacement:
      "Define the collection in content.config.ts and query it: queryCollection('blog').path(route.path).first().",
    examples: [
      {
        title: "Use queryCollection",
        language: "ts",
        invalid: "const post = await queryContent('/blog').where({ _path: route.path }).findOne()",
        valid: "const post = await queryCollection('blog').path(route.path).first()",
      },
    ],
  },
  "nuxt-image/prefer-nuxtimg": {
    description:
      "Finds raw <img> elements in projects that use Nuxt Image. Skips static sources that Vue and Vite bundle instead of serving as public URLs. Skips a known remote source only when the configured IPX provider passes its unlisted host through unchanged.",
    why: "<NuxtImg> sends the image through the configured provider, which resizes it and converts the format; a plain <img> serves the original file at full size.",
    recommendedReplacement: "Use <NuxtImg> with alt text and dimensions for optimized Nuxt images.",
    examples: [
      {
        title: "Use NuxtImg",
        language: "vue",
        invalid:
          '<template>\n  <img src="/hero.png" alt="Hero" width="1200" height="630">\n</template>',
        valid:
          '<template>\n  <NuxtImg src="/hero.png" alt="Hero" width="1200" height="630" />\n</template>',
      },
    ],
  },
  "nuxt-image/prefer-nuxtpicture-for-formats": {
    description:
      'Finds <NuxtImg> with format="avif" or format="webp". Skips a known remote source only when the selected IPX provider passes its unlisted host through unchanged.',
    why: '<NuxtImg format="avif"> renders one <img> that only serves AVIF, so browsers without AVIF support show a broken image. <NuxtPicture> renders a <picture> with one <source> per modern format and an <img> fallback in the original format, and the browser picks.',
    recommendedReplacement:
      'Use <NuxtPicture format="avif,webp"> so browsers without modern format support get the fallback <img>.',
    examples: [
      {
        title: "Use NuxtPicture for format negotiation",
        language: "vue",
        invalid:
          '<template>\n  <NuxtImg src="/hero.png" format="avif" alt="Product hero" width="1200" height="630" />\n</template>',
        valid:
          '<template>\n  <NuxtPicture src="/hero.png" format="avif,webp" alt="Product hero" width="1200" height="630" />\n</template>',
      },
    ],
  },
  "nuxt-image/prefer-responsive-dimensions": {
    description: "Finds <NuxtImg> and <NuxtPicture> with no width, height, or sizes.",
    why: "Without width and height the browser reserves no space, so the page shifts when the image loads. Without sizes or a width Nuxt Image cannot generate a srcset, and every device downloads the original size.",
    recommendedReplacement:
      'Set width and height to the rendered size, or set sizes (for example sizes="100vw md:50vw") for an image that scales with the layout.',
    examples: [
      {
        title: "Set dimensions and responsive sizes",
        language: "vue",
        invalid: '<template>\n  <NuxtImg src="/hero.png" alt="Product hero" />\n</template>',
        valid:
          '<template>\n  <NuxtImg src="/hero.png" alt="Product hero" width="1200" height="630" sizes="100vw md:50vw" />\n</template>',
      },
    ],
  },
  "nuxt-image/require-alt": {
    description:
      'Checks for missing alt on image elements. It skips images hidden by explicit aria-hidden="true" on the image or a known rendered ancestor, unless the image can have tabindex. It also skips images whose bindings may supply alt. Missing alt is a warning when the image has a presentational role that is not overridden.',
    why: "An alt attribute gives an image a text alternative or explicitly marks it as decorative.",
    recommendedReplacement:
      'Describe meaningful images in alt. Add alt="" when an image is decorative or repeats a visible label.',
    examples: [
      {
        title: "Add alt text",
        language: "vue",
        invalid: '<template>\n  <NuxtImg src="/team.jpg" width="640" height="480" />\n</template>',
        valid:
          '<template>\n  <NuxtImg src="/team.jpg" alt="The support team at the Madrid office" width="640" height="480" />\n</template>',
      },
      {
        title: "Mark a decorative image with an empty alt",
        language: "vue",
        invalid: '<template>\n  <NuxtImg src="/divider.svg" width="640" height="8" />\n</template>',
        valid:
          '<template>\n  <NuxtImg src="/divider.svg" alt="" width="640" height="8" />\n</template>',
      },
    ],
  },
  "nuxt-scripts/no-raw-third-party-script-tag": {
    description: "Finds <script src> tags with a remote URL in Vue templates.",
    why: "A raw script tag loads as soon as the HTML is parsed, on every page, before hydration. Nuxt Scripts loads it through useScript(), which waits for a trigger such as onNuxtReady, can be gated on consent, deduplicates the tag across components, and can be bundled or proxied through your own origin.",
    recommendedReplacement:
      "Load the script with useScript() or its registry composable (useScriptGoogleAnalytics, useScriptPlausibleAnalytics, etc.). For a script every page needs, add it to scripts.registry or scripts.globals in nuxt.config.",
    examples: [
      {
        title: "Load a third-party script with useScript()",
        language: "vue",
        invalid:
          '<template>\n  <div id="widget" />\n  <script src="https://cdn.example.com/widget.js" async />\n</template>',
        valid:
          "<script setup lang=\"ts\">\nuseScript('https://cdn.example.com/widget.js', { trigger: 'onNuxtReady' })\n</script>\n\n<template>\n  <div id=\"widget\" />\n</template>",
      },
    ],
  },
  "nuxt-scripts/no-third-party-config-script": {
    description: "Finds remote scripts configured in nuxt.config script entries.",
    why: "A script configured in app.head.script loads as soon as the HTML is parsed, on every page, before hydration. Nuxt Scripts loads it through useScript() or scripts.registry, which waits for a trigger such as onNuxtReady, can be gated on consent, deduplicates the tag across components, and can be bundled or proxied through your own origin.",
    recommendedReplacement:
      "Move the script out of app.head.script and load it with useScript(), its registry composable, or scripts.registry / scripts.globals in nuxt.config.",
    examples: [
      {
        title: "Load a global script through Nuxt Scripts",
        language: "ts",
        invalid:
          "// nuxt.config.ts\nexport default defineNuxtConfig({\n  app: { head: { script: [{ src: 'https://cdn.example.com/widget.js', defer: true }] } },\n})",
        valid:
          "// nuxt.config.ts\nexport default defineNuxtConfig({\n  modules: ['@nuxt/scripts'],\n})\n\n// app/app.vue <script setup>\nuseScript('https://cdn.example.com/widget.js', { trigger: 'onNuxtReady' })",
      },
    ],
  },
  "nuxt-scripts/no-third-party-usehead-script": {
    description: "Finds useHead() calls that add a remote script.",
    why: "A script added through useHead() loads as soon as the page renders, without lifecycle triggers or deduplication. Nuxt Scripts loads it through useScript(), which waits for a trigger such as onNuxtReady, can be gated on consent, deduplicates the tag across components, and can be bundled or proxied through your own origin.",
    recommendedReplacement:
      "Replace useHead({ script: [...] }) with useScript() or the matching Nuxt Scripts registry composable.",
    examples: [
      {
        title: "Load a script with useScript() instead of useHead()",
        language: "ts",
        invalid: "useHead({\n  script: [{ src: 'https://example.com/widget.js' }],\n})",
        valid: "useScript('https://example.com/widget.js', { trigger: 'onNuxtReady' })",
      },
    ],
  },
  "nuxt-ui/require-uapp-root": {
    description:
      "Finds useToast() and useOverlay() calls in an app whose root never renders <UApp>.",
    why: "<UApp> renders the Toaster and the overlay provider. Without it useToast().add() and useOverlay().create().open() store their state but nothing is mounted to show it, so toasts and programmatic modals never appear. <UApp> also provides the tooltip and locale configuration.",
    recommendedReplacement: "Wrap the content of app.vue in <UApp>.",
    examples: [
      {
        title: "Wrap app.vue in <UApp>",
        language: "vue",
        invalid:
          "<!-- app/components/SaveButton.vue calls useToast().add({ title: 'Saved' }) -->\n<!-- app/app.vue -->\n<template>\n  <NuxtLayout>\n    <NuxtPage />\n  </NuxtLayout>\n</template>",
        valid:
          "<!-- app/app.vue -->\n<template>\n  <UApp>\n    <NuxtLayout>\n      <NuxtPage />\n    </NuxtLayout>\n  </UApp>\n</template>",
      },
    ],
  },
  "nuxt/async-data-explicit-key-for-refreshable": {
    description:
      "Finds a keyed refreshNuxtData() call whose key no useFetch() or useAsyncData() call declares, while an unkeyed useFetch() fetches that same URL.",
    why: "Without a key option, Nuxt keys useFetch() by a hash of its call site and request, not by its URL. A keyed refresh using the URL therefore misses that fetch, while the returned refresh() already targets the generated key. This rule does not check clearNuxtData(), which can clear payload entries even if no async-data call registered the key.",
    recommendedReplacement:
      "Find the fetch the keyed refresh is meant for. Set its key option to the matching key, or use the refresh() that the fetch returns.",
    examples: [
      {
        title: "Give the intended fetch the key a keyed refresh names",
        language: "ts",
        invalid:
          "// app.vue\nconst { data: projects } = await useFetch('/api/projects')\n\n// pages/projects/[id].vue\nawait refreshNuxtData('/api/projects')",
        valid:
          "// app.vue\nconst { data: projects } = await useFetch('/api/projects', {\n  key: '/api/projects',\n})\n\n// pages/projects/[id].vue\nawait refreshNuxtData('/api/projects')",
      },
    ],
  },
  "nuxt/async-data-handler-pure": {
    description:
      "Finds side effects inside useAsyncData() handlers, which Nuxt can run again on refresh, watch, or key changes.",
    why: "Nuxt reruns an async-data handler whenever it refreshes the data, so a write or a toast inside it repeats. PUT, PATCH, and DELETE requests, and POST requests with a write-like pathname segment such as /save or /delete, are errors. Other POSTs are warnings, because many endpoints use POST only to carry a read query in the body. When the POST goes to this app's own server, with a root-relative URL or one built on useRequestURL().origin, Doctor reads the handler that serves it: a handler that only reads the request and returns a value is not reported, and one that writes through storage, a database, the file system, a session or cookie, or a PUT, PATCH, or DELETE request is an error. Handlers Doctor cannot follow, such as ones that call server utils or another module, keep the warning. List a read-only endpoint in this rule's readonlyPaths, or place /* nuxt-doctor: async-data-readonly */ inside the useAsyncData() call if all POSTs in that handler are read-only.",
    recommendedReplacement:
      "Return data from the handler and move writes to explicit event handlers or callOnce().",
    examples: [
      {
        title: "Keep async data handlers pure",
        language: "ts",
        invalid:
          "const { data } = await useAsyncData('orders', async () => {\n  await $fetch('/api/audit', { method: 'POST' })\n  return $fetch('/api/orders')\n})",
        valid:
          "const { data } = await useAsyncData('orders', () => {\n  return $fetch('/api/orders')\n})",
      },
    ],
  },
  "nuxt/async-data-no-mutation-methods": {
    description:
      "Finds useFetch() and useLazyFetch() calls with method: 'PUT', 'PATCH', or 'DELETE'.",
    why: "useFetch() runs during server rendering and again whenever its URL, watch sources, or refreshNuxtData() trigger it. A write placed there is sent on every render and every refresh, not once when the user acts.",
    recommendedReplacement:
      "Send the write with $fetch() inside the event handler that the user triggers.",
    examples: [
      {
        title: "Keep mutations out of useFetch",
        language: "ts",
        invalid: "const { data } = await useFetch(`/api/orders/${id}`, { method: 'DELETE' })",
        valid:
          "async function deleteOrder() {\n  await $fetch(`/api/orders/${id}`, { method: 'DELETE' })\n  await refreshNuxtData('orders')\n}",
      },
    ],
  },
  "nuxt/composables/export-name-matches-file": {
    description:
      "Finds Nuxt composable files whose auto-imported names do not match the file name or do not start with use.",
    why: "Nuxt auto-imports named exports from top-level composables/ files under their own names, and a default export under a name derived from the file name. When useCart.ts exports useShoppingCart, or fetch-user.ts default-exports a function that becomes fetchUser, readers cannot find a composable from its name or tell it is a composable at all.",
    recommendedReplacement:
      "Name the main export after the file (useCart.ts exports useCart; use-cart.ts also maps to useCart), and name files with default exports so the derived name starts with use. Run Nuxt prepare with the Doctor module to capture current composable scan evidence. Only files in that inventory are checked, respecting resolved layer source directories, disabled scanning, and ignored files. Index files, files without use* exports, and files where any use* export matches are not reported.",
    examples: [
      {
        title: "Export the composable the file name promises",
        language: "ts",
        invalid:
          "// app/composables/useCart.ts\nexport function useShoppingCart() {\n  return useState('cart', () => [])\n}",
        valid:
          "// app/composables/useCart.ts\nexport function useCart() {\n  return useState('cart', () => [])\n}",
      },
      {
        title: "Name default-export files with use",
        language: "ts",
        invalid:
          "// app/composables/fetch-user.ts (auto-imported as fetchUser)\nexport default function () {\n  return useFetch('/api/user')\n}",
        valid:
          "// app/composables/use-user.ts (auto-imported as useUser)\nexport default function () {\n  return useFetch('/api/user')\n}",
      },
    ],
  },
  "nuxt/composables/no-nested-autoimport-assumption": {
    description:
      "Reports a nested composable when a script references its name without an import and the app's auto-import evidence shows the name is unavailable. Without a resolved registry, the rule only checks source configurations it can interpret.",
    why: "Nuxt scans top-level composable files and follows their re-exports. A nested export outside that scan needs an explicit import.",
    recommendedReplacement:
      "Import the composable explicitly, re-export it from a top-level composables file, or configure imports.dirs.",
    examples: [
      {
        title: "Re-export a nested composable",
        language: "ts",
        invalid:
          "// app/composables/nested/useThing.ts\nexport function useThing() { return useState('thing') }\n// app/pages/index.vue (script setup)\nuseThing()",
        valid: "// app/composables/index.ts\nexport { useThing } from './nested/useThing'",
      },
    ],
  },
  "nuxt/context/no-composable-after-await": {
    description:
      "Finds Nuxt composables called after an await in an async function where Nuxt context or Vue component scope can be lost.",
    why: "Nuxt finds the current app through a context that is only set while setup, a plugin, or middleware runs synchronously. Nuxt's compiler restores it after await inside defineNuxtPlugin, defineNuxtRouteMiddleware, <script setup>, and defineNuxtComponent, but not inside your own async functions. There, a composable called after await throws during SSR. experimental.asyncContext keeps the Nuxt context across awaits, but not the Vue component instance.",
    recommendedReplacement:
      "Call the composable before the first await or from top-level script setup. A captured Nuxt app can restore Nuxt context with runWithContext.",
    examples: [
      {
        title: "Call composables before await",
        language: "ts",
        invalid:
          "// app/composables/useAccount.ts\nexport async function useAccount() {\n  const profile = await $fetch('/api/profile')\n  const config = useRuntimeConfig()\n  return { profile, apiBase: config.public.apiBase }\n}",
        valid:
          "// app/composables/useAccount.ts\nexport async function useAccount() {\n  const config = useRuntimeConfig()\n  const profile = await $fetch('/api/profile')\n  return { profile, apiBase: config.public.apiBase }\n}",
      },
    ],
  },
  "nuxt/context/no-legacy-process-client-server": {
    description: "Flags process.client and process.server under Nuxt compatibility 5.",
    why: "Nuxt compatibility 5 removes the Nuxt type augmentation for process flags, while import.meta.client and import.meta.server remain typed runtime constants.",
    recommendedReplacement: "Use import.meta.client or import.meta.server.",
    examples: [
      {
        title: "Use import.meta client flags",
        language: "ts",
        invalid: "if (process.client) {\n  hydrateChart()\n}",
        valid: "if (import.meta.client) {\n  hydrateChart()\n}",
      },
    ],
  },
  "nuxt/config/no-ignored-compatibility-config": {
    examples: [
      {
        title: "Remove ignored compatibility settings",
        language: "ts",
        invalid:
          "export default defineNuxtConfig({\n  unhead: { legacy: true },\n  experimental: { parseErrorData: false },\n})",
        valid: "export default defineNuxtConfig({})",
      },
    ],
  },
  "nuxt/config/no-runtime-env-in-build-options": {
    description:
      "Finds deployment build options in nuxt.config whose value comes from a NUXT_ or NITRO_ environment variable that also overrides a declared runtimeConfig key.",
    why: "Nuxt evaluates deployment build options when the app is built. Development server options are evaluated at dev startup. Wrangler vars, including those in named environments, supply the deployed Worker's runtime bindings: Doctor ignores reads into a binding of the same name but still checks copies into a different binding. Nuxt applies NUXT_ variables to runtimeConfig again when the server starts, which is why they are the usual way to configure one build per environment or tenant. An option that reads the same variable gets the build-time value instead, often empty in a Docker build that sets the variable only on the running container. Doctor only reports values whose environment reads are all NUXT_ or NITRO_ variables and at least one of them matches a key declared in runtimeConfig. A fallback to a variable without a NUXT_ or NITRO_ prefix, or passing process.env as a whole, is treated as an intentional build-time source.",
    recommendedReplacement:
      "Read the value from useRuntimeConfig() where it is used, or set the variable in the build environment when the option has to be fixed at build time.",
    examples: [
      {
        title: "Read tenant config at runtime",
        language: "ts",
        invalid:
          "const organization = process.env.NUXT_PUBLIC_ORGANIZATION_CODE\n\nexport default defineNuxtConfig({\n  runtimeConfig: { public: { organizationCode: organization } },\n  piniaPluginPersistedstate: { key: `${organization}:%id` },\n})",
        valid:
          "export default defineNuxtConfig({\n  runtimeConfig: { public: { organizationCode: '' } },\n})\n\n// app/plugins/persisted-state.ts\nexport default defineNuxtPlugin(({ $pinia }) => {\n  const { organizationCode } = useRuntimeConfig().public\n  $pinia.use(createPersistedState({ key: id => `${organizationCode}:${id}` }))\n})",
      },
    ],
  },
  "nuxt/config/no-per-build-value-in-cache-key": {
    description:
      "Finds nuxt.config values that change on every build, such as new Date().toISOString(), Date.now(), Math.random() or crypto.randomUUID(), when experimental.buildCache is enabled.",
    why: "experimental.buildCache restores the client and server bundles when nothing that feeds the build changed. Its key hashes each local layer's raw nuxt.config, so appConfig, app.head, vite.define, routeRules and module options are all part of it. A value computed when the config loads gives every build a new key, and the cache never hits. Nuxt removes only buildId, serverDir, nitro, devServer, runtimeConfig, logLevel, devServerHandlers and devtools from the hashed config, and only at the top level: $production.runtimeConfig is still hashed. Functions are hashed by their source text, so a value computed inside a hook or plugin body does not change the key. Doctor reports only when the resolved config (or a literal experimental.buildCache: true) shows the cache is on.",
    recommendedReplacement:
      "Move the value to the top-level runtimeConfig, runtimeConfig.public for client code, and read it with useRuntimeConfig(). Nitro is always rebuilt, so the value stays current on every build.",
    examples: [
      {
        title: "Keep the build time in runtime config",
        language: "ts",
        invalid:
          "export default defineNuxtConfig({\n  experimental: { buildCache: true },\n  appConfig: { buildTime: new Date().toISOString() },\n})",
        valid:
          "export default defineNuxtConfig({\n  experimental: { buildCache: true },\n  runtimeConfig: { public: { buildTime: new Date().toISOString() } },\n})\n\n// app/pages/index.vue\nconst { buildTime } = useRuntimeConfig().public",
      },
    ],
  },
  "nuxt/fetch/cached-data-respects-refresh": {
    description:
      "Finds a getCachedData option on useFetch, useAsyncData, their lazy variants, or a createUseFetch/createUseAsyncData factory that returns nuxtApp.payload.data[key] or nuxtApp.static.data[key] without checking ctx.cause or nuxtApp.isHydrating, on data that is refreshed.",
    why: "experimental.granularCachedData is on by default in Nuxt 4, and in Nuxt 3.17+ with compatibilityVersion 4. With it, Nuxt calls getCachedData(key, nuxtApp, ctx) for refresh(), execute(), refreshNuxtData() and watch triggers as well as the first load, and any value it returns replaces the handler call. The common Nuxt 3 snippet `(key, nuxtApp) => nuxtApp.payload.data[key] ?? nuxtApp.static.data[key]` always finds the data the last fetch stored, so every refresh resolves with that value and never refetches while the key stays the same. Doctor reports only when the same call is refreshed: it destructures or reads refresh or execute, passes watch with a key that cannot change, or its key is refreshed by refreshNuxtData() in the same file. Calls whose refresh happens in another file, factory composables refreshed outside the factory's file, and getCachedData functions that read their third argument or isHydrating anywhere are not reported. Doctor reads the flag from the Nuxt manifest, or from a literal experimental.granularCachedData in the root nuxt.config with the installed Nuxt version's default; without the manifest it does not see layers or modules that change the flag, and it stays silent when the config sets the flag in a way it cannot read.",
    recommendedReplacement:
      "Take the third argument and return cached data only for the first load or hydration: `if (ctx.cause !== 'initial' && !nuxtApp.isHydrating) return undefined`. Or remove getCachedData to use Nuxt's default, which already skips the cache on refresh.",
    examples: [
      {
        title: "Skip the cache when the data refreshes",
        language: "ts",
        invalid:
          "const { data, refresh } = await useFetch('/api/orders', {\n  getCachedData: (key, nuxtApp) => nuxtApp.payload.data[key] ?? nuxtApp.static.data[key],\n})",
        valid:
          "const { data, refresh } = await useFetch('/api/orders', {\n  getCachedData(key, nuxtApp, ctx) {\n    if (ctx.cause !== 'initial' && !nuxtApp.isHydrating) return undefined\n    return nuxtApp.payload.data[key] ?? nuxtApp.static.data[key]\n  },\n})",
      },
    ],
  },
  "nuxt/config/no-unhashed-build-cache-input": {
    description:
      "Finds local files outside every hashed srcDir that the Vue build still consumes, such as a root lib/ imported from app/, when experimental.buildCache is enabled.",
    why: "experimental.buildCache restores the cached Vue client and SSR bundles when its key matches, and Nitro rebuilds the server either way. The key hashes each local layer's srcDir (minus server/, public/ and node_modules), a few root files (package.json, lockfiles, tsconfig.json, .npmrc, .nuxtrc) and the raw nuxt.config. With the Nuxt 4 app/ layout, srcDir is app/, so files the app imports from ~~/lib, a root utils/ or a local module's runtime plugin are not part of the key. A commit that only changes them restores stale client and SSR bundles next to a fresh server. Nuxt 4.6.2 and older also leave shared/ out of the key; nuxt/nuxt#36704 adds it on main, so Doctor reports shared/ only for those versions. Doctor reports one diagnostic per unhashed directory and skips type-only imports, server/, public/, node_modules and paths another local layer's srcDir covers.",
    recommendedReplacement:
      "Move code only the app uses under app/. Otherwise add the directory to the CI cache key you use for node_modules/.cache/nuxt/builds, or turn off experimental.buildCache. For shared/, upgrading to a Nuxt release with nuxt/nuxt#36704 also fixes it.",
    examples: [
      {
        title: "Keep app-only helpers inside app/",
        language: "ts",
        invalid:
          "// nuxt.config.ts\nexport default defineNuxtConfig({ experimental: { buildCache: true } })\n\n// app/utils/alerts.ts\nexport { formatAlert } from '~~/lib/format-alert'",
        valid:
          "// moved lib/format-alert.ts to app/lib/format-alert.ts\n// nuxt.config.ts\nexport default defineNuxtConfig({ experimental: { buildCache: true } })\n\n// app/utils/alerts.ts\nexport { formatAlert } from '~/lib/format-alert'",
      },
    ],
  },
  "nuxt/fetch/create-usefetch-must-be-exported-in-scanned-dir": {
    description:
      "Reports a Nuxt data factory in app code when its composable is not exported and registered for key injection.",
    why: "Nuxt's compiler scans the composables tree of each layer with compiler scanning enabled. An export outside that tree needs explicit registration.",
    recommendedReplacement:
      "Export the factory from a scanned composables file or register the export in optimization.keyedComposables.",
    examples: [
      {
        title: "Export an app composable factory",
        language: "ts",
        invalid: "// app/composables/useAPI.ts\nconst useAPI = createUseFetch({ baseURL: '/api' })",
        valid:
          "// app/composables/useAPI.ts\nexport const useAPI = createUseFetch({ baseURL: '/api' })",
      },
    ],
  },
  "nuxt/fetch/forward-auth-headers-ssr": {
    description:
      "Finds $fetch() calls to auth-sensitive internal routes, such as /api/account or /api/me, that run during server rendering without cookie or authorization headers.",
    why: "During SSR, $fetch('/api/...') calls the Nitro handler directly and does not copy the visitor's cookies to it. The handler sees an anonymous request, so the page renders as signed out or the call returns 401, and the client then renders the signed-in state.",
    recommendedReplacement:
      "Call useRequestFetch() and use the function it returns, or use useFetch(), which forwards the request headers for relative URLs.",
    examples: [
      {
        title: "Forward selected auth headers",
        language: "ts",
        invalid: "const account = await $fetch('/api/account')",
        valid: "const account = await useRequestFetch()('/api/account')",
      },
    ],
  },
  "nuxt/fetch/handler-must-return": {
    description: "Finds a useAsyncData or useLazyAsyncData handler that never returns a value.",
    why: "A handler that resolves to undefined leaves no data in the payload. During hydration, Nuxt skips the fetch if the payload contains data or an error; otherwise the handler can run again and Nuxt warns in development (NUXT_E3006). Arrow functions with an expression body count as returning, and handlers that always throw are not reported. Doctor skips client-only calls, apps with ssr: false, calls with server: false, immediate: false, enabled: false, a transform, pick, default, or getCachedData option, and options it cannot read. Side effects inside the handler are reported separately by nuxt/async-data-handler-pure (NUXT0017).",
    recommendedReplacement:
      "Return the data the page renders. If the handler only runs side effects, return null, or move the side effects out of useAsyncData.",
    examples: [
      {
        title: "Return the fetched data",
        language: "ts",
        invalid:
          "const store = useCartStore()\nawait useAsyncData('cart', async () => {\n  store.items = await $fetch('/api/cart')\n})",
        valid: "const { data: items } = await useAsyncData('cart', () => $fetch('/api/cart'))",
      },
    ],
  },
  "nuxt/fetch/keyed-composable-registration-required": {
    description: "Reports data factories that lack Nuxt compiler registration for automatic keys.",
    why: "Nuxt normally registers exported factories in its composables scan. A source-only Doctor Run can infer that registration for built-in factories on supported Nuxt versions.",
    recommendedReplacement:
      "Export the factory result from a scanned composables file, or add a keyedComposables entry under optimization in nuxt.config with its name, source, and argumentLength (3 for createUseFetch and createUseAsyncData). Nuxt injects a key when the call has fewer than argumentLength arguments.",
    examples: [
      {
        title: "Place an exported factory in the composables scan",
        language: "ts",
        invalid:
          "// app/utils/useAPI.ts\nexport const useAPI = createUseFetch({ baseURL: '/api' })",
        valid:
          "// app/composables/useAPI.ts\nexport const useAPI = createUseFetch({ baseURL: '/api' })",
      },
    ],
  },
  "nuxt/fetch/no-await-inside-custom-wrapper": {
    description: "Finds await useFetch() or await useAsyncData() inside a custom use* composable.",
    why: "An async composable returns a Promise, not the { data, status, refresh } object, so every caller has to await it and cannot destructure it directly. Awaiting inside a plain async function also drops the Nuxt context for any composable called after it. Returned without await, the result is still awaitable by the caller in <script setup>.",
    recommendedReplacement:
      "Return the useFetch() or useAsyncData() call without await; callers can await it in setup.",
    examples: [
      {
        title: "Return custom async data wrappers directly",
        language: "ts",
        invalid: "export async function useUser() {\n  return await useFetch('/api/user')\n}",
        valid: "export function useUser() {\n  return useFetch('/api/user')\n}",
      },
    ],
  },
  "nuxt/fetch/no-raw-fetch-in-setup": {
    description:
      "Finds await $fetch(), await fetch(), and await axios.get() at the top level of setup in pages, components, and layouts.",
    why: "The result of a bare $fetch() in setup is not written to the Nuxt payload. The server makes the request to render the HTML, then the browser makes it again while hydrating, and if the two responses differ the page hydrates with a mismatch.",
    recommendedReplacement:
      "Use useFetch() or useAsyncData(), which send the server's result to the browser in the payload.",
    examples: [
      {
        title: "Use Nuxt data fetching in setup",
        language: "vue",
        invalid: "<script setup lang=\"ts\">\nconst data = await $fetch('/api/user')\n</script>",
        valid:
          "<script setup lang=\"ts\">\nconst { data } = await useFetch('/api/user')\n</script>",
      },
    ],
  },
  "nuxt/fetch/no-ssr-refetch-of-shared-key": {
    description:
      "Finds a useFetch, useAsyncData, or createUseFetch/createUseAsyncData call with a key that never changes when two or more of its callers can run in the same server render, such as global route middleware, app.vue, a layout, a page, and the components it renders.",
    why: "Callers that share a key share one asyncData entry, but during SSR Nuxt does not reuse its data. The default getCachedData returns payload data only while the browser hydrates, so on the server later callers with the same key can fetch again. The default dedupe: 'cancel' also aborts and restarts a request that is still in flight when another caller starts. A viewer composable called from route middleware, a layout, and every sidebar row made 94 identical requests in one render of vite-hub/drop. Doctor reports only when it can show that two callers can run in the same render: one runs on every request (app.vue, global middleware, a universal plugin), both are in one file (such as a page's inline middleware and its setup), a page declares the other's layout or middleware, or a page or layout renders the other's component. Doctor excludes client-only callers and calls whose effective server or immediate option disables SSR fetching. The enabled option belongs to the shared entry; Doctor skips pairs when it cannot identify that gate reliably. Options Doctor cannot read, such as unresolved spreads, also prevent a finding. If a pair depends on a runtime option such as immediate: onWordMap.value, Doctor names the condition and reports at medium confidence unless another pair can refetch without it.",
    recommendedReplacement:
      "On the server, pass dedupe: 'defer' and getCachedData: (key, nuxtApp, ctx) => ctx.cause === 'initial' ? nuxtApp.payload.data[key] : undefined. Later callers then reuse the first result and concurrent callers share one request, while refresh() and refreshNuxtData() still fetch. Keep the custom getCachedData off the client: there it would also replace Nuxt's default after hydration and stop unmounted data from being purged. In a createUseFetch((defaults) => ...) factory, write dedupe: defaults.dedupe ?? 'defer' and getCachedData: defaults.getCachedData ?? (...), because options the factory returns override the caller's.",
    examples: [
      {
        title: "Share the viewer request across one render",
        language: "ts",
        invalid:
          "// app/composables/useMe.ts\nexport function useMe() {\n  return useFetch('/api/me', { key: 'me' })\n}\n\n// app/middleware/auth.global.ts, app/layouts/default.vue, app/components/UserMenu.vue\nconst { data: me } = await useMe()",
        valid:
          "// app/composables/useMe.ts\nexport function useMe() {\n  return useFetch('/api/me', {\n    key: 'me',\n    ...(import.meta.server && {\n      dedupe: 'defer',\n      getCachedData: (key, nuxtApp, ctx) =>\n        ctx.cause === 'initial' ? nuxtApp.payload.data[key] : undefined,\n    }),\n  })\n}",
      },
    ],
  },
  "nuxt/fetch/prefer-create-use-fetch": {
    description:
      "Suggests Nuxt data factories for exported data composables in the compiler scan on Nuxt 4.4 and later.",
    why: "The compiler injects per-call keys for exported factories in the composables scan. Wrappers that use a key internally and return derived state already own their fetching contract.",
    recommendedReplacement:
      "Use createUseFetch or createUseAsyncData when the exported composable can expose the factory's result directly.",
    examples: [
      {
        title: "Set reusable fetch defaults",
        language: "ts",
        invalid:
          "export function useAPI(path: string) {\n  return useFetch(path, { baseURL: '/api' })\n}",
        valid: "export const useAPI = createUseFetch({ baseURL: '/api' })",
      },
    ],
  },
  "nuxt/fetch/require-stable-asyncdata-key": {
    description:
      "Finds async-data keys built from Date.now(), Math.random(), crypto.randomUUID(), or new Date(), and keyless useAsyncData(), useLazyAsyncData(), or function-URL useFetch() calls inside reusable composables.",
    why: "The server stores the fetched data in the payload under the key. If the key contains a random or time value, the browser computes a different key during hydration, finds nothing in the payload, and fetches again. Inside a shared composable, a generated key is based on the composable's source location, so every caller shares one entry even when they request different data.",
    recommendedReplacement:
      "Build the key from the values that identify the data, such as `order-${id}`.",
    examples: [
      {
        title: "Use stable async data keys",
        language: "ts",
        invalid:
          "const key = Date.now().toString()\nconst { data } = await useAsyncData(key, () => $fetch('/api/user'))",
        valid: "const { data } = await useAsyncData('user', () => $fetch('/api/user'))",
      },
    ],
  },
  "nuxt/hydration/no-browser-global-in-universal-code": {
    description:
      "Finds window, document, navigator, localStorage, and other browser globals read in code that also runs during server rendering.",
    why: "These globals do not exist in the server runtime. Reading one during SSR throws ReferenceError: window is not defined and the request fails with a 500.",
    recommendedReplacement:
      "Read it inside onMounted(), behind if (import.meta.client), or in a .client.vue component or .client.ts plugin.",
    examples: [
      {
        title: "Avoid browser globals in universal render",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst width = window.innerWidth\n</script>\n\n<template>{{ width }}</template>',
        valid:
          '<script setup lang="ts">\nconst width = ref<number>()\nonMounted(() => { width.value = window.innerWidth })\n</script>\n\n<template>{{ width }}</template>',
      },
      {
        title: "Read the URL at call time, not on import",
        language: "ts",
        invalid: "export const isProduction = window.location.hostname === 'example.com'",
        valid: "export const isProduction = () => useRequestURL().hostname === 'example.com'",
      },
    ],
  },
  "nuxt/hydration/no-browser-side-effects-in-setup": {
    description:
      "Finds localStorage.setItem(), sessionStorage.setItem(), document.write(), and document.title assignments at the top level of setup.",
    why: "Setup runs on the server first, where localStorage and document are undefined, so the write throws and the request fails.",
    recommendedReplacement:
      "Move storage writes into onMounted() or an event handler. Set the title with useHead({ title }).",
    examples: [
      {
        title: "Move browser side effects out of setup",
        language: "vue",
        invalid: "<script setup lang=\"ts\">\nlocalStorage.setItem('seen', '1')\n</script>",
        valid:
          "<script setup lang=\"ts\">\nonMounted(() => {\n  localStorage.setItem('seen', '1')\n})\n</script>",
      },
    ],
  },
  "nuxt/hydration/no-time-dependent-render-without-nuxttime-or-clientonly": {
    description:
      "Flags time-dependent values rendered during SSR before they become hydration mismatches in the browser.",
    why: "The server renders the time when the request arrives and the browser renders it again some milliseconds later, in the visitor's timezone and locale. The two strings differ, so Vue reports a hydration text mismatch and the value flickers. <NuxtTime> renders the server's value and then updates it on the client without a mismatch.",
    recommendedReplacement:
      "Use <NuxtTime> for SSR-safe date output. Use <ClientOnly> for browser-only timestamps, or use useState() when the first rendered value must stay stable across SSR and hydration.",
    examples: [
      {
        title: "Use NuxtTime for rendered dates",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst now = new Date()\n</script>\n\n<template>\n  <p>{{ now.toLocaleString() }}</p>\n</template>',
        valid:
          '<script setup lang="ts">\nconst now = new Date()\n</script>\n\n<template>\n  <p><NuxtTime :datetime="now" date-style="medium" time-style="short" /></p>\n</template>',
      },
      {
        title: "Use ClientOnly for browser-only time",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst now = new Date()\n</script>\n\n<template>\n  <p>Rendered at {{ now.toLocaleTimeString() }}</p>\n</template>',
        valid:
          '<script setup lang="ts">\nconst now = new Date()\n</script>\n\n<template>\n  <ClientOnly>\n    <p>Rendered at {{ now.toLocaleTimeString() }}</p>\n  </ClientOnly>\n</template>',
      },
    ],
  },
  "nuxt/hydration/prefer-usecookie-for-initial-client-state": {
    description:
      "Finds state initialized from localStorage or sessionStorage that the first render depends on.",
    why: "The server cannot read the visitor's localStorage, so it renders the default and the browser renders the stored value: the page flickers and Vue reports a hydration mismatch. A cookie is sent with the request, so useCookie() gives the server and the browser the same value.",
    recommendedReplacement: "Store the value with useCookie('name').",
    examples: [
      {
        title: "Use cookies for initial client state",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nconst theme = ref(localStorage.getItem('theme') || 'light')\n</script>",
        valid:
          "<script setup lang=\"ts\">\nconst theme = useCookie('theme', { default: () => 'light' })\n</script>",
      },
    ],
  },
  "nuxt/hydration/require-clientonly-fallback": {
    description:
      "Finds <ClientOnly> components without a server fallback whose content may shift the layout when it mounts.",
    why: "On the server, and until the component mounts, <ClientOnly> renders its fallback. The default fallback is an empty <span>. Content that enters the document flow after hydration may shift the surrounding layout.",
    recommendedReplacement:
      "Add a #fallback slot with a placeholder of the same size, such as a skeleton, or set fallback-tag with classes that reserve the space. Prefer server-rendered markup when the content does not need the browser. Doctor skips wrappers in client-only files, on routes known not to render on the server, or inside a client-only default slot in the same template. Component registration alone does not prove that a wrapper in another file has no server callers. Doctor also skips children it recognizes as overlays, renderless components, or positioned outside the document flow. A utility class alone does not establish positioning or height. Doctor also skips wrappers that can receive an unreadable fallback through v-bind. This Rule is only in the Strict Preset.",
    examples: [
      {
        title: "Reserve the space with a fallback",
        language: "vue",
        invalid:
          '<template>\n  <ClientOnly>\n    <SalesChart :data="data" />\n  </ClientOnly>\n</template>',
        valid:
          '<template>\n  <ClientOnly>\n    <SalesChart :data="data" />\n    <template #fallback>\n      <USkeleton class="h-80 w-full" />\n    </template>\n  </ClientOnly>\n</template>',
      },
    ],
  },
  "nuxt/imports/no-auto-import-collision": {
    description: "Finds an auto-imported name that two sources provide at the same priority.",
    why: "Nuxt keeps one auto-import per name. When two files at the same priority export it, unimport keeps one and prints a 'Duplicated imports' warning at build time; which file a bare call resolves to then depends on scan order.",
    recommendedReplacement:
      "Rename one export, or import the one you mean explicitly in the files that use it.",
    examples: [
      {
        title: "Avoid auto-import name collisions",
        language: "ts",
        invalid:
          "// app/composables/format.ts\nexport const formatDate = (d: Date) => d.toISOString()\n// app/utils/format.ts\nexport const formatDate = (d: Date) => d.toLocaleDateString()",
        valid:
          "// app/composables/format.ts\nexport const formatIsoDate = (d: Date) => d.toISOString()\n// app/utils/format.ts\nexport const formatDate = (d: Date) => d.toLocaleDateString()",
      },
    ],
  },
  "nuxt/imports/no-conflicting-usefetch-import": {
    description:
      "Finds a useFetch import from a package other than Nuxt, which shadows Nuxt's auto-imported useFetch in that file.",
    why: "An explicit import wins over the auto-import. useFetch from @vueuse/core runs only in the browser, returns { data, isFetching, error }, and writes nothing to the Nuxt payload, so the page renders without the data on the server and code that expects Nuxt's status, refresh, or await breaks.",
    recommendedReplacement:
      "If you want Nuxt's useFetch(), delete the import. If you want the other one, import it under another name.",
    examples: [
      {
        title: "Use Nuxt's auto-imported useFetch()",
        language: "ts",
        invalid:
          "import { useFetch } from '@vueuse/core'\n\nconst { data } = useFetch('/api/user')",
        valid: "const { data } = await useFetch('/api/user')",
      },
      {
        title: "Keep VueUse's useFetch under its own name",
        language: "ts",
        invalid:
          "import { useFetch } from '@vueuse/core'\n\nconst { data } = useFetch('/api/user').json()",
        valid:
          "import { useFetch as useVueUseFetch } from '@vueuse/core'\n\nconst { data } = useVueUseFetch('/api/user').json()",
      },
    ],
  },
  "nuxt/imports/prefer-alias-over-relative-parent": {
    examples: [
      {
        title: "Import shared code through #shared",
        language: "ts",
        invalid:
          "// server/api/events/[slug].get.ts\nimport { toVenueTime } from '../../../shared/utils/time'",
        valid: "import { toVenueTime } from '#shared/utils/time'",
      },
    ],
  },
  "nuxt/imports/no-explicit-auto-import": {
    description:
      "Flags value imports that duplicate the auto-imports enabled for the current Nuxt project and file. App files are checked against Nuxt's registry and server files against Nitro's, including the registry Nuxt's Nitro 3 server builder resolves. Server files that tests, app code or config files such as `server/auth.config.ts` also load keep their imports, because those loaders don't apply Nitro's transform.",
    why: "Nuxt's and Nitro's resolved import registries already account for framework APIs, modules, aliases, and scanned directories such as `shared/utils` and `server/utils`. Reusing them keeps imports consistent with the project's active configuration.",
    recommendedReplacement:
      "Remove the redundant value import. Keep explicit imports when Nuxt auto-importing is disabled or the file is excluded from transformation.",
    examples: [
      {
        title: "Use configured app utility auto-imports directly",
        language: "ts",
        invalid: "import { formatPrice } from '~/utils/format'\n\nconst label = formatPrice(total)",
        valid: "const label = formatPrice(total)",
      },
    ],
  },
  "nuxt/layouts/app-renders-nuxtlayout": {
    description:
      "Finds a custom app component that never renders `<NuxtLayout>` while the app has registered layouts. Doctor follows components and pages reachable from the app, not unused components. It uses the prepared layout inventory when available and stays quiet when it cannot establish which layouts Nuxt registers or follow a render target. Nuxt's built-in app already renders the layout.",
    why: "Nuxt renders layouts only through `<NuxtLayout>`. Without it, layouts/default.vue and every layout a page selects with `definePageMeta({ layout })` are ignored, so pages render without their header, navigation, or wrapper. Nuxt reports this in development as NUXT_E4007: its check-if-layout-used plugin warns when layouts exist but no `<NuxtLayout>` was rendered.",
    recommendedReplacement:
      "Wrap `<NuxtPage />` in `<NuxtLayout>` in app.vue, or remove the unused layouts.",
    examples: [
      {
        title: "Render layouts from app.vue",
        language: "vue",
        invalid: "<!-- app/layouts/default.vue exists -->\n<template>\n  <NuxtPage />\n</template>",
        valid: "<template>\n  <NuxtLayout>\n    <NuxtPage />\n  </NuxtLayout>\n</template>",
      },
    ],
  },
  "nuxt/middleware/no-route-middleware-api-security": {
    description:
      "Reports auth-sensitive server handlers, such as server/api/admin/** or server/api/me.get.ts, in projects whose auth route middleware suggests the API is protected, when the handler has no visible server guard.",
    why: 'Nuxt route middleware runs only during app navigation. Requests to server/api go straight to Nitro, so an API handler without its own server guard is public even when every page that calls it is protected. Top-level auth steps under / or /api are public: POST auth/login, auth/register, auth/forgot-password, auth/reset-password, auth/password/forgot, auth/password/reset, auth/logout, auth/token, and their sign-in, sign-up and sign-out spellings, plus GET auth/callback and auth/verify-email. A GET handler under users/ counts as sensitive only when its file reads a session, cookie, token, or the current user, because public profiles and member lists live there too. Comments and standalone strings do not count as caller reads. A handler counts as guarded when its defineEventHandler, eventHandler, defineHandler, defineValidatedHandler (including the handler method of its options object), or cached handler awaits a guard with the event before any control flow, either as a statement or as const user = await guard(event). A route also counts as guarded when the middleware array of its defineHandler, defineValidatedHandler, or h3-route-tools defineEndpoint options holds a guard: a guard function such as requireAdmin, onRequest(guard), an inline function that awaits a guard first, or authMiddleware() from @vite-hub/auth/server. A defineEndpoint with method keys counts when every method has a guard in its middleware or handler. Built-in guard names are requireUserSession, requireAuth, requireMcpAdminToken, authGuard, and protectRoute. Doctor also follows imported and auto-imported app guards into server/utils and accepts a function that throws a 401 or 403 HTTPError or createError on a failing branch, or that first awaits another guard, and never returns nothing, null, or false. A route that exports a call to a project helper counts as guarded when the helper returns a handler that awaits a guard with its event before any control flow and before it touches the callback the route passes in. Name guards Doctor cannot follow in the guards option: "nuxt/middleware/no-route-middleware-api-security": ["warn", { "guards": ["requireAdmin"] }]. An auth catch-all route that only re-exports a default handler from an installed auth package depending on Better Auth counts as the provider mount. A handler that is public on purpose says so with a comment line starting with nuxt-doctor: public-route, followed by -- and the reason.',
    recommendedReplacement:
      "Call a server guard at the top of the handler, or protect the route with server middleware. If the handler already calls an app guard Doctor cannot follow, add its name to the rule's guards option. If the route is public on purpose, add a nuxt-doctor: public-route comment with the reason to the handler file.",
    examples: [
      {
        title: "Keep API authorization on the server",
        language: "ts",
        invalid:
          "// app/middleware/auth.global.ts redirects signed-out visitors to /login\n// server/api/admin/reports.get.ts\nexport default defineHandler(() => listReports())",
        valid:
          "// app/middleware/auth.global.ts redirects signed-out visitors to /login\n// server/api/admin/reports.get.ts\nexport default defineHandler(async (event) => {\n  await requireAdmin(event)\n  return listReports()\n})",
      },
      {
        title: "Mark a route that is public on purpose",
        language: "ts",
        invalid:
          "// app/middleware/auth.global.ts redirects signed-out visitors to /login\n// server/api/users/count.get.ts\nexport default defineHandler(() => countUsers())",
        valid:
          "// app/middleware/auth.global.ts redirects signed-out visitors to /login\n// server/api/users/count.get.ts\n// nuxt-doctor: public-route -- the sign-in page shows the user count\nexport default defineHandler(() => countUsers())",
      },
    ],
  },
  "nuxt/module/explicit-runtime-imports": {
    description:
      "Finds runtime files of a published Nuxt module package that call Nuxt, Vue, Nitro, or h3 auto-imports without importing them.",
    why: "Nuxt and Nitro skip auto-import transforms for files inside node_modules, where a published module's runtime directory lives. The module playground links the source, so auto-imports work during development and the missing import only fails as a ReferenceError in projects that install the module. Doctor checks files under the runtime directory next to the module entry, such as src/runtime/, and skips local modules and packages that are also Nuxt layers because Nuxt still transforms those.",
    recommendedReplacement:
      "Import runtime helpers explicitly from #imports, or from their source package such as vue or h3.",
    examples: [
      {
        title: "Import runtime helpers in a module plugin",
        language: "ts",
        invalid:
          "// src/runtime/plugin.ts\nexport default defineNuxtPlugin(() => {\n  const config = useRuntimeConfig()\n})",
        valid:
          "// src/runtime/plugin.ts\nimport { defineNuxtPlugin, useRuntimeConfig } from '#imports'\n\nexport default defineNuxtPlugin(() => {\n  const config = useRuntimeConfig()\n})",
      },
    ],
  },
  "nuxt/module/require-meta": {
    description:
      "Finds the default-exported defineNuxtModule() of a Nuxt module package that does not declare meta.name, meta.configKey, or meta.compatibility.",
    why: "@nuxt/kit identifies a module by meta.name: it installs the module only once and hasNuxtModule() looks it up by name. meta.configKey is the nuxt.config key that holds the module options and falls back to meta.name, so a scoped package name makes options awkward to set. meta.compatibility lets @nuxt/kit check the installed Nuxt version before setup and disable the module with a clear message. Doctor only asks for configKey when the module accepts options and meta.name is not already a usable key.",
    recommendedReplacement:
      "Declare meta.name with the package name, a camelCase meta.configKey, and meta.compatibility with the supported Nuxt range.",
    examples: [
      {
        title: "Declare module meta",
        language: "ts",
        invalid: "export default defineNuxtModule({\n  setup(options, nuxt) { /* ... */ },\n})",
        valid:
          "export default defineNuxtModule<ModuleOptions>({\n  meta: { name: '@acme/nuxt-analytics', configKey: 'analytics', compatibility: { nuxt: '>=4.0.0' } },\n  defaults: { enabled: true },\n  setup(options, nuxt) { /* ... */ },\n})",
      },
    ],
  },
  "nuxt/module/resolve-runtime-paths": {
    description:
      "Finds relative string paths passed to @nuxt/kit helpers such as addPlugin, addComponent, addComponentsDir, addImportsDir, addServerHandler, addServerPlugin, and addLayout in Nuxt module code.",
    why: "@nuxt/kit does not resolve relative paths against the module file. Nuxt resolves them later against the consuming project's rootDir or the process working directory, so a module that works in its playground breaks once it is installed from node_modules. createResolver(import.meta.url) resolves paths from the module file instead. For local modules in modules/, Doctor only reports paths that exist next to the module and not in the project.",
    recommendedReplacement:
      "Create a resolver with createResolver(import.meta.url) and pass resolver.resolve('./runtime/...') to kit helpers.",
    examples: [
      {
        title: "Resolve runtime paths from the module file",
        language: "ts",
        invalid: "addPlugin('./runtime/plugin')",
        valid:
          "const resolver = createResolver(import.meta.url)\naddPlugin(resolver.resolve('./runtime/plugin'))",
      },
    ],
  },
  "nuxt/no-global-refresh-without-justification": {
    description: "Finds refreshNuxtData() called with no key.",
    why: "Refreshing every async-data key refetches unrelated state and hides which data a mutation actually invalidates. It is an error at the top level of a registered plugin or middleware file, or when the call runs directly in registered plugin setup, route middleware (including middleware registered with addRouteMiddleware), or a router navigation hook. Deferred callbacks such as event handlers normally warn instead.",
    recommendedReplacement:
      "Pass the key or keys that changed, such as refreshNuxtData('orders'). If refreshing everything is intended, add a nuxt-doctor: global-refresh-intentional comment on the call.",
    examples: [
      {
        title: "Refresh specific async data keys",
        language: "ts",
        invalid: "await refreshNuxtData()",
        valid: "await refreshNuxtData('orders')",
      },
    ],
  },
  "nuxt/no-manual-action-usefetch": {
    description:
      "Finds useFetch() used as a manual action: immediate: false with execute called from a handler.",
    why: "immediate: false only skips the first run. The request still fires when a reactive URL, body, or watch source changes, and when anything calls refreshNuxtData(), so a POST meant for one click can be sent again by unrelated code.",
    recommendedReplacement: "Call $fetch() in the event handler and keep useFetch() for reads.",
    examples: [
      {
        title: "Use $fetch for manual mutations",
        language: "ts",
        invalid:
          "const { execute } = await useFetch('/api/orders', {\n  method: 'POST',\n  immediate: false,\n})",
        valid:
          "async function submitOrder() {\n  await $fetch('/api/orders', { method: 'POST' })\n}",
      },
    ],
  },
  "nuxt/no-mutation-toast-in-usefetch-callback": {
    description:
      "Finds toasts, navigation, refreshes, and store writes inside onRequest, onResponse, onRequestError, or onResponseError of useFetch().",
    why: "These interceptors run on every execution of the fetch, including the server render and every refresh. A toast there appears once per refetch, and on the server it has no browser to appear in.",
    recommendedReplacement:
      "Send the write with $fetch() in an event handler and show the toast after it resolves.",
    examples: [
      {
        title: "Move callback effects into actions",
        language: "ts",
        invalid:
          "await useFetch('/api/orders', {\n  method: 'POST',\n  onResponse() {\n    toast.add({ title: 'Saved' })\n  },\n})",
        valid:
          "async function saveOrder() {\n  await $fetch('/api/orders', { method: 'POST' })\n  toast.add({ title: 'Saved' })\n}",
      },
    ],
  },
  "nuxt/pages/single-root-node": {
    description:
      "Finds pages and layouts with multiple roots, or a text or comment root, when a transition applies on a known route. Doctor checks the reachable `<NuxtPage>` outlet, matched route metadata, and app defaults in Nuxt's precedence order. It checks only registered layouts it can associate with a `<NuxtLayout>` outlet and a transition. A `v-if`/`v-else-if`/`v-else` chain counts as one root; runtime-dependent transitions and lone `<slot>` roots are not reported.",
    why: "Nuxt wraps pages in a `<Transition>` when a page transition is on, and layouts when a layout transition is on. A `<Transition>` can only animate a single element, so a page with several root nodes, or a text root, does not animate when you navigate to or from it. Vue keeps template comments in development, so a comment next to the root element also turns the page into a fragment there. Nuxt reports this in development as NUXT_E4004 for pages and NUXT_E4002 for layouts. Both are off by default (`app.pageTransition` and `app.layoutTransition` default to false), so pages without a transition are not reported.",
    recommendedReplacement:
      "Wrap the template in a single root element, such as a `<div>`, and move comments inside it.",
    examples: [
      {
        title: "Give a transitioned page one root element",
        language: "vue",
        invalid:
          "<!-- nuxt.config.ts sets app: { pageTransition: { name: 'page' } } -->\n<template>\n  <h1>Users</h1>\n  <UserList />\n</template>",
        valid: "<template>\n  <div>\n    <h1>Users</h1>\n    <UserList />\n  </div>\n</template>",
      },
    ],
  },
  "nuxt/plugins/no-island-disabled-dependency": {
    description:
      "Finds a plugin whose dependsOn names a plugin that sets env: { islands: false }, in an app that renders server component islands.",
    why: "When Nuxt renders an island it skips plugins with env: { islands: false }, but a plugin that depends on one still waits for it. The dependency never resolves, so the dependent plugin silently never runs in island renders, and whatever it provides is missing there. Doctor reports only object-syntax plugins with unique literal names, and only when experimental.componentIslands is not turned off and the app has an island component or a top-level server page that Nuxt registers as an island. Doctor requires current registrations from nuxt prepare with vite-doctor/nuxt and records an evidence gap when it cannot verify them. Client-only plugins are not reported because islands render on the server.",
    recommendedReplacement:
      "Drop the dependency if the plugin can run without it, or set env: { islands: false } on the dependent plugin too.",
    examples: [
      {
        title: "Opt the dependent plugin out of islands too",
        language: "ts",
        invalid:
          "// app/plugins/auth.ts\nexport default defineNuxtPlugin({\n  name: 'auth',\n  env: { islands: false },\n  setup() {},\n})\n\n// app/plugins/api.ts\nexport default defineNuxtPlugin({\n  name: 'api',\n  dependsOn: ['auth'],\n  setup() {},\n})",
        valid:
          "// app/plugins/api.ts\nexport default defineNuxtPlugin({\n  name: 'api',\n  dependsOn: ['auth'],\n  env: { islands: false },\n  setup() {},\n})",
      },
    ],
  },
  "nuxt/plugins/no-subdir-auto-registration-assumption": {
    description:
      "Finds plugin files nested under app/plugins/ that Nuxt does not register on its own.",
    why: "Nuxt auto-registers top-level plugin files and subdirectory index files. Doctor checks other nested files for a default export that could be a plugin, including re-exports. It skips modules with only named exports, type-only defaults, and defaults that are clearly non-callable data. Helpers can stay nested and be imported normally.",
    recommendedReplacement:
      "Move the plugin to app/plugins/, rename it to an index file, or register it in nuxt.config plugins.",
    examples: [
      {
        title: "Register nested plugins explicitly",
        language: "ts",
        invalid: "// app/plugins/nested/analytics.ts\nexport default defineNuxtPlugin(() => {})",
        valid:
          "// nuxt.config.ts\nexport default defineNuxtConfig({\n  plugins: ['~/plugins/nested/analytics'],\n})",
      },
    ],
  },
  "nuxt/post-fetch-requires-readonly-marker": {
    description: "Finds write-like POST Nuxt async-data requests that can replay.",
    why: "Nuxt async data can be replayed by refreshes, hydration, and watch sources. Write-like POST endpoints should not be registered as replayable data.",
    recommendedReplacement:
      "Move writes to $fetch() event handlers. Read-like POST query endpoints are ignored by default; configure readonlyPaths for read-only endpoints that look write-like.",
    examples: [
      {
        title: "Move write-like POST work out of async data",
        language: "ts",
        invalid:
          "const { data } = await useFetch('/api/jobs/trigger', {\n  method: 'POST',\n  body,\n})",
        valid:
          "async function triggerJob() {\n  await $fetch('/api/jobs/trigger', {\n    method: 'POST',\n    body,\n  })\n}",
      },
    ],
  },
  "nuxt/preview-mode-global-refresh": {
    description:
      "Finds usePreviewMode() calls with an options object that keeps the default onEnable and onDisable while preview mode is enabled broadly. A bare usePreviewMode() without options is not reported.",
    why: "When preview mode turns on or off, the default onEnable and onDisable call refreshNuxtData() with no key, which refetches every useFetch and useAsyncData on the page. If shouldEnable is true for everyone (always, in dev, or on a whole staging host), every visitor pays for that full refetch.",
    recommendedReplacement:
      "Pass onEnable and onDisable that refresh only the keys that have a preview version, or narrow shouldEnable to a signed preview token.",
    examples: [
      {
        title: "Refresh only preview data keys",
        language: "ts",
        invalid: "const { enabled } = usePreviewMode({ shouldEnable: () => true })",
        valid:
          "const { enabled } = usePreviewMode({\n  shouldEnable: () => useRoute().query.preview === previewToken,\n  onEnable: () => refreshNuxtData('post'),\n  onDisable: () => refreshNuxtData('post'),\n})",
      },
    ],
  },
  "nuxt/project/prefer-app-directory-placement": {
    description:
      "Reports root-level app files when Nuxt 4 uses app/ as its source directory. It skips files that prepared Nuxt registered, directories that config, a local layer or a local module registers, files that server or module code imports, and projects where an unreadable config or remote layer could set srcDir. A plain modules list does not silence it.",
    why: "Nuxt looks under its source directory for app files. When the source directory is the project root, moving one file can take it out of registration or make Nuxt switch the whole app to app/.",
    recommendedReplacement: "Move the file under app/ if Nuxt should discover it there.",
    examples: [
      {
        title: "Place app files in app directory",
        language: "text",
        invalid: "app/app.vue\npages/index.vue\ncomponents/AppHeader.vue",
        valid: "app/app.vue\napp/pages/index.vue\napp/components/AppHeader.vue",
      },
    ],
  },
  "nuxt/routing/keepalive-requires-max": {
    description:
      "Finds pages that set definePageMeta({ keepalive }) without max when the route has a dynamic param, such as pages/product/[id].vue, and the page key still includes that param.",
    why: "Nuxt keys each page by its route path with the params filled in, unless definePageMeta sets a key. keepalive: true reaches Vue's <KeepAlive> as {}, and <KeepAlive> evicts cached instances only when max is set. So every distinct id a user visits leaves a mounted page instance behind, with its watchers, effects and fetched data, and the cache grows until the tab closes. Doctor reads params from the resolved Nuxt pages when the manifest is current, otherwise from definePageMeta path or the file path, including parent directories. It skips params named locale, lang or language, which take a few configured values, and it skips a page whose definePageMeta key is a static value, a function that never reads the route, or a function Doctor cannot follow. A current manifest also identifies custom pages outside the pages directory. keepalive options with exclude are skipped as well; options with include are reported only when the resolved Nuxt runtime is 4.5 or later, which adds opted-in pages to the include set.",
    recommendedReplacement:
      "Set keepalive: { max: N } so Vue drops the least recently used instance, or give the page a key that does not read the params so one instance is reused for every value.",
    examples: [
      {
        title: "Bound the cache for a dynamic page",
        language: "vue",
        invalid:
          '<!-- app/pages/product/[id].vue -->\n<script setup lang="ts">\ndefinePageMeta({\n  keepalive: true,\n})\n</script>',
        valid:
          '<!-- app/pages/product/[id].vue -->\n<script setup lang="ts">\ndefinePageMeta({\n  keepalive: { max: 5 },\n})\n</script>',
      },
    ],
  },
  "nuxt/routing/navigate-to-external": {
    description:
      "Finds `navigateTo()` calls whose target is a string literal with a protocol, such as `https://` or `mailto:`, or a protocol-relative `//` URL, and no `{ external: true }`. Template literals and `+` concatenations count when their leading literal text already makes the URL external. Calls with `open`, spread options, or a computed `external` value are not reported, nor are `navigateTo` bindings that do not come from Nuxt.",
    why: '`navigateTo` treats a target as external when ufo\'s `hasProtocol(toPath, { acceptRelative: true })` matches it, and throws instead of navigating unless the options set `external: true`. The call fails at runtime with NUXT_E2001, "Navigating to external URL is not allowed by default", on the server and in the browser.',
    recommendedReplacement:
      "Pass `{ external: true }` as the second argument. To open the URL in a new tab, pass `{ open: { target: '_blank' } }` instead.",
    examples: [
      {
        title: "Allow the external navigation",
        language: "ts",
        invalid: "await navigateTo('https://example.com/login')",
        valid: "await navigateTo('https://example.com/login', { external: true })",
      },
    ],
  },
  "nuxt/routing/no-global-middleware-redirect-loop": {
    description:
      "Flags a global route middleware that redirects to a fixed route without checking where navigation is going.",
    why: "Nuxt runs global middleware on the route it redirects to. Doctor reports a fixed redirect that the middleware reaches again on that route, and skips conditions and arguments that depend on mutable state or other values it cannot establish.",
    recommendedReplacement:
      "Return early when `to.path` (or `to.meta`) already matches the target, or move the redirect into named middleware.",
    examples: [
      {
        title: "Skip the redirect on its target",
        language: "ts",
        invalid:
          "// app/middleware/auth.global.ts\nexport default defineNuxtRouteMiddleware(() => {\n  return navigateTo('/login')\n})",
        valid:
          "// app/middleware/auth.global.ts\nexport default defineNuxtRouteMiddleware((to) => {\n  if (to.path !== '/login') return navigateTo('/login')\n})",
      },
    ],
  },
  "nuxt/routing/no-hash-sensitive-route-fullpath-in-ssr-markup": {
    description:
      "Finds rendered Nuxt template expressions and page keys that read route.fullPath directly or through a computed value.",
    why: "The browser can include a URL fragment in route.fullPath. The server never receives that fragment, so markup or page keys derived from it can differ during hydration. Event handlers can read it after hydration.",
    recommendedReplacement:
      "Build the rendered value from route.path, route.params, or route.query.",
    examples: [
      {
        title: "Avoid fullPath in SSR markup",
        language: "vue",
        invalid: "<template>\n  <p>{{ useRoute().fullPath }}</p>\n</template>",
        valid:
          '<script setup lang="ts">\nconst route = useRoute()\n</script>\n\n<template>\n  <p>{{ route.path }}</p>\n</template>',
      },
    ],
  },
  "nuxt/routing/no-route-object-page-key": {
    description:
      "Finds <NuxtPage :page-key> expressions that read $route or a useRoute() object from the parent template, or that return the whole route object.",
    why: "The parent template still holds the previous route while <NuxtPage> is resolving the next one inside <Suspense>, so a key built from $route there can change at the wrong moment and remount the page twice or keep the old page. Nuxt passes the route being rendered to a function key. A key must be a string: a route object as key is compared by identity and remounts the page on every navigation.",
    recommendedReplacement:
      'Pass a function returning a string key, such as :page-key="route => route.path".',
    examples: [
      {
        title: "Pass a function key to NuxtPage",
        language: "vue",
        invalid:
          '<!-- app/app.vue -->\n<template>\n  <NuxtPage :page-key="$route.fullPath" />\n</template>',
        valid:
          '<!-- app/app.vue -->\n<template>\n  <NuxtPage :page-key="route => route.path" />\n</template>',
      },
    ],
  },
  "nuxt/routing/no-router-navigation-in-setup": {
    description: "Finds router.push() and router.replace() calls that run during component setup.",
    why: "Setup also runs on the server, where router.push() does not send a redirect the way navigateTo() does. Doctor skips calls inside recognized client lifecycle hooks and event handlers, hook callbacks on a verified Nuxt app, and verified VueUse callbacks that cannot run immediately. If a VueUse-named callback looks deferred but Doctor cannot resolve the function to VueUse, it reports with low confidence. A custom on*() name alone does not establish when its callback runs.",
    recommendedReplacement:
      "Navigate from a client event or lifecycle hook, from route middleware, or with navigateTo() in universal code.",
    examples: [
      {
        title: "Redirect with navigateTo() in universal setup",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nconst router = useRouter()\nrouter.push('/login')\n</script>",
        valid: "<script setup lang=\"ts\">\nawait navigateTo('/login')\n</script>",
      },
    ],
  },
  "nuxt/routing/no-useroute-in-middleware": {
    description: "Finds useRoute() inside route middleware.",
    why: "Middleware runs before the navigation finishes, so useRoute() can still return the route being left. The to and from arguments are the routes of this navigation.",
    recommendedReplacement: "Read to and from from the middleware arguments.",
    examples: [
      {
        title: "Use middleware arguments",
        language: "ts",
        invalid:
          "export default defineNuxtRouteMiddleware(() => {\n  const route = useRoute()\n  if (!route.meta.auth) return\n})",
        valid:
          "export default defineNuxtRouteMiddleware((to) => {\n  if (!to.meta.auth) return\n})",
      },
    ],
  },
  "nuxt/routing/parent-page-requires-nuxtpage": {
    description:
      "Finds a parent route component that never renders `<NuxtPage>` or `<RouterView>` directly or through another component. Doctor uses Nuxt's prepared parent-child relationships when available, including across layers. Without those relationships, it uses standard directory conventions only when configuration and layer evidence allow it. Unresolved render targets are treated as possibly rendering the outlet.",
    why: 'Nuxt turns pages/users.vue next to pages/users/[id].vue into a parent route with a child route. The child renders inside the parent\'s `<NuxtPage>`, so without one, navigating to /users/1 shows only the parent page. Nuxt reports this in development as NUXT_E4016, "the parent page does not render `<NuxtPage />`, so the nested page cannot be displayed", or as NUXT_E4011 when no page renders `<NuxtPage>` at all.',
    recommendedReplacement:
      "Render `<NuxtPage />` in the parent page where the child should appear. If the pages are not meant to nest, move pages/users.vue to pages/users/index.vue.",
    examples: [
      {
        title: "Render the child route in the parent page",
        language: "vue",
        invalid:
          "<!-- app/pages/users.vue, next to app/pages/users/[id].vue -->\n<template>\n  <h1>Users</h1>\n</template>",
        valid:
          "<!-- app/pages/users.vue -->\n<template>\n  <div>\n    <h1>Users</h1>\n    <NuxtPage />\n  </div>\n</template>",
      },
    ],
  },
  "nuxt/routing/prefer-nuxt-useroute": {
    description: "Finds useRoute imported from vue-router in Nuxt app code.",
    why: "Nuxt's useRoute() wrapper synchronizes route updates with page rendering; the vue-router version can expose route state at a different time.",
    recommendedReplacement: "Delete the import and use Nuxt's auto-imported useRoute().",
    examples: [
      {
        title: "Use Nuxt useRoute",
        language: "ts",
        invalid: "import { useRoute } from 'vue-router'\n\nconst route = useRoute()",
        valid: "const route = useRoute()",
      },
    ],
  },
  "nuxt/routing/prefer-nuxtlink": {
    description: "Finds <a href> to an internal path in Nuxt templates.",
    why: "A plain <a> to an internal path reloads the whole page and throws away app state. <NuxtLink> navigates on the client and prefetches the target page's code when the link becomes visible.",
    recommendedReplacement: "Use <NuxtLink> for internal navigation.",
    examples: [
      {
        title: "Use NuxtLink",
        language: "vue",
        invalid: '<template>\n  <a href="/dashboard">Dashboard</a>\n</template>',
        valid: '<template>\n  <NuxtLink to="/dashboard">Dashboard</NuxtLink>\n</template>',
      },
    ],
  },
  "nuxt/routing/prefer-nuxtpage-over-routerview": {
    description: "Finds <RouterView> in Nuxt templates.",
    why: "<NuxtPage> wraps <RouterView> with the page transition, keep-alive, <Suspense> for async setup, and the page key. With a bare <RouterView> those are skipped and definePageMeta({ pageTransition, keepalive, key }) has no effect.",
    recommendedReplacement: "Render routed pages with <NuxtPage>.",
    examples: [
      {
        title: "Use NuxtPage over RouterView",
        language: "vue",
        invalid: "<template>\n  <RouterView />\n</template>",
        valid: "<template>\n  <NuxtPage />\n</template>",
      },
    ],
  },
  "nuxt/routing/return-navigateto-in-middleware": {
    description:
      "Finds navigateTo() and abortNavigation() calls in route middleware whose result is not returned.",
    why: "Nuxt acts on the value the middleware returns. A navigateTo() that is called but not returned does not stop the current navigation, so the protected page still renders. The safe fix inserts return only when the call sits directly in the middleware function. Inside a watcher or other nested function, a return would leave that function instead, so Doctor offers no edit there.",
    recommendedReplacement:
      "Return navigateTo() from route middleware so Nuxt can apply the redirect.",
    examples: [
      {
        title: "Return navigateTo",
        language: "ts",
        invalid: "export default defineNuxtRouteMiddleware(() => {\n  navigateTo('/login')\n})",
        valid:
          "export default defineNuxtRouteMiddleware(() => {\n  return navigateTo('/login')\n})",
      },
    ],
  },
  "nuxt/runtime/no-plain-env-in-app-code": {
    description: "Finds process.env reads in Nuxt app code.",
    why: "Nuxt does not expose process.env to the browser bundle, so the value is undefined on the client while it works during SSR. runtimeConfig is the supported channel: NUXT_* variables override it at server start and runtimeConfig.public reaches the browser.",
    recommendedReplacement:
      "Declare the value in runtimeConfig (under public if the browser needs it) and read it with useRuntimeConfig().",
    examples: [
      {
        title: "Use runtime config in app code",
        language: "ts",
        invalid: "const apiBase = process.env.NUXT_PUBLIC_API_BASE",
        valid: "const apiBase = useRuntimeConfig().public.apiBase",
      },
    ],
  },
  "nuxt/runtime/no-private-runtime-config-in-client": {
    description:
      "Finds client code that reads a private runtimeConfig key from useRuntimeConfig().",
    why: 'Nuxt sends only runtimeConfig.public and runtimeConfig.app to the browser, so any other top-level key is undefined there even though its type says string. In development Nuxt warns "Could not access `key`" (NUXT_E1003). Doctor checks components, pages, layouts, client plugins, and route middleware, using the private keys in the Doctor manifest. It skips server-only branches and plugins. It also skips server-registered components and conventional islands unless the import graph shows a raw file import that can bypass the registration. Component reports use heuristic-medium confidence because Doctor does not prove which parents render them. Without runtimeConfig evidence Doctor records an evidence gap instead.',
    recommendedReplacement:
      "Move the key under runtimeConfig.public if it is safe to expose. Otherwise read it in a server route and fetch the result, or guard the read with import.meta.server.",
    examples: [
      {
        title: "Keep private config on the server",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nconst config = useRuntimeConfig()\nconst { data } = await useFetch('https://api.example.com/items', {\n  headers: { Authorization: config.apiSecret },\n})\n</script>",
        valid:
          "<script setup lang=\"ts\">\nconst { data } = await useFetch('/api/items')\n</script>",
      },
    ],
  },
  "nuxt/runtime/no-secret-in-public-config": {
    description:
      "Finds secret-looking keys, such as apiSecret, privateKey, or accessToken, under runtimeConfig.public.",
    why: "Nuxt serializes runtimeConfig.public into the HTML of every page, so secrets placed there are visible to every visitor and crawler. Keys that are public by design, such as publishable, site, widget, project, or bare `key` values, are not reported; generic `apiKey` names are reported as a low-confidence warning because some API keys are meant for browsers. The Firebase web config's `apiKey` is exempt when its object also defines `authDomain` and `projectId`. A browser-facing qualifier immediately before `Token` (as in `cloudflareAnalyticsToken`) exempts the token only if the name has no server credential qualifier such as `api` or `access`.",
    recommendedReplacement:
      "Move secrets to private runtimeConfig and read them only on the server.",
    examples: [
      {
        title: "Avoid secret in public config",
        language: "ts",
        invalid:
          "export default defineNuxtConfig({\n  runtimeConfig: {\n    public: { apiSecret: process.env.API_SECRET },\n  },\n})",
        valid:
          "export default defineNuxtConfig({\n  runtimeConfig: {\n    apiSecret: process.env.API_SECRET,\n    public: { apiBase: '/api' },\n  },\n})",
      },
    ],
  },
  "nuxt/security/no-unsafe-usehead-script": {
    description:
      "Reports executable scripts in useHead() when their inline code or URL is dynamic.",
    why: "Runtime values can change which code the browser executes. Use fixed code for inline scripts and constrain the URLs of external scripts.",
    recommendedReplacement:
      "Use fixed code for inline scripts. For an external script, allowlist the URL or register a trusted URL with Nuxt Scripts.",
    examples: [
      {
        title: "Use fixed inline code",
        language: "ts",
        invalid: "useHead({\n  script: [{ innerHTML: useRoute().query.script }],\n})",
        valid:
          "useHead({\n  script: [{ innerHTML: 'document.documentElement.classList.add(\"ready\")' }],\n})",
      },
    ],
  },
  "nuxt/security/prefer-useheadsafe-for-untrusted-values": {
    description:
      "Reports runtime input that reaches sensitive head fields such as scripts, styles, link URLs, html or body attributes, and http-equiv meta directives. Display-only titles and ordinary descriptive meta entries with static controls are exempt. The rule still checks runtime titles substituted into links or opted-in inline scripts and styles in the same call, and meta entries that explicitly merge or can merge with a visible keyed directive.",
    why: "Unhead escapes title text and quoted meta content, but not inline scripts and styles, event handler attributes, link URLs, or http-equiv directives. Unhead strips links such as canonical, preload, and preconnect from useHeadSafe().",
    recommendedReplacement:
      "Validate values in useHead(), or use useHeadSafe() for fields it supports. Validate canonical URLs against the site's origin.",
    examples: [
      {
        title: "Use useHeadSafe for untrusted values",
        language: "ts",
        invalid: "const route = useRoute()\nuseHead({\n  bodyAttrs: { ...route.query },\n})",
        valid: "const route = useRoute()\nuseHeadSafe({\n  bodyAttrs: { ...route.query },\n})",
      },
    ],
  },
  "nuxt/seo/prefer-seo-composables": {
    description:
      "Reports useHead() calls that set a description, Open Graph, or Twitter meta tag, which useSeoMeta() owns. A useHead() call that only sets a title is not reported, since it renders the same <title>.",
    why: "useSeoMeta() provides typed, flat SEO fields and prevents malformed name, property, and content combinations in manual head arrays. Links, html attributes, a title template, and meta such as viewport or charset still belong in useHead().",
    recommendedReplacement:
      "Move the title, description, og:* and twitter:* tags to useSeoMeta() and keep the rest in useHead().",
    examples: [
      {
        title: "Use SEO composables",
        language: "ts",
        invalid:
          "useHead({\n  title: 'Home',\n  meta: [{ name: 'description', content: 'Welcome' }],\n})",
        valid: "useSeoMeta({\n  title: 'Home',\n  description: 'Welcome',\n})",
      },
    ],
  },
  "nuxt/shared/no-nested-shared-autoimport-assumption": {
    description:
      "Reports a nested shared utility or type when a script references its name without an import and the name is unavailable in that consumer's app or Nitro auto-import registry. Without a resolved registry, the rule only checks source configurations it can interpret.",
    why: "Nuxt scans the top level of shared/utils and shared/types. A nested export outside that scan needs an explicit import.",
    recommendedReplacement:
      "Import the export explicitly or re-export it from a top-level shared/utils or shared/types file.",
    examples: [
      {
        title: "Import a nested shared utility",
        language: "ts",
        invalid:
          "// shared/utils/nested/math.ts\nexport const add = (a: number, b: number) => a + b\n// app/composables/useTotal.ts\nexport const useTotal = () => add(1, 2)",
        valid:
          "// app/composables/useTotal.ts\nimport { add } from '#shared/utils/nested/math'\nexport const useTotal = () => add(1, 2)",
      },
    ],
  },
  "nuxt/shared/no-vue-or-nitro-context-in-shared": {
    description:
      "Finds shared/ code that depends on Vue or Nitro context, uses Node APIs, or reads process.env. Doctor follows app imports to check for framework dependencies and allows type-only imports.",
    why: "Nuxt makes shared/ code available to the app and the server. Node APIs and runtime process.env reads report as errors when Doctor finds an import path from a browser-capable Nuxt app entry. When no such path appears in the Doctor Run, the rule warns once about the server dependency. Calls to useRuntimeConfig() warn unless Doctor finds an unconditional module-scope call to the Nuxt auto-import on a static runtime path from app.vue. A TypeScript import without a runtime reference does not establish that path because the compiler can remove it.",
    recommendedReplacement:
      "Keep shared/ code pure: pass context and configuration in as parameters. Move Vue composables to app/composables/, Nitro and Node code to server/utils/, and read configuration with useRuntimeConfig() on the side that needs it.",
    examples: [
      {
        title: "Keep shared utilities runtime-neutral",
        language: "ts",
        invalid:
          "// shared/utils/slug.ts\nexport { ref } from 'vue'\nconst prefix = process.env.SLUG_PREFIX\n\nexport function currentPath() {\n  return useRoute().path\n}",
        valid:
          "// shared/utils/slug.ts\nexport function slugify(text: string, prefix = '') {\n  return prefix + text.toLowerCase().replace(/\\W+/g, '-')\n}",
      },
    ],
  },
  "nuxt/structure/no-composable-in-utils": {
    description: "Finds functions in Nuxt utils/ that call APIs requiring a Vue or Nuxt context.",
    why: "Nuxt auto-imports both composables/ and utils/. The composables/ directory signals that callers may need to supply a context. Vue lifecycle hooks need a component instance. Depending on the API, Nuxt composables can run in component setup, a Nuxt plugin, or route middleware.",
    recommendedReplacement:
      "Move the function to composables/ and name it with the use prefix. Functions that only read Nuxt app context, such as useNuxtApp(), useRuntimeConfig(), useRouter(), or useState(), can stay in utils/, like Nuxt's own navigateTo(). For auto-imported calls, the rule checks known APIs and inspects resolved local exports when their source is available. The use prefix alone does not establish a context requirement.",
    examples: [
      {
        title: "Move setup-bound tracking into a composable",
        language: "ts",
        invalid:
          "// app/utils/track.ts\nexport function trackPageView() {\n  const route = useRoute()\n  onMounted(() => analytics.page(route.fullPath))\n}",
        valid:
          "// app/composables/usePageTracking.ts\nexport function usePageTracking() {\n  const route = useRoute()\n  onMounted(() => analytics.page(route.fullPath))\n}",
      },
    ],
  },
  "nuxt/structure/no-stateless-composable": {
    description:
      "Finds use-prefixed functions in Nuxt composables/ that use no Vue or Nuxt API and are plain helpers.",
    why: "The use prefix and the composables/ directory tell readers a function must be called from setup. A use* function that never touches Vue reactivity, lifecycle, injection, Nuxt APIs, or other composables can run anywhere, so presenting it as a composable hides that it is safe in event handlers and plain modules.",
    recommendedReplacement:
      "Move the function to utils/ and drop the use prefix. The rule only reports functions it can prove are plain. Doctor follows calls into the project helpers a function imports. Reading Nuxt's global $fetch, calling unknown auto-imports or project helpers Doctor cannot read, and reading project module state keep a function out of scope.",
    examples: [
      {
        title: "Move a plain helper to utils",
        language: "ts",
        invalid:
          "// app/composables/useSlugify.ts\nexport function useSlugify(input: string) {\n  return input.toLowerCase().replace(/\\s+/g, '-')\n}",
        valid:
          "// app/utils/slugify.ts\nexport function slugify(input: string) {\n  return input.toLowerCase().replace(/\\s+/g, '-')\n}",
      },
    ],
  },
  "nuxt/ssr/no-module-scope-request-state": {
    description:
      "Report module-scope variables, Maps, and Sets that request-time app code fills with request data.",
    why: "On the server, Nuxt imports each app module once and reuses it for every SSR request. A module-scope let, Map, or Set that a store action, composable, plugin, or component setup writes during a request is shared by all concurrent requests: one user's fetched data, store instance, or in-flight promise becomes visible to the next request. An in-flight promise that closes over `this` in a Pinia action fills the first request's store, while later requests await it and keep their own store empty.",
    recommendedReplacement:
      "Keep private data in request-local variables or server-only request context. Use useState() or Pinia only for serializable values safe to send to the browser in the hydration payload. For non-sensitive, non-serializable values such as in-flight promises, key them by the Nuxt app with a WeakMap so each SSR request gets its own entry. Constant lookup tables and caches of pure values, such as Intl formatters, can stay at module scope.",
    examples: [
      {
        title: "Key in-flight requests by the Nuxt app",
        language: "ts",
        invalid:
          "let currencyPromise: Promise<void> | null = null\n\nexport const useSettings = defineStore('settings', {\n  state: () => ({ currencies: [] as string[] }),\n  actions: {\n    async loadCurrencies() {\n      currencyPromise ??= (async () => {\n        this.currencies = await $fetch('/api/currencies')\n      })()\n      await currencyPromise\n    },\n  },\n})",
        valid:
          "const currencyPromises = new WeakMap<NuxtApp, Promise<void>>()\n\nexport const useSettings = defineStore('settings', {\n  state: () => ({ currencies: [] as string[] }),\n  actions: {\n    async loadCurrencies() {\n      const nuxtApp = useNuxtApp()\n      let promise = currencyPromises.get(nuxtApp)\n      if (!promise) {\n        promise = (async () => {\n          this.currencies = await $fetch('/api/currencies')\n        })()\n        currencyPromises.set(nuxtApp, promise)\n      }\n      await promise\n    },\n  },\n})",
      },
    ],
  },
  "nuxt/ssr/no-request-data-in-module-state": {
    description:
      "Report module-scope ref(), reactive(), and plain objects or arrays that server-rendered app code writes request data into.",
    why: "On the server, Nuxt imports the app bundle once and creates a new Vue app and Nuxt app for every request, but module-scope values are not recreated. A ref, reactive object, or plain object declared at module scope, or in the plain <script> block of a component, is shared by every request. When setup, a composable, a plugin, or route middleware writes the route, request headers, cookies, or the request event into it during server rendering, concurrent requests overwrite each other and one user's data can render for another. Doctor skips state created inside setup or the composable, useState, writes in onMounted, behind import.meta.client, or in event handlers, client-only files, apps that turn SSR off, and helpers it cannot trace to Vue or Nuxt. Map, Set, and reassigned module variables are reported by nuxt/ssr/no-module-scope-request-state.",
    recommendedReplacement:
      "Create state per request in local variables or with setup-local ref() or reactive(). Keep credentials and request objects in server-only request context. Nuxt writes useState() to nuxtApp.payload.state, so use it only for serializable values intended for the browser and safe to send in the hydration payload.",
    examples: [
      {
        title: "Create request state with useState",
        language: "ts",
        invalid:
          "const activeFilter = ref<string>()\n\nexport function useFilters() {\n  activeFilter.value = useRoute().query.filter as string\n  return activeFilter\n}",
        valid:
          "export function useFilters() {\n  const activeFilter = useState<string | undefined>('active-filter')\n  activeFilter.value = useRoute().query.filter as string\n  return activeFilter\n}",
      },
    ],
  },
  "nuxt/ssr/no-request-state-in-cached-page": {
    description:
      "Report a page that reads request headers, cookies, or the request event while it renders on the server, when Nitro's route rules serve that page from a shared cache (cache, swr, isr, or prerender).",
    why: "Nitro merges matching route rules most specific first. A cached handler receives only the request headers listed in cache.varies but retains the original event.context. Doctor checks the resolved rules in a current Nuxt manifest, including inline defineRouteRules and nitro.routeRules. It skips client-only reads and routes that bypass SSR through a redirect, proxy, or ssr: false. For cache and swr, a read is covered only when all its known headers are listed in cache.varies; varying on headers does not prove coverage for event.context. URL queries are part of Nitro's runtime cache key, but static prerendered files do not vary by query. Doctor reports ISR only for verified production preset and route combinations, and records evidence gaps for unproven cache coverage, such as dynamic page routes or stale page inputs.",
    recommendedReplacement:
      "Move the per-visitor part to the client (onMounted(), import.meta.client, or <ClientOnly>) or to an uncached API call, or exclude the route from the cache with cache: false, isr: false, or prerender: false. For a cache keyed on a header, list it in cache.varies.",
    examples: [
      {
        title: "Read the session on the client of a cached page",
        language: "vue",
        invalid:
          "<!-- routeRules: { '/pricing': { swr: 3600 } } -->\n<script setup lang=\"ts\">\nconst headers = useRequestHeaders(['cookie'])\nconst { data: plan } = await useFetch('/api/me/plan', { headers })\n</script>",
        valid:
          "<!-- routeRules: { '/pricing': { swr: 3600 } } -->\n<script setup lang=\"ts\">\nconst { data: plan } = useFetch('/api/me/plan', { server: false })\n</script>",
      },
    ],
  },
  "nuxt/state/no-diverging-usestate-init": {
    description:
      "Finds a useState() key that two or more call sites initialize with different functions.",
    why: "useState(key, init) runs init only while the key has no value. Once one initializer sets the value, the others are ignored, so route and render order can change the starting value. Doctor compares initializers for string-literal keys within each Nuxt app and its layers, ignoring formatting that does not change the parsed syntax. Read-only calls and dynamic keys are not reported.",
    recommendedReplacement:
      "Put the state in one composable, such as export const useCount = () => useState('count', () => 0), and call it everywhere instead of repeating useState(key, init). If the call sites mean different state, give each its own key rather than aligning the initializers.",
    examples: [
      {
        title: "Initialize the state in one composable",
        language: "ts",
        invalid:
          "// app/pages/index.vue\nconst count = useState('count', () => 0)\n\n// app/components/Counter.vue\nconst count = useState('count', () => 10)",
        valid:
          "// app/composables/useCount.ts\nexport const useCount = () => useState('count', () => 0)\n\n// app/pages/index.vue, app/components/Counter.vue\nconst count = useCount()",
      },
    ],
  },
  "nuxt/state/no-nonserializable-usestate": {
    description: "Report unsupported live values stored in Nuxt payload state.",
    why: "Nuxt serializes payload state with devalue, which supports Map, Set, Date, and RegExp values. Functions and live sockets cannot be transferred to the client as payload state.",
    recommendedReplacement:
      "Use values supported by Nuxt's payload serializer, or keep live resources outside payload state.",
    examples: [
      {
        title: "Keep useState serializable",
        language: "ts",
        invalid: "const socket = useState('socket', () => new WebSocket('wss://example.com'))",
        valid: "const socketUrl = useState('socket-url', () => 'wss://example.com')",
      },
    ],
  },
  "nuxt/state/prefer-explicit-usestate-key-in-exported-composables": {
    description: "Finds useState() without a key inside an exported composable.",
    why: "Without a key, Nuxt generates one from the file and position of the call. The state then cannot be read elsewhere with useState('counter') or cleared with clearNuxtState('counter'), and moving the composable changes the key.",
    recommendedReplacement: "Pass a key as the first argument: useState('counter', () => 0).",
    examples: [
      {
        title: "Use explicit useState keys",
        language: "ts",
        invalid: "export function useCounter() {\n  return useState(() => 0)\n}",
        valid: "export function useCounter() {\n  return useState('counter', () => 0)\n}",
      },
    ],
  },
  "nuxt/structure/no-server-utils-in-app": {
    description: "Report runtime imports from the Nuxt server directory in app or shared code.",
    why: "Nuxt's import protection doesn't block server/utils, and it checks paths after aliases resolve, so #server/utils/ gets through too. Before Nuxt 4.4 its check for server/api, routes, middleware and plugins never matched an app/ srcDir either. Importing from these in app code ships server code (database clients, private config reads, Node APIs) into the client bundle. Code used by both sides belongs in shared/utils/, which Nuxt auto-imports in both the app and the server.",
    recommendedReplacement:
      "Move code used by both the app and the server to shared/utils/. Keep server-only logic in server/ and call it through an API route.",
    examples: [
      {
        title: "Share utilities through shared/utils",
        language: "ts",
        invalid:
          "// app/components/PriceTag.vue <script setup>\nimport { formatPrice } from '~~/server/utils/pricing'",
        valid:
          "// shared/utils/format-price.ts\nexport function formatPrice(cents: number, currency: string) {\n  return new Intl.NumberFormat('en', { style: 'currency', currency }).format(cents / 100)\n}\n\n// app/components/PriceTag.vue: auto-imported\nconst label = computed(() => formatPrice(props.cents, props.currency))",
      },
    ],
  },
  "nuxt/structure/no-server-types-in-app": {
    description:
      "Report type-only imports from the Nuxt server directory in app or shared code. Types computed from a server value, such as `typeof router` or a type built on one, are skipped because moving them still needs the server import.",
    why: "Type-only imports are erased from the client bundle, but they couple app code to server internals. A refactor that adds a runtime import next to the type pulls server code into the client. Types used by both sides belong in shared/types/, which Nuxt auto-imports in both the app and the server.",
    recommendedReplacement:
      "Move types used by both the app and the server to shared/types/ and import them from there on both sides.",
    examples: [
      {
        title: "Share types through shared/types",
        language: "ts",
        invalid:
          "// app/pages/orders.vue <script setup>\nimport type { Order } from '~~/server/utils/orders'",
        valid:
          "// shared/types/order.ts\nexport interface Order {\n  id: string\n  totalCents: number\n}\n\n// app/pages/orders.vue: auto-imported\nconst { data } = await useFetch<Order[]>('/api/orders')",
      },
    ],
  },
  "nuxt/layers/no-upward-import": {
    description:
      "Report a file in a base layer that imports a file from the app or from a layer that overrides it.",
    why: "A Nuxt layer is meant to work on its own and let the projects that extend it override its files. A base layer that imports from the app, or from a layer with higher priority, depends on whoever extends it: the layer breaks when another project extends it, and its own typecheck fails. Doctor reads layer priority from the Nuxt manifest, resolves static imports, re-exports and literal dynamic imports through the import graph, and reports the specifier. Doctor resolves `~`, `@`, `~~` and `@@` from the importing layer the way Nuxt does, so `~/x` in a layer is an app import only when the manifest turns `experimental.localLayerAliases` off. Auto-import overrides, imports inside one layer, imports from the app down into a layer, packages and unresolved specifiers are not reported. With a current manifest, both layers must be listed in it. Without one, Doctor treats only the app as outranking the `layers/` folders, reports relative imports, and lowers the confidence.",
    recommendedReplacement:
      "Move the shared code into the base layer and let the app import it from there. When the app should change behavior, expose a prop, a config option or a slot, or override the base file by path.",
    examples: [
      {
        title: "Keep a base layer self-contained",
        language: "ts",
        invalid:
          "// layers/base/app/components/Banner.vue\nimport { brandName } from '~/utils/brand'",
        valid:
          "// layers/base/app/components/Banner.vue\nconst props = defineProps<{ brandName: string }>()",
      },
    ],
  },
  "nuxt/structure/no-app-code-in-server": {
    description:
      "Report runtime imports in Nuxt server code that resolve to app code: ~/, @/, ~~/app/, @@/app/, relative paths, and layer or manifest aliases.",
    why: "Nuxt's import protection only rejects #app in server code. Importing an app module from server/ builds without a warning and Nitro bundles it into the server output. App code can rely on Nuxt's app auto-imports, plugins and browser APIs, which the server does not have, and it couples server code to the app's internals. Code used by both sides belongs in shared/utils/, which Nuxt auto-imports in both the app and the server.",
    recommendedReplacement:
      "Move code used by both the server and the app to shared/utils/. Keep code that needs the Vue app in app/.",
    examples: [
      {
        title: "Share utilities through shared/utils",
        language: "ts",
        invalid: "// server/api/cart.get.ts\nimport { formatPrice } from '~/utils/format'",
        valid:
          "// shared/utils/format.ts\nexport const formatPrice = (cents: number) => (cents / 100).toFixed(2)\n\n// server/api/cart.get.ts: auto-imported\nexport default defineEventHandler(() => formatPrice(1999))",
      },
    ],
  },
  "nuxt/structure/no-app-types-in-server": {
    description:
      "Report type imports of app code in Nuxt server code, including inline `type` specifiers next to values that need no app API.",
    why: "Type-only imports are erased from the server bundle, but they couple server code to app internals. A refactor that adds a runtime import next to the type pulls app code into the server. Types used by both sides belong in shared/types/, which Nuxt auto-imports in both the app and the server.",
    recommendedReplacement:
      "Move types used by both the server and the app to shared/types/ and import them from there on both sides.",
    examples: [
      {
        title: "Share types through shared/types",
        language: "ts",
        invalid: "// server/api/cart.get.ts\nimport type { Cart } from '~/types/cart'",
        valid:
          "// shared/types/cart.ts\nexport interface Cart {\n  items: string[]\n}\n\n// server/api/cart.get.ts: auto-imported\nexport default defineEventHandler((): Cart => ({ items: [] }))",
      },
    ],
  },
  "nuxthub/no-personalized-cached-handler": {
    description:
      "Report a server handler that reads the visitor's cookies, headers, session, or event.context when Nitro caches it, through cachedEventHandler() or through a cache or swr route rule.",
    why: "Nitro keeps only the request headers listed in varies while retaining the original event.context. Doctor reports reads it can trace to the handler's event: h3 cookie, header, and session readers, nuxt-auth-utils' getUserSession(), event headers, and event.context other than params. For a plain defineEventHandler(), Doctor matches Nitro's resolved handler routes against the rules from a current Nuxt manifest, and records an evidence gap when that evidence is unavailable. A route rule that varies on unrelated headers does not cover a request read.",
    recommendedReplacement:
      "Do not cache the personalized response: drop cachedEventHandler() or set cache: false for the route. When the response depends only on known request headers, list each in varies. A custom getKey alone does not forward headers to the handler.",
    examples: [
      {
        title: "Avoid personalized cached handlers",
        language: "ts",
        invalid:
          "export default cachedEventHandler(async (event) => {\n  const session = await getUserSession(event)\n  return session.user\n})",
        valid:
          "export default defineEventHandler(async (event) => {\n  const session = await getUserSession(event)\n  return session.user\n})",
      },
    ],
  },
  "nuxthub/prefer-cached-event-handler": {
    description:
      "Suggests response caching for NuxtHub routes that fetch upstream data or query content, database, or KV storage.",
    why: "Caching can avoid repeating upstream or storage queries for responses that do not vary per visitor. Doctor looks for $fetch, queryCollection, hubDatabase, and hubKV calls in the exported event handler and local functions it calls. It skips handlers that read request bodies, cookies, headers, or session data, or set a Cache-Control header on the response. It also checks for prerendering and route rules that cover the route, including wildcard rules. Without resolved Nitro route rules, Doctor skips this suggestion if it cannot read the configured route-rule map statically.",
    recommendedReplacement:
      "Wrap the handler in cachedEventHandler(handler, { maxAge }) or add a Nitro cache route rule when the response is public.",
    examples: [
      {
        title: "Cache public handlers with an explicit maxAge",
        language: "ts",
        invalid:
          "export default defineEventHandler(async () => {\n  return await queryCollection('docs').all()\n})",
        valid:
          "export default cachedEventHandler(\n  async () => {\n    return await queryCollection('docs').all()\n  },\n  { maxAge: 60 * 10 },\n)",
      },
    ],
  },
  "vite/imports/no-barrel-files": {
    description:
      "Reports imports that load a local barrel file when the imported bindings come from only some of the modules it re-exports.",
    why: "A barrel file only re-exports other modules. When code imports one binding from it, Vite cannot tell which re-exported module provides that binding or whether any of them has initialization side effects, so in dev it fetches and transforms every module the barrel re-exports. The page loads more files than it needs. Doctor reports the import site only when every imported binding traces to a defining module and some re-exported modules beyond the importing file are unused. It excludes dependencies confined to Nuxt modules, server entries, and build configs. It ignores type-only imports, namespace imports, module IDs with query or hash suffixes, modules with side-effect or unre-exported value imports, barrels with fewer than three re-exported modules, package entry points declared by package.json exports (including subpath patterns), main, or module, and files under node_modules or generated directories.",
    recommendedReplacement:
      "Import each binding from the module that defines it. The diagnostic lists the direct imports to use. Keep the barrel if it is a public package entry point or other code still needs it.",
    examples: [
      {
        title: "Import from the defining module",
        language: "ts",
        invalid:
          "// src/utils/index.ts\nexport * from './date'\nexport * from './currency'\nexport * from './charts'\n\n// src/pages/Home.vue\nimport { formatDate } from '@/utils'",
        valid: "// src/pages/Home.vue\nimport { formatDate } from '@/utils/date'",
      },
    ],
  },
  "vite/imports/require-static-glob-pattern": {
    description:
      "Reports import.meta.glob patterns that Vite cannot transform into module imports.",
    why: "Vite expands import.meta.glob during development and production builds. Its first argument must contain string literals, an array of string literals, or template literals without interpolation. Variables, concatenation, interpolated templates, and array spreads are unsupported even when their values are constant. Vite 7 rejects them during the transform; Vite 8 can instead omit their matching modules from the generated map.",
    recommendedReplacement:
      "Write the patterns directly inside import.meta.glob. To choose a module at runtime, use a literal glob to build the module map, then select a key from that map.",
    examples: [
      {
        title: "Inline constant patterns",
        language: "ts",
        invalid: "const pattern = './pages/*.vue'\nconst pages = import.meta.glob(pattern)",
        valid: "const pages = import.meta.glob('./pages/*.vue')",
      },
      {
        title: "Select a module after expanding a literal glob",
        language: "ts",
        invalid: "const loadPage = (name: string) => import.meta.glob(`./pages/${name}.vue`)",
        valid:
          "const pages = import.meta.glob('./pages/*.vue')\nconst loadPage = (name: string) => pages[`./pages/${name}.vue`]?.()",
      },
    ],
  },
  "vite/assets/no-dynamic-new-url": {
    description:
      "Reports new URL(path, import.meta.url) where the path is a variable or an expression Vite cannot read at build time.",
    why: "During the build Vite finds new URL('./file.png', import.meta.url) in client code, copies the file to the output with a hashed name, and rewrites the URL. It can do that only when the first argument is a string literal or a template literal that starts with a relative path, such as `./icons/${name}.svg`, which it expands to every matching file. For a variable or any other expression Vite leaves the code as written, the files are not emitted, and the URL returns 404 in production although it works in dev. Doctor reports the call when the result is used as an asset URL: assigned to a name such as icon, image, logo, or src, read through .href or .src, or passed to a function other than fetch or fileURLToPath. Server files and modules that import vite or node: built-ins are skipped.",
    recommendedReplacement:
      "Put the directory and extension in the call: new URL(`./icons/${name}.svg`, import.meta.url). For files spread across directories, build a map with import.meta.glob('./assets/**/*.svg', { eager: true, query: '?url', import: 'default' }) and look the path up in it.",
    examples: [
      {
        title: "Keep the directory and extension in the call",
        language: "ts",
        invalid:
          "function iconUrl(file: string) {\n  return new URL(file, import.meta.url).href\n}\n\niconUrl('./icons/home.svg')",
        valid:
          "function iconUrl(name: string) {\n  return new URL(`./icons/${name}.svg`, import.meta.url).href\n}\n\niconUrl('home')",
      },
    ],
  },
  "vite/assets/no-public-src-import": {
    description:
      "Reports imports of files inside the project's public directory, other than JSON data and ?raw or ?inline imports.",
    why: "Vite copies the public directory to the output root unchanged and serves it from /. Importing one of those files asks Vite to bundle it as a module asset instead of serving it statically, which Vite warns against and handles inconsistently with the static copy. A file is either a source asset that is imported, or a public file that is referenced by URL. Dependency subpaths and source folders named public are not the project public directory. This rule resolves relative paths and standard Nuxt aliases against Project Inventory and uses the resolved publicDir supplied by the Vite Plugin Surface, including disabled directories. Without that inventory it assumes the default root public directory; custom Vite aliases and executable config settings are not inferred. Static JSON data imports are allowed because SSR pages may need build-time data instead of a runtime fetch. Explicit ?raw and ?inline imports are allowed because they ask Vite for content that a public URL does not provide.",
    recommendedReplacement:
      "Reference the file by its public URL, `${import.meta.env.BASE_URL}logo.svg` (or '/logo.svg' when base is '/'). If the file should be hashed and bundled, move it into src/ and keep the import.",
    examples: [
      {
        title: "Reference public assets by URL",
        language: "ts",
        invalid: "import logoUrl from '../public/logo.svg'",
        valid: "const logoUrl = `${import.meta.env.BASE_URL}logo.svg`",
      },
    ],
  },
  "vite/assets/no-src-absolute-public-url": {
    description:
      "Flags /src/ asset URLs in native Vue template attributes that are not transformed by default.",
    why: "Vite's Vue plugin imports static asset URLs on img, video, source, image, and use elements, including absolute /src/ paths. Bound string literals and other native URL attributes remain runtime URLs and can point to source files that are absent from the production output. This rule assumes the default Vue asset transforms; custom component props and custom transformAssetUrls mappings are not inferred.",
    recommendedReplacement:
      "Import source assets and bind the generated URL, or move unchanged assets into public and reference them from /.",
    examples: [
      {
        title: "Import src assets",
        language: "vue",
        invalid: '<template>\n  <img :src="\'/src/assets/logo.svg\'" alt="Logo">\n</template>',
        valid:
          '<script setup lang="ts">\nimport logoUrl from \'./assets/logo.svg\'\n</script>\n\n<template>\n  <img :src="logoUrl" alt="Logo">\n</template>',
      },
    ],
  },
  "vite/build/no-node-builtin-in-client-chunk": {
    description:
      "Reports project modules that import a Node built-in and end up in a chunk of a client environment of vite build, with the import chain from the client entry.",
    why: "Vite can replace Node built-ins in a client environment with a browser stub instead of failing the build. On Rolldown (Vite 8+), Doctor uses Vite's resolution and final source maps to trace surviving static import bindings and split dynamic imports in JavaScript and TypeScript back to the exact Node import. It skips reads it cannot trace, including branches removed by tree shaking, and does not attribute a package's browser: false mapping to an unrelated Node import. The import chain comes from Vite's module graph; when it has no path from an entry, the Diagnostic says the evidence is partial. The CLI Surface has no Build Evidence.",
    recommendedReplacement:
      "Import the module only from server entries or server routes. Move the values the client needs into a module that imports no Node built-in, or load the server code behind an import.meta.env.SSR branch with a dynamic import() so the client build drops it.",
    examples: [
      {
        title: "Keep server-only helpers out of client imports",
        language: "ts",
        invalid:
          "// src/db.ts\nimport { readFileSync } from 'node:fs'\nexport const loadUsers = () => JSON.parse(readFileSync('users.json', 'utf8'))\n\n// src/main.ts (client entry)\nimport { loadUsers } from './db'\nrender(loadUsers())",
        valid:
          "// src/server.ts (server entry)\nimport { loadUsers } from './db'\nexport const users = loadUsers()\n\n// src/main.ts (client entry)\nconst users = await fetch('/api/users').then((response) => response.json())\nrender(users)",
      },
    ],
  },
  "vite/config/no-url-pathname-as-fs-path": {
    description:
      "Reports new URL(..., import.meta.url).pathname used as a file path in Vite and Vitest config files and Node-side plugin code.",
    why: "A URL's pathname is not a file system path. It keeps percent-encoding, so a project under a directory with a space resolves to .../My%20App/..., and on Windows it starts with /C:/ instead of a drive letter path. Alias targets, build inputs, and fs reads built from it then point at files that do not exist. Doctor checks vite.config.* and vitest.config.* files and modules that import from vite, vite-plus, or vitest/config. It reports .pathname on new URL(..., import.meta.url), directly or through a const. URLs built from other bases, such as request URLs used for routing, are not reported.",
    recommendedReplacement:
      "Wrap the URL with fileURLToPath from node:url: fileURLToPath(new URL('./src/file.ts', import.meta.url)).",
    examples: [
      {
        title: "Convert file URLs with fileURLToPath",
        language: "ts",
        invalid:
          "import { defineConfig } from 'vitest/config'\n\nexport default defineConfig({\n  resolve: {\n    alias: {\n      '#registry': new URL('./src/runtime/empty-registry.ts', import.meta.url).pathname,\n    },\n  },\n})",
        valid:
          "import { fileURLToPath } from 'node:url'\nimport { defineConfig } from 'vitest/config'\n\nexport default defineConfig({\n  resolve: {\n    alias: {\n      '#registry': fileURLToPath(new URL('./src/runtime/empty-registry.ts', import.meta.url)),\n    },\n  },\n})",
      },
    ],
  },
  "vite/define/no-loadenv-all-in-define": {
    why: "loadEnv(mode, dir, '') returns variables from the .env files and process.env without prefix filtering. Vite inlines client define values and injects global defines into the browser in dev. Passing the whole environment, spreading it, or serializing it without a filtering replacer can expose secrets. Doctor checks resolvable client defines in the Vite config; it ignores SSR-only entries, entries replaced before reaching the client, and JSON.stringify calls whose replacer may filter the object.",
    recommendedReplacement:
      "Define only the public values the client needs, such as __API_URL__: JSON.stringify(env.API_URL), or keep the default VITE_ prefix and read those variables through import.meta.env.",
    examples: [
      {
        title: "Define one public value",
        language: "ts",
        invalid:
          "import { defineConfig, loadEnv } from 'vite'\n\nexport default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, process.cwd(), '')\n  return {\n    define: { 'process.env': env },\n  }\n})",
        valid:
          "import { defineConfig, loadEnv } from 'vite'\n\nexport default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, process.cwd(), '')\n  return {\n    define: { __API_URL__: JSON.stringify(env.API_URL) },\n  }\n})",
      },
    ],
  },
  "vite/define/no-runtime-object-define": {
    description: "Reports Vite define values that are not a literal or a JSON.stringify(...) call.",
    why: "Vite inserts a string define value into the code as an expression, not as a string. __APP_VERSION__: pkg.version therefore becomes 1.4.2 in the bundle, which is a syntax error, and a word such as production becomes a reference to an undefined variable. Doctor cannot evaluate the config, so it reports every value whose type it cannot read from the source: variables, member reads, calls, and object or array literals. Vite does serialize non-string values with JSON.stringify itself, so an object literal works; wrapping it makes that explicit and silences the Rule.",
    recommendedReplacement:
      "For literal data, use JSON.stringify(...), as in __APP_VERSION__: JSON.stringify(pkg.version). If the string intentionally names a replacement identifier, keep it as an expression rather than stringifying it.",
    examples: [
      {
        title: "Stringify the define value",
        language: "ts",
        invalid:
          "import pkg from './package.json'\n\nexport default defineConfig({\n  define: {\n    __APP_VERSION__: pkg.version,\n  },\n})",
        valid:
          "import pkg from './package.json'\n\nexport default defineConfig({\n  define: {\n    __APP_VERSION__: JSON.stringify(pkg.version),\n  },\n})",
      },
    ],
  },
  "vite/define/no-secret-define": {
    description:
      "Reports Vite define entries whose key or value names a secret, such as __API_SECRET__ or process.env.STRIPE_SECRET_KEY.",
    why: "Vite replaces every occurrence of a define key with its value as text when it builds, in client and SSR code alike. If any module that ends up in a client chunk references the constant, the secret is written into a JavaScript file that every visitor can download. Doctor reads only the config: it reports the entry by its name and by where its value comes from, and does not check which modules reference the constant. A constant read only by server code does not reach the browser, but it is still inlined into the server bundle instead of being read from the environment at runtime.",
    recommendedReplacement:
      "Delete the define entry. Read the secret from process.env in code that runs only on the server (an API route, a server entry, a serverless function) and have the client call that server endpoint. If the secret was already deployed in a client bundle, rotate it. If the value is not a secret, rename the key so it does not contain SECRET, TOKEN, PASSWORD, PRIVATE, ACCESS_KEY, or API_KEY.",
    examples: [
      {
        title: "Read the secret on the server and call it from the client",
        language: "ts",
        invalid:
          "// vite.config.ts\nexport default defineConfig({\n  define: {\n    __API_SECRET__: JSON.stringify(process.env.API_SECRET),\n  },\n})\n\n// src/api.ts (client)\nexport const loadOrders = () =>\n  fetch('https://api.example.com/orders', {\n    headers: { Authorization: `Bearer ${__API_SECRET__}` },\n  })",
        valid:
          "// vite.config.ts\nexport default defineConfig({})\n\n// server/orders.ts (runs on the server only)\nexport async function ordersHandler() {\n  return fetch('https://api.example.com/orders', {\n    headers: { Authorization: `Bearer ${process.env.API_SECRET}` },\n  })\n}\n\n// src/api.ts (client)\nexport const loadOrders = () => fetch('/api/orders')",
      },
    ],
  },
  "vite/define/no-untyped-define": {
    description:
      "Reports Vite define constants that have no declare const in the project's env declaration file.",
    why: "Vite replaces a define key at build time, but TypeScript knows nothing about it: a reference to __FEATURE_FLAG__ fails type checking with Cannot find name until a global declaration exists. Doctor looks for declare const <key> in vite-env.d.ts, env.d.ts, src/vite-env.d.ts, and src/env.d.ts at the project root. Declarations in other files are not read. It checks identifier keys that start with an uppercase letter, _, or $, and skips dotted keys such as import.meta.env.X and the compile-time flags that Vue and Vue I18n read inside their own packages.",
    recommendedReplacement: "Add declare const <key>: <type> to src/vite-env.d.ts (or env.d.ts).",
    examples: [
      {
        title: "Declare the constant in vite-env.d.ts",
        language: "ts",
        invalid:
          "// vite.config.ts\nexport default defineConfig({\n  define: {\n    __FEATURE_FLAG__: JSON.stringify(true),\n  },\n})",
        valid:
          "// vite.config.ts\nexport default defineConfig({\n  define: {\n    __FEATURE_FLAG__: JSON.stringify(true),\n  },\n})\n\n// src/vite-env.d.ts\ndeclare const __FEATURE_FLAG__: boolean",
      },
    ],
  },
  "vite/define/no-unused-define": {
    description: "Reports Vite define constants that no project source file references.",
    why: "A define entry that nothing reads is leftover config: it suggests a feature flag still exists and has to be kept in sync for no effect. Doctor searches the project's .vue, .ts, .tsx, .js, .jsx, .mjs, .cjs, .mts, and .cts files for a runtime reference to the key. It does not search node_modules, build output, or index.html, so a constant that only a dependency reads is reported; Vue's and Vue I18n's compile-time flags are exempt. It checks identifier keys that start with an uppercase letter, _, or $.",
    recommendedReplacement:
      "Delete the entry. If a dependency reads the constant, keep it and suppress this Diagnostic for that key.",
    examples: [
      {
        title: "Delete the unused constant",
        language: "ts",
        invalid:
          "// vite.config.ts\nexport default defineConfig({\n  define: {\n    __APP_VERSION__: JSON.stringify('1.4.2'),\n    __LEGACY_CHECKOUT__: JSON.stringify(false),\n  },\n})\n\n// src/main.ts\nconsole.log(__APP_VERSION__)",
        valid:
          "// vite.config.ts\nexport default defineConfig({\n  define: {\n    __APP_VERSION__: JSON.stringify('1.4.2'),\n  },\n})\n\n// src/main.ts\nconsole.log(__APP_VERSION__)",
      },
    ],
  },
  "vite/env/no-broad-env-prefix": {
    why: "Vite exposes every environment variable whose name starts with an envPrefix to client code through import.meta.env, and inlines the ones the code reads into the bundle. Hosting platforms, CI, and other tools set variables of their own, and a generic prefix such as APP_ matches names like APP_SECRET or APP_KEY that were written for the server. Doctor reports a prefix of one character, APP_, and PUBLIC_; the empty prefix is VITE0010.",
    recommendedReplacement:
      "Use a prefix that states the value is public and belongs to this app, such as VITE_ or APP_PUBLIC_, and rename the variables the client reads.",
    examples: [
      {
        title: "Make the prefix say public",
        language: "ts",
        invalid: "export default defineConfig({\n  envPrefix: ['VITE_', 'APP_'],\n})",
        valid: "export default defineConfig({\n  envPrefix: ['VITE_', 'APP_PUBLIC_'],\n})",
      },
    ],
  },
  "vite/env/no-client-secret-pattern": {
    description:
      "Reports import.meta.env reads of keys whose names look like secrets, such as import.meta.env.VITE_API_SECRET.",
    why: "Vite replaces import.meta.env.KEY with the literal value at build time for every variable that matches envPrefix (VITE_ by default). A secret stored under that prefix is therefore written into the JavaScript bundle the browser downloads. This Strict Preset rule matches the key name (SECRET, TOKEN, PASSWORD, PRIVATE, ACCESS_KEY, API_KEY). Doctor skips keys it can determine are unexposed from resolved Vite evidence or static config.",
    recommendedReplacement:
      "Rename the variable in .env so it no longer starts with an envPrefix (for example VITE_API_SECRET to API_SECRET), read it through process.env in server-only code, and have the client call that server endpoint. Rotate the secret if a build that contained it was deployed. If the value is a public key meant for the browser, give it a name that does not look like a secret.",
    examples: [
      {
        title: "Keep the secret on the server",
        language: "ts",
        invalid:
          "// .env: VITE_API_SECRET=sk_live_...\n// src/api.ts (client)\nconst res = await fetch('https://api.example.com/orders', {\n  headers: { Authorization: `Bearer ${import.meta.env.VITE_API_SECRET}` },\n})",
        valid:
          "// .env: API_SECRET=sk_live_...\n// server/orders.ts (runs on the server only)\nconst res = await fetch('https://api.example.com/orders', {\n  headers: { Authorization: `Bearer ${process.env.API_SECRET}` },\n})\n\n// src/api.ts (client)\nconst res = await fetch('/api/orders')",
      },
    ],
  },
  "vite/env/no-empty-env-prefix": {
    why: "Vite's resolveEnvPrefix throws \"envPrefix option contains value ''\" for an empty string, alone or in an array, so vite dev and vite build fail while resolving the config and never load or expose any env variable. The empty prefix would match every variable, which is why Vite refuses it.",
    recommendedReplacement:
      'Remove "" from envPrefix and keep the default VITE_ prefix or a narrow public prefix.',
    examples: [
      {
        title: "Keep a non-empty env prefix",
        language: "ts",
        invalid: "export default defineConfig({\n  envPrefix: '',\n})",
        valid: "export default defineConfig({\n  envPrefix: 'VITE_',\n})",
      },
    ],
  },
  "vite/env/no-unprefixed-client-env": {
    why: "Vite exposes env variables matching envPrefix (VITE_ by default), built-in keys, and import.meta.env.* client defines. Doctor uses resolved Vite evidence when available. Otherwise it reads the owning project's default vite.config file in Vite's lookup order. In Nuxt app code, Doctor skips server-only branches and does not use a serial SSR build as evidence of client exposure. Without client build evidence, Doctor reads unambiguous vite options from nuxt.config and defers when layers, modules, or overrides can change those options. Doctor skips configurations it cannot resolve, including composed configs, plugins that may change the env config, and frameworks that manage env. Test, config, server and SSR entry files are skipped. Doctor also skips TEST, VITEST and the VITEST_* keys set for test-only branches when the owning package declares Vitest, has its own vitest.config file, configures tests through Vite+, or is selected by a static test.projects entry in the workspace root config. Unexposed keys with secret-looking names are reported with server-only remediation.",
    recommendedReplacement:
      "If the value is public and a prefix is configured, rename it with that prefix in both the .env file and the code. Keep secret values in server-only code.",
    examples: [
      {
        title: "Use the env prefix Vite exposes",
        language: "ts",
        invalid: "// .env: API_URL=https://api.example.com\nconst apiUrl = import.meta.env.API_URL",
        valid:
          "// .env: VITE_API_URL=https://api.example.com\nconst apiUrl = import.meta.env.VITE_API_URL",
      },
    ],
  },
  "vite/env/no-untyped-env": {
    description:
      "Reports import.meta.env keys missing from the project's global ImportMetaEnv interface.",
    why: "Vite types import.meta.env as ImportMetaEnv, whose index signature gives every unknown key the type any. A misspelled key or a missing variable then type-checks and is undefined at runtime. Declaring the key on the global ImportMetaEnv interface gives it a type and lets TypeScript catch typos. When Doctor can identify the TypeScript project for an env read, it only counts declarations loaded by that project. Keys that Vite would not expose to the file are skipped.",
    recommendedReplacement:
      "Add the key to the global ImportMetaEnv interface in a .d.ts file included in your TypeScript project.",
    examples: [
      {
        title: "Declare the key in vite-env.d.ts",
        language: "ts",
        invalid: "// src/api.ts\nconst apiBase = import.meta.env.VITE_API_BASE",
        valid:
          '// src/vite-env.d.ts\n/// <reference types="vite/client" />\n\ninterface ImportMetaEnv {\n  readonly VITE_API_BASE: string\n}\n\n// src/api.ts\nconst apiBase = import.meta.env.VITE_API_BASE',
      },
    ],
  },
  "vite/env/prefer-direct-import-meta-env-access": {
    description:
      "Reports destructuring of import.meta.env, such as const { VITE_API_BASE } = import.meta.env.",
    why: "At build time Vite replaces each import.meta.env.KEY expression with its value, which lets the bundler remove branches such as if (import.meta.env.DEV). A bare import.meta.env is replaced with an object literal that holds every exposed variable, so destructuring it copies all of them into the chunk and the values are read at runtime instead of being inlined. Doctor reports object destructuring only; const env = import.meta.env has the same cost and is not reported.",
    recommendedReplacement: "Read each key as import.meta.env.KEY.",
    examples: [
      {
        title: "Read each key directly",
        language: "ts",
        invalid: "const { VITE_API_BASE, DEV } = import.meta.env",
        valid: "const apiBase = import.meta.env.VITE_API_BASE\nconst isDev = import.meta.env.DEV",
      },
    ],
  },
  "vite/hmr/no-circular-import-at-hmr-boundary": {
    description:
      "Reports import cycles in Vite's HMR importer graph that pass through an HMR boundary: a Vue SFC or a module that calls import.meta.hot.accept() for its own updates.",
    why: "When an edit reaches an HMR boundary, the Vite dev server checks whether the boundary's importers lead back into the chain the update came through. If they do, it sends the update with isWithinCircularImport, and the browser re-imports the boundary. That re-import can re-evaluate modules of the cycle, and if it throws, for example because a module reads a binding of the cycle before it is initialized, the Vite client logs that the module failed to apply HMR as it's within a circular import and reloads the whole page. So the cycle can turn an edit into a full reload; when the re-import succeeds, HMR still applies. Vite records every resolvable import as an importer, including import() calls with a literal path, so Doctor builds the same graph: static imports, re-exports, and dynamic imports, without type-only imports, which TypeScript erases. A lazy route component therefore still closes the loop when the component imports the router. Doctor treats every .vue file as a boundary because @vitejs/plugin-vue makes SFCs accept their own updates in dev, unless resolved Vite dev evidence for the Doctor Run root or a parent root sets server.hmr to false. Vite plugin config hooks can override even a literal setting in the config file. Doctor does not execute host config on the CLI and, without applicable resolved dev evidence, assumes the plugin's default and says so in the evidence. It treats modules that call import.meta.hot.accept() or import.meta.hot.accept(callback) as boundaries, read from the AST, so comments and strings do not count. accept('./dep', callback) accepts updates of the dependency rather than the module itself, and acceptExports accepts only the listed exports, so Doctor leaves both out rather than guess whether they stop an update inside the cycle. It reports one Diagnostic per group of files, at the import that enters the boundary, with every edge of the loop as related locations. DOC0001, under --analyses graph, reports static evaluation cycles as an architecture problem; this Strict-only Rule reports the HMR cycles that reach a boundary, with the Vite dev consequence, and the two can name the same group.",
    recommendedReplacement:
      "For recursive components, preserve both render branches. If HMR reloads the page, register one component globally from an app entry and render it by name to remove one import. In Nuxt, register it in an app plugin under a name Nuxt does not auto-import, so it does not recreate the import edge. When Doctor cannot establish the render path, check how the imported component is used before changing the cycle. For cycles through shared logic, move the constants or helpers the component needs from the router or store into a module that imports neither side, or read them at runtime instead of importing the module, such as useRouter() in a component instead of the router instance. Lazy-loading the component with import() does not break the HMR cycle, because Vite records dynamic imports as importers. Do not add import.meta.hot.decline() or suppress the Diagnostic; that keeps the cycle.",
    examples: [
      {
        title: "Get the router at runtime instead of importing it",
        language: "ts",
        invalid:
          "// src/router.ts\nexport const router = createRouter({ history: createWebHistory(), routes: [{ path: '/', component: () => import('./Page.vue') }] })\n\n// src/Page.vue <script setup>\nimport { router } from './router'\nconst go = () => router.push('/')",
        valid:
          "// src/router.ts\nexport const router = createRouter({ history: createWebHistory(), routes: [{ path: '/', component: () => import('./Page.vue') }] })\n\n// src/Page.vue <script setup>\nimport { useRouter } from 'vue-router'\nconst router = useRouter()\nconst go = () => router.push('/')",
      },
    ],
  },
  "vite/hmr/require-dispose-for-side-effects": {
    description:
      "Reports modules that call import.meta.hot.accept() and start a timer, listener, socket, or subscription without cleaning it up in import.meta.hot.dispose().",
    why: "A module that accepts its own updates is re-evaluated in the same page on every edit. The previous copy's setInterval, addEventListener, WebSocket, or subscription keeps running, so after a few saves the page has several timers or duplicate listeners, and dev behaviour stops matching a fresh load. Vite calls the callback passed to import.meta.hot.dispose() just before it replaces the module; that is where the old copy must stop them. When the module has no dispose handler, Doctor reports it if the file's text contains one of those calls. When it has one, Doctor traces module-scope resources and reports the first that the handler does not release. The Diagnostic's range is the whole file.",
    recommendedReplacement:
      "Keep import.meta.hot.accept() and add import.meta.hot.dispose(() => { ... }) that clears each timer, removes each listener, and closes each socket or subscription the module created.",
    examples: [
      {
        title: "Clear the timer before the module is replaced",
        language: "ts",
        invalid:
          "const timer = setInterval(sync, 1000)\n\nif (import.meta.hot) {\n  import.meta.hot.accept()\n}",
        valid:
          "const timer = setInterval(sync, 1000)\n\nif (import.meta.hot) {\n  import.meta.hot.accept()\n  import.meta.hot.dispose(() => clearInterval(timer))\n}",
      },
    ],
  },

  "vite/plugin/no-config-hook-array-echo": {
    description:
      "Reports Vite config and configEnvironment hooks that return arrays containing the incoming config's entries.",
    why: "Vite merges each config and configEnvironment hook result into the current config with mergeConfig, which concatenates arrays instead of replacing them. A hook that returns [...config.ssr.noExternal, 'my-package'] therefore adds every existing entry a second time, and each plugin that does this doubles the entries of the plugins before it. Doctor reports a returned array at a config path that spreads or concatenates the incoming value at the same path, directly or through a helper function defined once in the same file that returns its parameter spread or concatenated. It does not follow helpers imported from other files, and it ignores hooks that assign to the incoming config in place. An object counts as a plugin when it has Vite plugin hooks such as configResolved or enforce, or when it has a name and the file imports or requires Vite, Vitest, Rollup, Rolldown, unplugin, or @nuxt/kit, or is a Vite config.",
    recommendedReplacement:
      "Return only the entries the plugin adds, skipping entries that are already present, or assign to the incoming config in place and leave that field out of the returned object.",
    examples: [
      {
        title: "Return only the added entries",
        language: "ts",
        invalid:
          "export function dedupePlugin(): Plugin {\n  return {\n    name: 'dedupe-vue',\n    config(config) {\n      return {\n        resolve: { dedupe: [...(config.resolve?.dedupe ?? []), 'vue'] },\n      }\n    },\n  }\n}",
        valid:
          "export function dedupePlugin(): Plugin {\n  return {\n    name: 'dedupe-vue',\n    config(config) {\n      if (config.resolve?.dedupe?.includes('vue')) return\n      return { resolve: { dedupe: ['vue'] } }\n    },\n  }\n}",
      },
    ],
  },

  "vite/plugin/no-fragment-in-virtual-id": {
    description:
      "Reports when a registered Vite resolveId hook resolves a browser import to a virtual module id containing #.",
    why: "Vite dev serves virtual modules at /@id/ followed by the resolved id, with \\0 written as __x00__. Vite does not encode #, so a browser given /@id/__x00__#app/config requests only /@id/__x00__, and the import fails. Doctor reads supported Vite configs without executing them and checks registered hooks in resolution order under client conditions. It reports the return value or module-level const only when it can determine which resolver handles the import. Dynamic configs, unknown plugin registrations, or unsupported filters and branches can prevent a result. Browser entry evidence includes Vue SFCs, .client modules, modules importing Vue runtime APIs, and HTML module scripts and their local dependencies. For Vite-based Storybook projects, Doctor also follows selected stories and their dependencies and reads plugins added directly in viteFinal. Type-only imports and external URLs do not trigger this rule.",
    recommendedReplacement:
      "Resolve the specifier to an id without #, such as \\0virtual:app/config, and update the load hook and its filter. The import specifier users write can keep its #.",
    examples: [
      {
        title: "Keep # in the specifier, not in the resolved id",
        language: "ts",
        invalid:
          "const PUBLIC_ID = '#app/config'\nconst RESOLVED_PUBLIC_ID = `\\0${PUBLIC_ID}`\n\nexport function config(): Plugin {\n  return {\n    name: 'config',\n    resolveId(id) {\n      if (id === PUBLIC_ID) return RESOLVED_PUBLIC_ID\n    },\n    load(id) {\n      if (id === RESOLVED_PUBLIC_ID) return 'export default {}'\n    },\n  }\n}",
        valid:
          "const PUBLIC_ID = '#app/config'\nconst RESOLVED_PUBLIC_ID = '\\0virtual:app/config'\n\nexport function config(): Plugin {\n  return {\n    name: 'config',\n    resolveId(id) {\n      if (id === PUBLIC_ID) return RESOLVED_PUBLIC_ID\n    },\n    load(id) {\n      if (id === RESOLVED_PUBLIC_ID) return 'export default {}'\n    },\n  }\n}",
      },
    ],
  },

  "vite/plugin/no-lossy-set-cookie-bridge": {
    description:
      "Reports loops that copy Fetch Response headers onto a Node ServerResponse with setHeader, which keeps only the last Set-Cookie.",
    why: "Dev middleware and plugin servers often bridge a Fetch Response to Node's ServerResponse by iterating response.headers. The Headers iterator combines repeated headers into one comma-separated value, except Set-Cookie: each cookie is yielded as its own entry. res.setHeader replaces any value already set for that name, so every Set-Cookie but the last one is dropped and sessions or CSRF cookies silently go missing. Doctor reports a setHeader call that receives the header name from a for...of or forEach loop over a headers property, except the headers of a request binding such as req or request. It treats Set-Cookie as handled, and skips the loop, when the loop body mentions set-cookie, when the loop body checks the header name in a file that mentions set-cookie, or when the same function mentions set-cookie or getSetCookie after the loop.",
    recommendedReplacement:
      'Skip "set-cookie" in the loop and copy the cookies once with res.setHeader("set-cookie", response.headers.getSetCookie()), or append each value with res.appendHeader.',
    examples: [
      {
        title: "Copy Set-Cookie values as a list",
        language: "ts",
        invalid:
          "async function writeResponse(res: ServerResponse, response: Response) {\n  res.statusCode = response.status\n  for (const [name, value] of response.headers) res.setHeader(name, value)\n  res.end(await response.text())\n}",
        valid:
          'async function writeResponse(res: ServerResponse, response: Response) {\n  res.statusCode = response.status\n  for (const [name, value] of response.headers) {\n    if (name !== "set-cookie") res.setHeader(name, value)\n  }\n  const cookies = response.headers.getSetCookie()\n  if (cookies.length > 0) res.setHeader("set-cookie", cookies)\n  res.end(await response.text())\n}',
      },
    ],
  },
  "vite/plugin/no-dead-resolved-config-guard": {
    why: "Vite calls configResolved with the fully resolved config, where fields such as plugins, resolve, build, server, root and mode always have a value. A fallback like config.plugins ?? [] or a chain like config.resolve?.alias never takes its other branch unless code changes the config or passes a partial one. Doctor reports only on a plugin object with a name, when the hook only reads fields rather than mutating or handing off the config, and when the workspace's scripts (including Vue script blocks) do not reference the hook by hand.",
    recommendedReplacement: "Read the field directly and remove the fallback.",
    examples: [
      {
        title: "Read resolved config fields directly",
        language: "ts",
        invalid:
          "export function pluginList() {\n  return {\n    name: 'plugin-list',\n    configResolved(config) {\n      names = (config.plugins ?? []).map((plugin) => plugin.name)\n    },\n  }\n}",
        valid:
          "export function pluginList() {\n  return {\n    name: 'plugin-list',\n    configResolved(config) {\n      names = config.plugins.map((plugin) => plugin.name)\n    },\n  }\n}",
      },
    ],
  },
  "vite/plugin/no-unreachable-hook": {
    why: 'Vite filters plugins by apply before calling these hooks. Dev, preview, and createServer use the serve command, so they exclude plugins whose apply is "build". Doctor checks objects it can trace to Vite config plugins or a factory with a Vite Plugin return type, and skips spreads, unresolved computed keys, and objects with unproven apply values. It does not report build output hooks on apply: "serve" plugins, because those can run in dev.',
    recommendedReplacement:
      'Remove apply: "build" or change it to apply: "serve" if the hook should run, or delete the hook.',
    examples: [
      {
        title: "Keep serve hooks on plugins that run in serve",
        language: "ts",
        invalid:
          "import type { Plugin } from 'vite'\n\nexport function headers(): Plugin {\n  return {\n    name: 'headers',\n    apply: 'build',\n    configureServer(server) {\n      server.middlewares.use(setHeaders)\n    },\n  }\n}",
        valid:
          "import type { Plugin } from 'vite'\n\nexport function headers(): Plugin {\n  return {\n    name: 'headers',\n    apply: 'serve',\n    configureServer(server) {\n      server.middlewares.use(setHeaders)\n    },\n  }\n}",
      },
    ],
  },
  "vite/plugin/prefer-transform-filter": {
    description:
      "Reports Vite plugin transform hooks that take no id parameter and declare no filter, so they run on every module.",
    why: "Vite calls transform for every module in the graph. A hook that never looks at the module id does its work on all of them: every source file, every dependency, every virtual module. Doctor reports a transform that has fewer than two parameters and no filter property. A hook that takes id is assumed to check it and is not reported. On newer Vite releases and Rolldown, a declarative filter goes further: the bundler skips calling the hook for modules that do not match.",
    recommendedReplacement:
      "Add a hook filter: transform: { filter: { id: /\\.md$/ }, handler(code) { ... } }. To support older Vite versions without hook filters, also take id as the second parameter and return early for files the plugin does not handle.",
    examples: [
      {
        title: "Limit the transform to the files it handles",
        language: "ts",
        invalid:
          "import type { Plugin } from 'vite'\n\nexport default function banner(): Plugin {\n  return {\n    name: 'banner',\n    transform(code) {\n      return `/* built with banner */\\n${code}`\n    },\n  }\n}",
        valid:
          "import type { Plugin } from 'vite'\n\nexport default function banner(): Plugin {\n  return {\n    name: 'banner',\n    transform: {\n      filter: { id: /\\.[jt]sx?$/ },\n      handler(code) {\n        return `/* built with banner */\\n${code}`\n      },\n    },\n  }\n}",
      },
    ],
  },
  "vite/plugin-package/naming-conventions": {
    description:
      "Checks that a published Vite plugin package uses the package name prefix and package.json keywords from Vite's plugin conventions.",
    why: "Vite's plugin conventions ask Vite-only plugins to use the vite-plugin- prefix and the vite-plugin keyword. Plugins that only work with Vue, React, or Svelte should put the framework in the prefix, as in vite-plugin-vue-. Plugins that also work with Rolldown should use the rolldown-plugin- prefix and the rolldown-plugin and vite-plugin keywords; Vite 7 and earlier gave the same guidance for rollup-plugin- packages. These names and keywords are how users find plugins on npm and recognize what a package works with. The Rule runs only on a public package (not private and without bin) that declares vite as a required peer dependency and whose main entry exports a function returning a Vite plugin. Scoped packages are exempt from the prefix checks because Vite's conventions do not define a scoped form; they still need the keywords. The plugin object's name property is not checked: the conventions say nothing about its format, and vite/plugin/require-name already reports a missing name.",
    recommendedReplacement:
      'Add the "vite-plugin" keyword, plus "rolldown-plugin" or "rollup-plugin" for packages with those prefixes. Use the vite-plugin- prefix, or vite-plugin-vue-, vite-plugin-react-, or vite-plugin-svelte- for framework-specific plugins. Renaming an already published package means publishing under the new name and deprecating the old one.',
    examples: [
      {
        title: "Use the Vite plugin prefix and keyword",
        language: "json",
        invalid:
          '{\n  "name": "my-icons",\n  "keywords": ["icons"],\n  "peerDependencies": { "vite": "^7.0.0" }\n}',
        valid:
          '{\n  "name": "vite-plugin-icons",\n  "keywords": ["vite-plugin", "icons"],\n  "peerDependencies": { "vite": "^7.0.0" }\n}',
      },
    ],
  },
  "vite/plugin/require-name": {
    description: "Reports Vite plugin objects that have hooks but no name.",
    why: "Vite and Rollup identify a plugin by its name. They put it in warnings and error messages (\"[plugin my-plugin] ...\"), in vite --debug output, and other plugins look it up in config.plugins to find or order against it. A plugin without a name shows up as undefined in all of those, and name is a required field of Vite's Plugin type. Doctor reports an object with plugin hooks inside vite.config.*, or in a position typed as Vite's Plugin. It skips objects with a computed key and objects that are spread into another plugin.",
    recommendedReplacement:
      "Add a name, prefixed vite-plugin- for a published plugin: name: 'vite-plugin-banner'.",
    examples: [
      {
        title: "Name the plugin",
        language: "ts",
        invalid:
          "import type { Plugin } from 'vite'\n\nexport default function banner(): Plugin {\n  return {\n    transform(code, id) {\n      if (id.endsWith('.js')) return `/* banner */\\n${code}`\n    },\n  }\n}",
        valid:
          "import type { Plugin } from 'vite'\n\nexport default function banner(): Plugin {\n  return {\n    name: 'vite-plugin-banner',\n    transform(code, id) {\n      if (id.endsWith('.js')) return `/* banner */\\n${code}`\n    },\n  }\n}",
      },
    ],
  },
  "vite/server/no-broad-fs-allow": {
    why: "server.fs.allow lists the directories the Vite dev server may serve through /@fs/ URLs. An entry of /, ~, /home/<user>, /Users/<user>, or .. covers far more than the project: other repositories, dotfiles, credentials. Anyone who can reach the dev server can request those files. Doctor reports exactly those values, read statically from the config, including through mergeConfig and spreads.",
    recommendedReplacement:
      "Replace the entry with the specific directories the app imports from. Setting allow drops Vite's default, so add the workspace root back with searchForWorkspaceRoot(process.cwd()).",
    examples: [
      {
        title: "Allow the one sibling directory",
        language: "ts",
        invalid: "export default defineConfig({\n  server: {\n    fs: { allow: ['..'] },\n  },\n})",
        valid:
          "import { defineConfig, searchForWorkspaceRoot } from 'vite'\n\nexport default defineConfig({\n  server: {\n    fs: { allow: [searchForWorkspaceRoot(process.cwd()), '../shared-assets'] },\n  },\n})",
      },
    ],
  },
  "vite/server/no-disabled-fs-strict": {
    why: "With server.fs.strict on (the default), the Vite dev server refuses to serve files outside the workspace root and the server.fs.allow list. Turning it off lets any request to /@fs/<absolute path> read any file the dev server's user can read, such as ~/.ssh/id_rsa or another project's .env. That reaches other machines as soon as the server listens on the network (--host, server.host, a tunnel, a dev container port). server.fs.deny still applies, but it covers only a short list of file names.",
    recommendedReplacement:
      "Delete strict: false. If the dev server must serve files outside the project, list those directories in server.fs.allow, keeping the workspace root with searchForWorkspaceRoot(process.cwd()).",
    examples: [
      {
        title: "Allow the extra directory instead of disabling the check",
        language: "ts",
        invalid: "export default defineConfig({\n  server: {\n    fs: { strict: false },\n  },\n})",
        valid:
          "import { defineConfig, searchForWorkspaceRoot } from 'vite'\n\nexport default defineConfig({\n  server: {\n    fs: { allow: [searchForWorkspaceRoot(process.cwd()), '../shared-assets'] },\n  },\n})",
      },
    ],
  },
  "vite/ssr/no-browser-global-in-ssr-entry": {
    description:
      "Reports reads of window, document, navigator, localStorage, and sessionStorage in a Vite SSR entry file.",
    why: "An SSR runtime might not provide these globals. If a global is absent, a direct read throws, while reading its property on globalThis returns undefined. Where navigator exists, it describes the server runtime, not the visitor's browser. Doctor treats a file named entry-server, server, ssr, or renderer as an SSR entry. It skips typeof window checks themselves and code inside a branch that import.meta.env.SSR excludes. It does not understand other guards: a read inside if (typeof window !== 'undefined') or inside a callback that only runs in the browser is still reported.",
    recommendedReplacement:
      "Pass the value in from the server request, or move the code to the client entry. Where one module must serve both sides, wrap the browser read in if (!import.meta.env.SSR) { ... }; Vite replaces that flag at build time and removes the branch from the server bundle.",
    examples: [
      {
        title: "Take the URL from the request",
        language: "ts",
        invalid:
          "// src/entry-server.ts\nexport function render() {\n  return renderPage({ url: window.location.href })\n}",
        valid:
          "// src/entry-server.ts\nexport function render(url: string) {\n  return renderPage({ url })\n}",
      },
    ],
  },
  "vite/worker/no-dynamic-worker-url": {
    description:
      "Reports new Worker(new URL(path, import.meta.url)) where the path is not a string literal.",
    why: "Vite bundles a worker as its own entry only when it finds new Worker(new URL('./file.ts', import.meta.url)) with a literal path. With a variable or an interpolated template it cannot tell which files are workers, so it emits none: the worker file is not transformed or bundled, TypeScript is not compiled, and the URL returns 404 in the production build.",
    recommendedReplacement:
      "Write one new Worker(new URL('<literal>', import.meta.url)) per worker file and choose between them at runtime.",
    examples: [
      {
        title: "One literal URL per worker",
        language: "ts",
        invalid: "const worker = new Worker(new URL(`./workers/${name}.ts`, import.meta.url))",
        valid:
          "const workers = {\n  sync: () => new Worker(new URL('./workers/sync.ts', import.meta.url), { type: 'module' }),\n  search: () => new Worker(new URL('./workers/search.ts', import.meta.url), { type: 'module' }),\n}\n\nconst worker = workers[name]()",
      },
    ],
  },
  "vite/worker/no-node-api-in-worker": {
    description:
      "Reports imports of Node built-in modules and reads of process in browser worker entry files.",
    why: "A Web Worker runs in the browser, where node:fs, node:path, and process do not exist. Vite replaces a Node built-in import in browser code with an empty module, so the worker loads and then fails when it calls the missing function; a process read throws ReferenceError. Doctor treats a file as a worker entry when its name ends in .worker.<ext>, when it sits under a worker/ or workers/ directory, or when project code loads it with new Worker(new URL('./file', import.meta.url)) or a ?worker / ?sharedworker import. Files under server/ and node/ are skipped. For an import whose specifiers are all inline type, Doctor needs the Vite build's own resolution to know it is a worker.",
    recommendedReplacement:
      "Do the Node work on the server and pass the result to the worker, by fetch from inside the worker or by postMessage from the page. Replace process.env.X with import.meta.env.VITE_X.",
    examples: [
      {
        title: "Fetch the data instead of reading the file",
        language: "ts",
        invalid:
          "// src/workers/data.worker.ts\nimport { readFileSync } from 'node:fs'\n\nself.postMessage(readFileSync('data.txt', 'utf8'))",
        valid:
          "// src/workers/data.worker.ts\nconst text = await fetch('/data.txt').then((r) => r.text())\nself.postMessage(text)",
      },
    ],
  },
  "vite/worker/require-worker-url-pattern": {
    description:
      "Reports new Worker('./worker.ts') and other worker constructors whose URL is not new URL('<literal>', import.meta.url).",
    why: "Vite recognizes a worker only in the form new Worker(new URL('./worker.ts', import.meta.url)). A plain string is left untouched: the browser resolves it against the page URL, not the module, and the file is never bundled, so a .ts worker or one with imports fails to load in the production build. A root-relative URL that points at an existing file in the public directory, under Vite's base, is a standalone worker and is not reported. If Doctor knows the public directory but cannot read base statically, it skips URLs that could match a public file under a different base.",
    recommendedReplacement:
      "Construct the worker with new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }).",
    examples: [
      {
        title: "Use Vite worker URL pattern",
        language: "ts",
        invalid: "const worker = new Worker('./worker.ts')",
        valid:
          "const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })",
      },
    ],
  },

  "vue/component/no-prop-relay": {
    description:
      "Finds Vue components whose template renders one child and whose props and events only pass straight through to it.",
    why: "When a wrapper declares at least two props, and more than half of the props it declares are passed unchanged to one child along with re-emitted events, it adds a component instance, re-renders on every prop change before reaching the child, and maintains a second copy of the child's contract. Every prop or event change has to be made in both components, and data that only travels through the wrapper to reach a descendant hides which component owns the interaction. Doctor reports a wrapper only when its template is that single child and it adds no markup, logic, static props, or defaults of its own.",
    recommendedReplacement:
      "Render the child directly where the wrapper is used and delete the wrapper, or merge the wrapper into the child when it has one caller. Pass caller-owned content through slots. When the props only travel through to reach a deeper descendant, move that state to the component that owns the interaction, and use provide/inject only for state several descendants genuinely share. Keep a wrapper that adds UI, policy, or encapsulation.",
    examples: [
      {
        title: "Render the child instead of a pass-through wrapper",
        language: "vue",
        invalid:
          '<!-- UserPanel.vue -->\n<script setup lang="ts">\nimport UserCard from \'./UserCard.vue\'\nconst props = defineProps<{ user: User; compact?: boolean }>()\nconst emit = defineEmits<{ select: [id: string] }>()\n</script>\n\n<template>\n  <UserCard :user="user" :compact="compact" @select="emit(\'select\', $event)" />\n</template>',
        valid:
          '<!-- UserList.vue renders UserCard directly -->\n<script setup lang="ts">\nimport UserCard from \'./UserCard.vue\'\ndefineProps<{ users: User[] }>()\nconst selected = defineModel<string>(\'selected\')\n</script>\n\n<template>\n  <UserCard v-for="user in users" :key="user.id" :user="user" compact @select="selected = $event" />\n</template>',
      },
    ],
  },
  "vue/component/max-props": {
    description:
      "Reports Vue components that declare more props than the maxProps option allows (default 12), counting props the way Vue resolves them: type-based defineProps with extended interfaces and imported types, runtime declarations, and the Options API props option. Each defineModel contributes its model prop; generated modifier props count only when explicitly declared. Files whose prop types Vue cannot resolve, or whose runtime declaration spreads a shared object, are skipped instead of undercounted. Strict Preset only.",
    why: "A large prop surface is a review signal, not a defect. It often means the component relays most of its props to one child, or holds several responsibilities behind one tag. The vuejs-ai vue-best-practices skill treats API size as a review signal rather than an extraction threshold, so this rule is opt-in.",
    recommendedReplacement:
      "Check whether most props are forwarded to a single child; if so, let parents use that child directly or pass it through a slot. Otherwise split the component by responsibility, or turn content-shaped props such as labels, icons and render variants into slots. Do not group unrelated props into one object prop; the contract stays the same size. Raise maxProps when the surface is intentional, such as a design-system primitive.",
    examples: [
      {
        title: "Pass content through slots instead of relaying props",
        language: "vue",
        invalid:
          '<script setup lang="ts">\ndefineProps<{\n  title: string\n  subtitle?: string\n  icon?: string\n  iconColor?: string\n  badge?: string\n  badgeColor?: string\n  actionLabel?: string\n  actionIcon?: string\n  actionTo?: string\n  actionVariant?: string\n  footerText?: string\n  footerLink?: string\n  dense?: boolean\n}>()\n</script>',
        valid:
          '<script setup lang="ts">\ndefineProps<{\n  title: string\n  dense?: boolean\n}>()\n</script>\n\n<template>\n  <section>\n    <header>{{ title }} <slot name="badge" /></header>\n    <slot />\n    <footer><slot name="actions" /></footer>\n  </section>\n</template>',
      },
    ],
  },
  "vue/size/max-block-lines": {
    description:
      "Reports a template, script, script setup or style block with more lines than the maxLines option allows: 500 by default, as one number or as one number for each of template, script and style. Lines are counted between the block's tags. Opt-in: no Preset turns it on, so only a rules entry runs it. With a baseline and --new-only, a block already over its limit passes until it grows, and --update-baseline records its current length as the ceiling.",
    why: "A component with one very long block mixes concerns that change for different reasons, and an agent has to read the whole block to edit part of it. A budget per block stops the growth without a rewrite: the baseline records each oversized block at its current length.",
    recommendedReplacement:
      "Move the part that changes on its own into a child component for a template, or into a composable for a script. Do not raise the limit or the baseline ceiling to fit the change.",
    examples: [
      {
        title: "Move a long template section into a child component",
        language: "vue",
        invalid:
          "<template>\n  <!-- 600 lines: header, filters, table and dialogs -->\n</template>",
        valid:
          '<template>\n  <ReportHeader />\n  <ReportFilters v-model="filters" />\n  <ReportTable :rows="rows" />\n</template>',
      },
    ],
  },
  "vue/attrs/no-duplicate-attr-inheritance": {
    description:
      'Flags single-root components that forward `v-bind="$attrs"` to an inner element while Vue still applies the same attrs to the root.',
    why: "With `inheritAttrs` left on, fallthrough attrs land on the component root and on the element that binds `$attrs`, so classes and ids are duplicated and bubbling listeners such as `@click` run twice.",
    recommendedReplacement:
      "Add `defineOptions({ inheritAttrs: false })` so attrs reach only the element that binds `$attrs`.",
    examples: [
      {
        title: "Turn off attribute inheritance when forwarding $attrs",
        language: "vue",
        invalid:
          '<template>\n  <label class="field">\n    <input v-bind="$attrs">\n  </label>\n</template>',
        valid:
          '<script setup lang="ts">\ndefineOptions({ inheritAttrs: false })\n</script>\n\n<template>\n  <label class="field">\n    <input v-bind="$attrs">\n  </label>\n</template>',
      },
    ],
  },
  "vue/attrs/no-multi-root-fallthrough": {
    description:
      'Finds a component usage that passes attributes or listeners, such as `class`, `id` or `@click`, to a component whose template has more than one root node, when the component declares none of them as props, `defineModel()` props or emits, keeps `inheritAttrs` on, and never reads `$attrs`, `useAttrs()` or `getCurrentInstance()`. A `v-if`/`v-else-if`/`v-else` chain counts as one root and comments are not roots, as in Vue\'s compiler. Doctor reports at the usage, only for usages it resolved to the component, and skips spreads such as `v-bind="obj"`, `key` and `ref`, and `update:*` model listeners. When Nuxt generates a lazy hydration wrapper, Doctor skips the strategy prop and `hydrated` listeners that the wrapper consumes. Components whose props it cannot read, such as `defineProps<ImportedProps>()` or an Options API `props` option, are skipped; listeners are skipped when the emits are unreadable. Strict Preset only.',
    why: "Vue normally forwards undeclared attributes and listeners to a single root element or component. With several roots, Vue does not automatically attach them and warns in development. A component can still emit an undeclared event and invoke the caller's listener; missing DOM inheritance does not mean the listener is unused.",
    recommendedReplacement:
      'Bind `$attrs` on the intended root with `v-bind="$attrs"` or wrap the template in one root element. Declare inputs the component consumes as props. If the component emits the event, declare it in `emits` or `defineEmits()` and keep the caller’s listener.',
    examples: [
      {
        title: "Bind $attrs on the root that should receive them",
        language: "vue",
        invalid:
          '<!-- PageLayout.vue -->\n<template>\n  <header>Title</header>\n  <main><slot /></main>\n</template>\n\n<!-- Page.vue -->\n<template>\n  <PageLayout class="page" />\n</template>',
        valid:
          '<!-- PageLayout.vue -->\n<template>\n  <header>Title</header>\n  <main v-bind="$attrs"><slot /></main>\n</template>\n\n<!-- Page.vue -->\n<template>\n  <PageLayout class="page" />\n</template>',
      },
    ],
  },
  "vue/attrs/no-watch-use-attrs": {
    description:
      "Flags watch() calls whose source is the useAttrs() object itself, which Vue never re-runs.",
    why: 'useAttrs() returns a proxy over the component\'s fallthrough attributes, not a ref or reactive object. watch(attrs, cb) is an invalid watch source: Vue logs "Invalid watch source" in development and the callback never runs. An array entry of attrs is always undefined, and a getter that returns attrs without reading an attribute never changes, so in every case the callback misses attribute updates from the parent.',
    recommendedReplacement:
      "Declare the attribute as a prop and watch(() => props.name, ...). If it has to stay a fallthrough attribute, watch a getter that reads it, watch(() => attrs.name, ...), or read attrs in onUpdated(). Deep watchers and getters that read attributes are not reported.",
    examples: [
      {
        title: "Watch a declared prop instead of the attrs object",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst attrs = useAttrs()\nwatch(attrs, () => validate(attrs.placeholder))\n</script>',
        valid:
          '<script setup lang="ts">\nconst props = defineProps<{ placeholder?: string }>()\nwatch(() => props.placeholder, (placeholder) => validate(placeholder))\n</script>',
      },
    ],
  },
  "vue/composables/require-use-prefix": {
    description:
      "Finds exported functions that need a component setup context but are not named like composables.",
    why: "Vue composables are named with a use prefix so readers know a function must run synchronously during setup or inside another composable. Lifecycle hooks, inject(), provide(), and access to the current component instance can fail when a helper runs from an event handler, timer, or module scope. Doctor follows local composables to their definitions, including resolved Nuxt auto-imports, and recognizes a small set of VueUse APIs that rely on setup.",
    recommendedReplacement:
      "Rename the function with a use prefix and call it only from setup or another composable. Functions that only create ref(), reactive(), or computed() state, only read Nuxt app context such as useNuxtApp() or useState(), define*/create* factories, Pinia stores, and on*/provide*/inject* helpers are not reported.",
    examples: [
      {
        title: "Name setup-bound functions as composables",
        language: "ts",
        invalid:
          "// app/composables/cart.ts\nexport function cartState() {\n  const items = useState<CartItem[]>('cart', () => [])\n  onMounted(() => hydrateCart(items))\n  return { items }\n}",
        valid:
          "// app/composables/cart.ts\nexport function useCart() {\n  const items = useState<CartItem[]>('cart', () => [])\n  onMounted(() => hydrateCart(items))\n  return { items }\n}",
      },
    ],
  },
  "vue/i18n/no-untranslated-text": {
    description:
      "Flags hardcoded template copy in localized Vue projects. Locale files, an enabled Nuxt i18n module, createI18n in a Vue main entry, or a required vue-i18n dependency can activate the rule. Doctor uses a current Nuxt module inventory when available and checks static registration otherwise. Text inside code, kbd, pre, and samp is exempt. User-facing attributes are still checked.",
    why: "Hardcoded copy stays the same when the user changes languages.",
    recommendedReplacement:
      "Move copy into a locale file and render it with t(), $t(), or <i18n-t>.",
    examples: [
      {
        title: "Use translation keys",
        language: "vue",
        invalid: "<template>\n  <p>Welcome back</p>\n</template>",
        valid:
          "<script setup lang=\"ts\">\nconst { t } = useI18n()\n</script>\n\n<template>\n  <p>{{ t('welcomeBack') }}</p>\n</template>",
      },
    ],
  },
  "vue/i18n/no-unused-translations": {
    description:
      "Flags keys in the base locale file that project source outside hidden directories does not reference. A key counts as used when a translation call, an <i18n-t> keypath, a v-t value, a linked message (@:key), or a source literal names it. Doctor follows local constant keys and prefixes in script. When a translation call takes the first field of a split string that Doctor cannot resolve, it checks the first field of source literals with that separator. The base locale is the Nuxt i18n defaultLocale, or English when none is set.",
    why: "Every unused key is copy that translators keep paying for and that drifts out of date, and a large locale file hides which messages the UI still shows. Keys built entirely at runtime, such as t(key), can reach any message, so when Doctor finds such calls it still reports the key but lowers the confidence to heuristic-medium and names the first dynamic call in the evidence.",
    recommendedReplacement:
      "Delete the key from every locale file. If the report has heuristic-medium confidence, first check that no runtime-built key resolves to it. If the key is still needed, reference it with a literal such as t('home.title') so Doctor and readers can see the use.",
    examples: [
      {
        title: "Remove unused translations",
        language: "json",
        invalid: '{\n  "used": "Save",\n  "unused": "Delete"\n}',
        valid: '{\n  "used": "Save"\n}',
      },
    ],
  },
  "vue/lifecycle/no-mutation-in-onupdated": {
    description:
      "Reports an assignment to a ref's .value or a reactive object's property, or a push/splice on a reactive array, directly inside an onUpdated() callback.",
    why: "onUpdated() runs after each DOM update of the component. If the callback changes state the template reads, that change schedules another update, which runs onUpdated() again. Vue stops the loop with a 'Maximum recursive updates exceeded' warning.",
    recommendedReplacement:
      "Do not write to reactive values in onUpdated(). Move the state change to the event or state transition that owns it, or use non-reactive local state for bookkeeping that does not drive rendering.",
    examples: [
      {
        title: "Use non-reactive bookkeeping",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst renders = ref(0)\nonUpdated(() => {\n  renders.value++\n})\n</script>\n\n<template>\n  <p>{{ title }} rendered {{ renders }} times</p>\n</template>',
        valid:
          '<script setup lang="ts">\nlet renders = 0\nonUpdated(() => {\n  renders++\n})\n</script>\n\n<template>\n  <p>{{ title }}</p>\n</template>',
      },
    ],
  },
  "vue/lifecycle/require-cleanup": {
    description:
      "Reports an event listener, setInterval, observer, or WebSocket created in a component, composable, or lifecycle hook with no matching cleanup.",
    why: "Effects that outlive their owning Vue scope create leaks and stale updates. Register cleanup where Vue or VueUse can dispose of the resource.",
    recommendedReplacement:
      "Remove the listener, clear the interval, disconnect the observer, or close the socket in onBeforeUnmount() or onUnmounted(). In a composable, onScopeDispose() also covers callers outside a component.",
    examples: [
      {
        title: "Clean up lifecycle side effects",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nonMounted(() => {\n  window.addEventListener('resize', onResize)\n})\n</script>",
        valid:
          "<script setup lang=\"ts\">\nonMounted(() => {\n  window.addEventListener('resize', onResize)\n})\nonBeforeUnmount(() => {\n  window.removeEventListener('resize', onResize)\n})\n</script>",
      },
    ],
  },
  "vue/lifecycle/verify-cleanup": {
    description:
      "Flags browser resources whose teardown may release the handle but does not provably cover every acquisition.",
    why: "Teardown may release the handle, but Doctor cannot prove that cleanup covers every path, a delayed acquisition, or a handle that a restart replaces. Because cleanup may already be sufficient, the Rule runs in the strict preset only.",
    recommendedReplacement:
      "Release the previous handle before acquiring a new one, and keep acquisition from running after teardown.",
    examples: [
      {
        title: "Release the handle on every teardown",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst timer = setInterval(tick, 1000)\nonScopeDispose(() => {\n  if (isActive()) clearInterval(timer)\n})\n</script>',
        valid:
          '<script setup lang="ts">\nconst timer = setInterval(tick, 1000)\nonScopeDispose(() => clearInterval(timer))\n</script>',
      },
    ],
  },
  "vue/lifecycle/prefer-use-event-listener": {
    description:
      "Finds listeners that VueUse can manage through the same component, composable, or watcher cleanup that currently removes them. Runs only when the project depends on @vueuse/core or @vueuse/nuxt.",
    why: "A manual addEventListener() needs a matching removeEventListener() with the same target, event name, handler reference, and options. When one side is edited and the other is not, the listener is never removed. useEventListener() returns one stop function for that pair and also removes the listener when the component or scope is disposed.",
    recommendedReplacement:
      "Use VueUse useEventListener() for DOM listeners. Call its returned stop handle at the original removal point, including in lifecycle hooks or per-run watcher cleanup, when automatic scope disposal would change listener timing.",
    examples: [
      {
        title: "Use VueUse for watcher-owned listeners",
        language: "ts",
        invalid:
          "watch(active, (_value, _oldValue, onCleanup) => {\n  const el = document.querySelector('.target')\n  if (!el) return\n  const onEnd = () => el.classList.remove('active')\n  el.addEventListener('animationend', onEnd, { once: true })\n  onCleanup(() => el.removeEventListener('animationend', onEnd))\n})",
        valid:
          "watch(active, (_value, _oldValue, onCleanup) => {\n  const el = document.querySelector('.target')\n  if (!el) return\n  const stop = useEventListener(el, 'animationend', () => {\n    el.classList.remove('active')\n  }, { once: true })\n  onCleanup(stop)\n})",
      },
    ],
  },
  "vue/perf/prefer-stable-list-props": {
    description:
      "Finds v-for children that receive the same parent value on every item and compare it with one of their own per-item props.",
    why: 'A Vue child component re-renders when any prop it receives changes. When every item of a v-for gets the same parent value, such as :active-id="activeId", and compares it with its own per-item prop, each change of that value re-renders every item in the list, even though only the items whose comparison result flips have anything new to show. The cost grows with the list length.',
    recommendedReplacement:
      'Compare in the parent and pass the result as a boolean prop, such as :active="item.id === activeId", and have the child read that prop instead of comparing two props. Most items then receive an unchanged prop and skip re-rendering.',
    examples: [
      {
        title: "Pass the comparison result to list items",
        language: "vue",
        invalid:
          '<!-- ListItem.vue -->\n<script setup lang="ts">\nconst props = defineProps<{ id: number; activeId: number | null }>()\nconst active = computed(() => props.id === props.activeId)\n</script>\n\n<!-- List.vue -->\n<template>\n  <ListItem v-for="item in list" :key="item.id" :id="item.id" :active-id="activeId" />\n</template>',
        valid:
          '<!-- ListItem.vue -->\n<script setup lang="ts">\ndefineProps<{ id: number; active: boolean }>()\n</script>\n\n<!-- List.vue -->\n<template>\n  <ListItem v-for="item in list" :key="item.id" :id="item.id" :active="item.id === activeId" />\n</template>',
      },
    ],
  },
  "vue/props/no-unpassed-props": {
    description: "Finds declared Vue props that no resolved caller in the project ever passes.",
    why: "An omitted prop gets its declared default, false if Vue casts it as a Boolean, or undefined otherwise. Local destructuring can supply its own fallback. Doctor reports it only when every usage of the component is visible: the component has resolved template callers, none spreads props into it with v-bind, no script module, re-export, dynamic import, or render function reaches it, no unresolved tag could render it, and it is not part of a package that declares entry points. Test files are outside the analyzed source, so a prop only tests pass is still reported.",
    recommendedReplacement:
      "Remove the prop from defineProps and preserve the component's behavior when it is omitted, or pass it from the caller that needs it. Verify the omitted value if Doctor cannot establish it from the declaration. Keep the prop when code Doctor cannot see renders the component, such as another package, a global registration, or a render function.",
    examples: [
      {
        title: "Drop a prop no caller passes",
        language: "vue",
        invalid:
          "<!-- ActionButton.vue -->\n<script setup lang=\"ts\">\nconst { size = 'md' } = defineProps<{ label: string; size?: 'sm' | 'md' }>()\n</script>\n\n<!-- Every caller -->\n<template>\n  <ActionButton label=\"Save\" />\n</template>",
        valid:
          '<!-- ActionButton.vue -->\n<script setup lang="ts">\ndefineProps<{ label: string }>()\n</script>\n\n<!-- Every caller -->\n<template>\n  <ActionButton label="Save" />\n</template>',
      },
    ],
  },
  "vue/props/no-unused-props": {
    description:
      "Reports props a component declares but never reads in its script, inline template, or style v-bind(), using eslint-plugin-vue no-unused-properties limited to props. Files that pass the whole props object to code eslint cannot follow, such as useVModel(props) or reactiveOmit(props, 'class'), and files with src or non-HTML templates are skipped. It also keeps an unread prop that stops a fallthrough attribute: when inheritAttrs is on and the template has one root, a prop named like a global attribute, a native attribute of the root element, or an attribute set on the root element or component would otherwise land on the root. The same applies to object, array, and function props, except that arrays of primitive values are treated like scalar props when every fallthrough root is a native element. It also keeps an unread prop named in a v-bind=\"{ ... }\" object on a <component :is> render that resolves to this component. For v-for, Doctor can follow components in a local or imported const array literal, including one passed through an explicit prop binding. For a typed list such as const history: Ref<Step[]>, Doctor follows objects checked against the element type that a const or function holding them reads in its file or exports to another module that imports it. This includes typed constants and objects returned by factories typed as Step or Promise<Step>. Doctor does not prove the value reaches the rendered list, so a value of the same type that is read elsewhere but never rendered still exempts the bound keys. The rendered member can be an import, defineAsyncComponent(() => import()), markRaw(), or a render function that returns h(Component, { ...props }). An untyped registry entry Doctor cannot link by type leaves the prop reported at heuristic-medium confidence; objects checked against another type do not affect the report. Unresolved targets, such as imports using unsupported tsconfig paths aliases, do not exempt any props. Components in components/content/ and Prose components are skipped, since Markdown passes them every attribute an author writes. Apart from those dynamic renders it reads one file. It cannot see reads on slot VNodes in other components. Strict Preset only.",
    why: "A declared prop with no local reads may be left over from a refactor. A component that inspects its slot VNodes can still read the value.",
    recommendedReplacement:
      "Before removing the prop, check whether a component reads it from a slot VNode or whether the declaration prevents attribute fallthrough. Keep the declaration if either applies, or restore the local read if it was lost in a refactor.",
    examples: [
      {
        title: "Remove a prop left behind by a refactor",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst props = defineProps<{ title: string; legacySize?: string }>()\n</script>\n\n<template>\n  <h1>{{ props.title }}</h1>\n</template>',
        valid:
          '<script setup lang="ts">\nconst props = defineProps<{ title: string }>()\n</script>\n\n<template>\n  <h1>{{ props.title }}</h1>\n</template>',
      },
    ],
  },
  "vue/props/prefer-declared-prop-default": {
    description:
      "Reports props.name ?? literal, or a destructured prop read as name ?? literal, in a component whose defineProps<Type>() type Doctor resolves in the same file. The prop must be optional, have no declared default, and have a type that admits neither null nor boolean. Doctor reports a string or number fallback only when the local prop type accepts that value and all detected ?? reads of the prop use the same fallback value. Imported and generic prop types are skipped. Doctor reads the declared type and not the callers, so a caller that passes null at runtime still reaches the fallback; the message says to keep ?? in that case. Strict Preset only.",
    why: "A prop default applies in script and in the template and shows in the component's type. A fallback written beside one read applies only there, so a template read of the prop gets no fallback and a second read has to repeat the fallback.",
    recommendedReplacement:
      "Declare the default in the props destructuring on Vue 3.5+ (or in withDefaults on Vue 3.4 and earlier), and read the prop directly. Keep ?? when callers can pass null.",
    examples: [
      {
        title: "Declare the default with the prop",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst props = defineProps<{ viewKey?: string }>()\nconst key = props.viewKey ?? "media"\n</script>\n\n<template>\n  <div :data-view="key" />\n</template>',
        valid:
          '<script setup lang="ts">\nconst { viewKey = "media" } = defineProps<{ viewKey?: string }>()\n</script>\n\n<template>\n  <div :data-view="viewKey" />\n</template>',
      },
    ],
  },
  "vue/props/no-undefined-prop-default": {
    description:
      "Reports a withDefaults entry set to the global undefined identifier, for a prop declared in the component's own defineProps<Type>() with a type that cannot be Boolean. A Boolean prop is skipped, as is a prop whose type Doctor cannot resolve, because an explicit undefined default turns off Boolean casting. Strict Preset only.",
    why: "An absent prop is already undefined. The entry declares no default, and a reader takes it for one.",
    recommendedReplacement:
      "Delete the entry. Keep it only on a Boolean prop that must stay undefined when absent.",
    examples: [
      {
        title: "Delete the empty default",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nwithDefaults(defineProps<{ label?: string }>(), { label: undefined })\n</script>',
        valid: '<script setup lang="ts">\ndefineProps<{ label?: string }>()\n</script>',
      },
    ],
  },
  "vue/props/no-mutating-props": {
    description:
      "Flags writes to props, including deep writes to objects the parent passed in. Writes through `.value` are heuristic warnings because the prop may carry an intentionally shared writable ref.",
    why: "Props belong to the parent. Vue rejects direct writes to the props proxy in development. A deep write such as `props.user.name = 'x'` mutates the object the parent passed.",
    recommendedReplacement:
      "Emit an event or use `defineModel()` so the parent applies the change. For an independent local draft, copy primitive values directly and clone objects or arrays, including any nested values the child edits. A ref of the original object still shares it with the parent.",
    examples: [
      {
        title: "Let the parent own prop updates",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst props = defineProps<{ user: { name: string } }>()\nfunction rename(name: string) {\n  props.user.name = name\n}\n</script>',
        valid:
          "<script setup lang=\"ts\">\nconst props = defineProps<{ user: { name: string } }>()\nconst emit = defineEmits<{ rename: [name: string] }>()\nfunction rename(name: string) {\n  emit('rename', name)\n}\n</script>",
      },
    ],
  },
  "vue/props/no-required-prop-with-default": {
    description: "Flags props declared as required that also define a default value.",
    why: 'Parents that omit a required prop get a type error with type-based props and Vue\'s "Missing required prop" warning in development, yet the default still fills the value at runtime, so the declared contract and the actual behavior disagree.',
    recommendedReplacement:
      "Make the prop optional when the default is the intended fallback, or remove the default when every parent must pass the prop.",
    examples: [
      {
        title: "Make defaulted props optional",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nconst props = withDefaults(defineProps<{ size: string }>(), {\n  size: 'md',\n})\n</script>",
        valid:
          "<script setup lang=\"ts\">\nconst { size = 'md' } = defineProps<{ size?: string }>()\n</script>",
      },
    ],
  },
  "vue/reactivity/defineprops-watch-getter": {
    description:
      "Reports watch(id, ...) where id was destructured from defineProps() in <script setup>.",
    why: "A destructured prop is not a ref. The compiler rewrites id to __props.id, so watch(id, cb) passes the prop's current value, which is not a watch source, and the callback never runs. Vue 3.5's SFC compiler rejects this call at build time.",
    recommendedReplacement: "Wrap the prop in a getter: watch(() => id, cb).",
    examples: [
      {
        title: "Watch destructured props with a getter",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst { id } = defineProps<{ id: string }>()\n\nwatch(id, loadUser)\n</script>',
        valid:
          '<script setup lang="ts">\nconst { id } = defineProps<{ id: string }>()\n\nwatch(() => id, loadUser)\n</script>',
      },
    ],
  },
  "vue/reactivity/no-computed-side-effects": {
    description:
      "Flags computed getters that write state, sort or reverse a reactive array in place, start timers, or return a Promise.",
    why: "Computed getters are lazy and cached, so side effects inside them run at unpredictable times, `.sort()` and `.reverse()` reorder the source array in place, and an async getter makes the computed value a Promise instead of the data.",
    recommendedReplacement:
      "Keep the getter pure and synchronous: sort a copy, move writes and timers into a watcher or event handler, and load async data into a ref that the computed reads.",
    examples: [
      {
        title: "Sort a copy inside computed",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst items = ref([3, 1, 2])\nconst sorted = computed(() => items.value.sort())\n</script>',
        valid:
          '<script setup lang="ts">\nconst items = ref([3, 1, 2])\nconst sorted = computed(() => items.value.toSorted())\n</script>',
      },
    ],
  },
  "vue/reactivity/no-reactive-destructure": {
    description:
      "Flags primitive properties destructured from reactive() or shallowReactive() state, which become plain values.",
    why: "Vue tracks reactive() state through property access on the proxy. Destructuring a primitive property copies its current value into a plain local, so later writes to state.count never reach that local or the template, computed values, and watchers that read it. Destructuring straight out of reactive() discards the proxy, so the values are never reactive at all.",
    recommendedReplacement:
      "Read state.count where the value is used, or destructure toRefs(state) and read count.value in script. Doctor reports only keys that reactive() initializes with a primitive literal; nested objects stay reactive proxies after destructuring, and destructuring inside callbacks reads a fresh value on each call, so neither is reported.",
    examples: [
      {
        title: "Keep reactive state connected",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst state = reactive({ count: 0 })\nconst { count } = state\nconst increment = () => state.count++\n</script>\n\n<template>\n  <button @click="increment">{{ count }}</button>\n</template>',
        valid:
          '<script setup lang="ts">\nconst state = reactive({ count: 0 })\nconst { count } = toRefs(state)\nconst increment = () => state.count++\n</script>\n\n<template>\n  <button @click="increment">{{ count }}</button>\n</template>',
      },
    ],
  },
  "vue/reactivity/no-ref-as-operand": {
    description:
      "Reports a ref used directly in arithmetic, a comparison, a condition, or an assignment in the script of a .vue file, where .value is missing.",
    why: "A ref object is not its contained value, so arithmetic and comparison against the ref can coerce the wrapper or produce the wrong result.",
    recommendedReplacement:
      "Read or write count.value. Templates unwrap refs; script code does not.",
    examples: [
      {
        title: "Read ref values before arithmetic",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst count = ref(1)\nconst next = count + 1\n</script>',
        valid:
          '<script setup lang="ts">\nconst count = ref(1)\nconst next = count.value + 1\n</script>',
      },
    ],
  },
  "vue/reactivity/prefer-composable-ref-return": {
    description:
      "Reports an exported use* composable that returns { count: state.count }, where state is a reactive() object created in the composable.",
    why: "state.count is read once, when the composable returns. If the property holds a primitive, the caller gets a copy that never changes when state.count does, and destructuring the result in a component gives a constant.",
    recommendedReplacement:
      "Return toRefs(state), or one toRef(state, 'count') per property, or keep the value in a ref() and return the ref.",
    examples: [
      {
        title: "Return refs from composables",
        language: "ts",
        invalid:
          "export function useCounter() {\n  const state = reactive({ count: 0 })\n  const increment = () => state.count++\n  return { count: state.count, increment }\n}",
        valid:
          "export function useCounter() {\n  const state = reactive({ count: 0 })\n  const increment = () => state.count++\n  return { ...toRefs(state), increment }\n}",
      },
    ],
  },
  "vue/reactivity/no-constant-computed": {
    description:
      "Flags computed() getters that return a literal. It skips assignment defaults, inject() defaults (including direct factory returns), and conditional or logical operands that can supply the result. It still reports computed refs used only as guards, such as the left operand of &&.",
    why: "A synchronous computed() getter that returns a literal reads no reactive source and never recomputes. Its readonly ComputedRef wrapper can still be required by exported composables, explicit types, or callers using .value.",
    recommendedReplacement:
      "Keep computed() when consumers require a readonly ComputedRef or .value access. Use a plain const only when no ref contract is required.",
    examples: [
      {
        title: "Use a constant when consumers accept a plain value",
        language: "ts",
        invalid: "const heading = computed(() => 'Upcoming events')",
        valid: "const heading = 'Upcoming events'",
      },
    ],
  },
  "vue/reactivity/prefer-computed-over-watch-assign": {
    description:
      "Finds watchers that assign a value derived from their sources to a local ref. The rule skips assignments that call functions or take snapshots of other state.",
    why: "A ref fed by a watcher is a second copy of derived state. A watch() without immediate keeps the ref's initial value until a source changes. Other watchers write the ref in a later flush, so code that reads it right after changing a source sees the old value. computed() derives the value on read and caches it.",
    recommendedReplacement:
      "Use computed() when the value should be derived on the first read. Keep a non-immediate watcher if the ref should keep its initial value until the source changes.",
    examples: [
      {
        title: "Derive state with computed()",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst count = ref(1)\nconst doubled = ref(0)\nwatch(count, (value) => {\n  doubled.value = value * 2\n})\n</script>',
        valid:
          '<script setup lang="ts">\nconst count = ref(1)\nconst doubled = computed(() => count.value * 2)\n</script>',
      },
    ],
  },
  "vue/router/no-redirect-cycle": {
    description: "Flags static route records whose redirects lead back to themselves.",
    why: "vue-router follows record redirects without a limit, so a cycle of static redirects never resolves and navigation to any member hangs or overflows the stack.",
    recommendedReplacement:
      "Point one record in the cycle at a route that renders a component, or remove the redundant redirect.",
    examples: [
      {
        title: "End the redirect chain at a page",
        language: "ts",
        invalid:
          "createRouter({\n  history: createWebHistory(),\n  routes: [\n    { path: '/old', redirect: '/new' },\n    { path: '/new', redirect: '/old' },\n  ],\n})",
        valid:
          "createRouter({\n  history: createWebHistory(),\n  routes: [\n    { path: '/old', redirect: '/new' },\n    { path: '/new', component: NewPage },\n  ],\n})",
      },
    ],
  },
  "vue/security/restrict-v-html": {
    description:
      "Traces the HTML bound to v-html and flags it when it comes from the route, a request, storage, or a v-model input.",
    why: "v-html sets innerHTML without escaping, so markup in a value a visitor can shape runs as script in the page. Doctor follows the value through refs, computed values, props, local imports, and Nuxt auto-imports. It reports route, request, cookie, storage, fetched, and v-model values as errors. It reports a low-confidence warning when it cannot trace the HTML source, such as a prop or the response of a fixed same-app endpoint like useFetch('/api/banner') with no dynamic request inputs or response overrides. Shiki and uqr output, known HTML escapers and sanitizers, string literals, and local raw assets pass. A literal key in configured Nuxt JSON locales passes when its interpolation is static and the configured messages are not overridden. Markdown rendered by marked or HTML-enabled markdown-it is as trusted as its input. Ordinary markdown-it instances with raw HTML disabled pass; customized or unresolved renderers produce a warning.",
    recommendedReplacement:
      "Render untrusted values as text, or sanitize them with DOMPurify.sanitize() or sanitize-html before binding them to v-html.",
    examples: [
      {
        title: "Sanitize HTML from the route",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst route = useRoute()\n</script>\n\n<template>\n  <div v-html="route.query.bio" />\n</template>',
        valid:
          '<script setup lang="ts">\nimport DOMPurify from "dompurify"\nconst route = useRoute()\nconst bio = computed(() => DOMPurify.sanitize(String(route.query.bio ?? "")))\n</script>\n\n<template>\n  <div v-html="bio" />\n</template>',
      },
    ],
  },
  "vue/ssr/data-allow-mismatch-surgical": {
    description: "Reports a data-allow-mismatch attribute that has no reason comment beside it.",
    why: "data-allow-mismatch turns off Vue's hydration mismatch warning for the element. Without a written reason, nobody can tell an expected difference, such as a time formatted in the visitor's time zone, from a real bug the attribute now hides. On a wrapper element it also hides mismatches in everything the wrapper's own text, attributes, and children list cover.",
    recommendedReplacement:
      "Put the attribute on the smallest element whose content differs, give it the mismatch type (text, children, class, style, or attribute), and add a comment containing allow-mismatch-reason: directly before the element.",
    examples: [
      {
        title: "Document and narrow allowed mismatches",
        language: "vue",
        invalid:
          "<template>\n  <section data-allow-mismatch>\n    <h2>{{ title }}</h2>\n    <time>{{ formattedNow }}</time>\n  </section>\n</template>",
        valid:
          '<template>\n  <section>\n    <h2>{{ title }}</h2>\n    <!-- allow-mismatch-reason: formatted in the visitor\'s time zone -->\n    <time data-allow-mismatch="text">{{ formattedNow }}</time>\n  </section>\n</template>',
      },
    ],
  },
  "vue/ssr/no-browser-api-in-setup": {
    description:
      "Reports window, document, navigator, localStorage, or sessionStorage read while a component's setup runs, in a server-rendered Vue project. Code in onMounted(), event handlers, client guards, and .client. files is not reported. Nuxt projects are not checked by this rule.",
    why: "Setup also runs on the server, where these globals do not exist. The read throws ReferenceError: window is not defined and the server render of the page fails.",
    recommendedReplacement:
      "Move the read into onMounted() or an event handler. If setup needs the value, guard it with typeof window !== 'undefined' and give the server a fallback that renders the same markup.",
    examples: [
      {
        title: "Move browser API usage to mounted",
        language: "vue",
        invalid: '<script setup lang="ts">\nconst width = window.innerWidth\n</script>',
        valid:
          '<script setup lang="ts">\nconst width = ref(0)\nonMounted(() => { width.value = window.innerWidth })\n</script>',
      },
    ],
  },
  "vue/ssr/no-invalid-root-nesting": {
    description:
      "Finds a component usage that sits directly inside an HTML element which cannot contain the component's root element, such as a component rendering `<div>` inside `<p>`, `<tr>` directly inside `<table>`, `<a>` inside `<a>`, or `<form>` inside `<form>`. Doctor uses Vue's template compiler nesting table and reports only pairs it knows the HTML parser closes, drops, or moves. It checks every branch of a root `v-if` chain, and reports only usages resolved to one SFC whose parent and root tags are plain elements, not components, slots, `<template>` wrappers, or `<component :is>`. It requires SSR evidence and skips usages known to render only in the default slot of Nuxt's `<ClientOnly>` or through Nuxt's client- and server-mode component transforms. The fallback and placeholder slots still render on the server, and a direct file import does not apply Nuxt's component mode. When tracing callers, Doctor follows a literal `is` to a prepared Nuxt global only when it can rule out a local match. If the registration is missing from Nuxt's inventory or the local options cannot be read statically, Doctor does not follow that literal and can miss a mismatch inside the target. A `.global.vue` filename alone does not establish an SSR caller.",
    why: 'Vue\'s compiler warns about invalid nesting inside one template, but not when the invalid child is another component\'s root. During SSR, the server sends the nesting as HTML and the browser\'s parser rewrites it: a `<div>` closes the open `<p>`, a `<tr>` gets an implied `<tbody>`, a nested `<form>` is dropped. Vue then hydrates against DOM it did not render and logs "Hydration node mismatch" or "Hydration children mismatch", patching or recreating the subtree.',
    recommendedReplacement:
      "Change the parent element to one that can contain the component's root, such as a `<div>` instead of a `<p>`, add the missing `<tbody>`, or change the component's root element to one that is valid in that parent.",
    examples: [
      {
        title: "Wrap block content in a block element",
        language: "vue",
        invalid:
          '<!-- Card.vue -->\n<template>\n  <div class="card"><slot /></div>\n</template>\n\n<!-- Page.vue -->\n<template>\n  <p><Card>Hello</Card></p>\n</template>',
        valid:
          '<!-- Card.vue -->\n<template>\n  <div class="card"><slot /></div>\n</template>\n\n<!-- Page.vue -->\n<template>\n  <div><Card>Hello</Card></div>\n</template>',
      },
    ],
  },
  "vue/ssr/no-random-or-local-time-render": {
    description:
      "Flags random numbers, the current time, and default-locale or local-time-zone formatting in server-rendered Vue output.",
    why: "Math.random(), Date.now() and new Date() return a different value on the server and in the browser, and toLocaleString(), toLocaleDateString(), Intl.DateTimeFormat and Intl.NumberFormat without an explicit locale or timeZone format with the settings of the process that renders. The first client render then differs from the server HTML and Vue logs a hydration mismatch. Doctor checks SFC scripts, and in .ts and .tsx files the values inside render functions, h() arguments and JSX, including values that a helper from the same file or a relative import computes.",
    recommendedReplacement:
      "Render a value the server and the client agree on, such as a UTC date formatted with an explicit locale and timeZone, and switch to the local or relative value in onMounted(). Use useId() for ids, or isolate the node with data-allow-mismatch.",
    examples: [
      {
        title: "Render a stable date, then the local one after mount",
        language: "ts",
        invalid:
          'return () => h("time", { title: new Date(props.at).toLocaleString() }, timeAgo(props.at))',
        valid:
          'const mounted = ref(false)\nonMounted(() => { mounted.value = true })\nreturn () => h("time", { title: new Date(props.at).toISOString() }, mounted.value ? timeAgo(props.at) : new Date(props.at).toISOString().slice(0, 10))',
      },
    ],
  },
  "vue/ssr/no-setup-state-from-browser-read": {
    description:
      "Flags ref(), reactive() and computed() state whose initial value comes from a browser read during setup of server-rendered Vue code, directly or through a helper.",
    why: "The server cannot read localStorage, navigator.onLine or the viewport, so it renders the fallback, while the first client render starts from the browser value. Vue then logs a hydration mismatch and patches or rebuilds the subtree. A typeof window or import.meta.client guard prevents the server crash but is exactly what makes the two renders differ. Doctor follows the read through local variables and through functions in the same file or a relative import.",
    recommendedReplacement:
      "Initialize the state to a value the server can compute too, such as the prop default, and apply the browser value in onMounted(). If a Nuxt app consumes this component, it can also render it inside <ClientOnly>.",
    examples: [
      {
        title: "Apply stored layout after mount",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nconst props = defineProps<{ storageKey: string; defaultWidth: number }>()\nconst stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(props.storageKey)\nconst width = ref(stored ? Number(stored) : props.defaultWidth)\n</script>",
        valid:
          '<script setup lang="ts">\nconst props = defineProps<{ storageKey: string; defaultWidth: number }>()\nconst width = ref(props.defaultWidth)\nonMounted(() => {\n  const stored = localStorage.getItem(props.storageKey)\n  if (stored) width.value = Number(stored)\n})\n</script>',
      },
    ],
  },
  "vue/ssr/use-id-for-stable-ids": {
    description:
      "Reports Math.random() or Date.now() used next to an id, for, or aria-* attribute in a server-rendered Vue project. Nuxt projects are not checked by this rule.",
    why: "The server and the browser each run the call and get different values. If the value becomes an element id, the server HTML and the client render disagree: Vue logs a hydration mismatch, and a <label for> or aria-describedby can point at an id that no longer exists.",
    recommendedReplacement:
      "Call useId() (Vue 3.5+) in setup and use its return value. It produces the same id on the server and the client.",
    examples: [
      {
        title: "Use stable IDs",
        language: "vue",
        invalid: '<script setup lang="ts">\nconst id = Math.random().toString(36)\n</script>',
        valid: '<script setup lang="ts">\nconst id = useId()\n</script>',
      },
    ],
  },
  "vue/style/prefer-define-model": {
    description:
      "Reports a <script setup> component that declares a prop and its update:<prop> emit separately instead of using defineModel() (Vue 3.4+). A modelValue prop with a default is skipped.",
    why: "defineModel() keeps a component's model prop, update event, modifiers, and type in one compiler-checked declaration.",
    recommendedReplacement:
      "Use defineModel() and keep the prop's type, required, and default options in its options object.",
    examples: [
      {
        title: "Use defineModel",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\ndefineProps<{ modelValue: string }>()\nconst emit = defineEmits<{ 'update:modelValue': [value: string] }>()\n</script>",
        valid:
          '<script setup lang="ts">\nconst modelValue = defineModel<string>({ required: true })\n</script>',
      },
    ],
  },
  "vue/style/prefer-props-destructure-defaults": {
    description:
      "Reports withDefaults(defineProps<...>(), ...) in <script setup> when the project uses Vue 3.5 or later. Components that pass the whole props object on are skipped.",
    why: "Vue's reactive props destructure expresses defaults at the binding site and avoids a separate withDefaults() wrapper in supported Vue versions.",
    recommendedReplacement:
      "Destructure the props and put each default at the binding: const { size = 'md' } = defineProps<{ size?: string }>(). Pass a prop to a watcher or composable as a getter, () => size.",
    examples: [
      {
        title: "Use reactive props destructure defaults",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nwithDefaults(defineProps<{ label?: string }>(), {\n  label: 'Save',\n})\n</script>",
        valid:
          "<script setup lang=\"ts\">\nconst { label = 'Save' } = defineProps<{ label?: string }>()\n</script>",
      },
    ],
  },
  "vue/template/no-v-if-with-v-for": {
    description: "Flags `v-if` conditions that read the `v-for` variable on the same element.",
    why: "In Vue 3, `v-if` has higher precedence than `v-for` on the same element, so the condition runs before the loop and the loop variable is undefined: the render throws or hides the whole list instead of filtering it.",
    recommendedReplacement:
      "Loop over a filtered computed, or move `v-for` to a wrapping `<template>` and keep `v-if` on the inner element.",
    examples: [
      {
        title: "Filter before looping",
        language: "vue",
        invalid:
          '<template>\n  <li v-for="item in items" :key="item.id" v-if="item.active">{{ item.name }}</li>\n</template>',
        valid:
          '<template>\n  <template v-for="item in items" :key="item.id">\n    <li v-if="item.active">{{ item.name }}</li>\n  </template>\n</template>',
      },
    ],
  },
  "vue/template/prefer-use-template-ref": {
    description:
      'Reports const input = ref(null) whose name matches a static ref="input" in the template, when the project uses Vue 3.5 or later.',
    why: "useTemplateRef() links the script binding to the template ref name and gives TypeScript the element or component instance type.",
    recommendedReplacement:
      "Declare the element ref with useTemplateRef('input') and give the variable a different name from the ref key.",
    examples: [
      {
        title: "Use useTemplateRef",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst input = ref<HTMLInputElement | null>(null)\n</script>\n\n<template>\n  <input ref="input">\n</template>',
        valid:
          '<script setup lang="ts">\nconst inputEl = useTemplateRef<HTMLInputElement>(\'input\')\n</script>\n\n<template>\n  <input ref="input">\n</template>',
      },
    ],
  },
  "vue/watch/no-async-watcheffect-after-await-read": {
    description: "Flags reactive dependency reads after an await in an async watchEffect callback.",
    why: "Vue records a watchEffect() dependency only while the callback runs synchronously. A ref or reactive property first read after an await is not recorded, so changing it does not re-run the effect. Doctor reports reads of refs, reactive() objects, and props; reads of plain objects are ignored.",
    recommendedReplacement:
      "Read reactive values before awaiting, or use watch() with an explicit source.",
    examples: [
      {
        title: "Read watchEffect dependencies before await",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nwatchEffect(async () => {\n  await loadSettings()\n  console.log(userId.value)\n})\n</script>',
        valid:
          '<script setup lang="ts">\nwatchEffect(async () => {\n  const id = userId.value\n  await loadSettings()\n  console.log(id)\n})\n</script>',
      },
    ],
  },
  "vue/watch/no-onwatchercleanup-after-await": {
    description:
      "Reports onWatcherCleanup() called after an await in a watch() or watchEffect() callback.",
    why: "onWatcherCleanup() attaches the cleanup to the watcher that is running at that moment. That is only known during the synchronous part of the callback. After an await there is no active watcher: Vue warns in development and the cleanup is never registered, so the request or timer it should cancel keeps running.",
    recommendedReplacement:
      "Call onWatcherCleanup() before the first await, or use the onCleanup function passed as the callback's third argument, which works after await.",
    examples: [
      {
        title: "Register watcher cleanup before await",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nwatch(id, async () => {\n  await loadUser()\n  onWatcherCleanup(cancelLoad)\n})\n</script>',
        valid:
          '<script setup lang="ts">\nwatch(id, async () => {\n  onWatcherCleanup(cancelLoad)\n  await loadUser()\n})\n</script>',
      },
    ],
  },
  "vue/watch/require-post-flush-for-dom-read": {
    description:
      "Report watcher callbacks that read DOM state before Vue has flushed the component update.",
    why: "Default watchers run before their owner's DOM update. Layout measurements can therefore reflect the previous render, and a template ref under a v-if the watched state toggles is still unset.",
    recommendedReplacement:
      "Use { flush: 'post' }, watchPostEffect(), or await nextTick() before reading DOM state.",
    examples: [
      {
        title: "Use post-flush DOM reads",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nwatch(open, () => {\n  panel.value?.getBoundingClientRect()\n})\n</script>',
        valid:
          "<script setup lang=\"ts\">\nwatch(open, () => {\n  panel.value?.getBoundingClientRect()\n}, { flush: 'post' })\n</script>",
      },
    ],
  },
  "vue/watch/require-side-effect-cleanup": {
    description:
      "Reports a watcher callback that starts a timer, adds an event listener, or creates a ResizeObserver, IntersectionObserver, or WebSocket without registering cleanup for it.",
    why: "A watcher callback runs again each time its source changes. Without cleanup, every run adds another timer, listener, or connection, and the ones from earlier runs keep firing with stale values after the source has moved on or the component has unmounted.",
    recommendedReplacement:
      "Register cleanup in the same callback with onWatcherCleanup() (Vue 3.5+) or the onCleanup argument: clearTimeout, removeEventListener, disconnect(), or close().",
    examples: [
      {
        title: "Clean up watcher side effects",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nwatch(query, () => {\n  const timer = setTimeout(search, 300)\n})\n</script>',
        valid:
          '<script setup lang="ts">\nwatch(query, (_, __, onCleanup) => {\n  const timer = setTimeout(search, 300)\n  onCleanup(() => clearTimeout(timer))\n})\n</script>',
      },
    ],
  },
  "vue/watch/verify-side-effect-cleanup": {
    description:
      "Flags watcher side effects whose teardown releases the resource but not provably every acquisition.",
    why: "Teardown releases the resource, yet a rerun that replaces it before releasing it, or an acquisition made after teardown, would leak. Doctor cannot prove either path, and most of these watchers do release what they hold, so the Rule runs in the strict preset only.",
    recommendedReplacement:
      "For synchronous replacement with registered teardown, release the previous resource before replacing it. If acquisition follows an await, register cleanup before suspension and skip acquisition if the run has been invalidated.",
    examples: [
      {
        title: "Register cleanup for the run that acquires the resource",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nlet timer: number | undefined\n\nwatch(source, async () => {\n  clearInterval(timer)\n  await ready()\n  timer = setInterval(tick, 1000)\n})\n\nonUnmounted(() => clearInterval(timer))\n</script>',
        valid:
          '<script setup lang="ts">\nwatch(source, async (_value, _old, onCleanup) => {\n  let invalidated = false\n  let timer: number | undefined\n  onCleanup(() => {\n    invalidated = true\n    clearInterval(timer)\n  })\n\n  await ready()\n  if (invalidated) return\n  timer = setInterval(tick, 1000)\n})\n</script>',
      },
    ],
  },
  "vueuse/prefer-use-observers": {
    description:
      "Flags new IntersectionObserver(), new ResizeObserver(), and new MutationObserver() in a Nuxt app that has VueUse installed.",
    why: "An observer created by hand keeps observing after the component unmounts unless the component also calls disconnect(). useResizeObserver(), useIntersectionObserver(), and useMutationObserver() take a template ref, start when the element exists, and disconnect when the component's scope is disposed.",
    recommendedReplacement:
      "Replace the constructor with the matching composable: useResizeObserver(target, callback), useIntersectionObserver(target, callback), or useMutationObserver(target, callback, options).",
    examples: [
      {
        title: "Use VueUse observers",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nconst panel = useTemplateRef('panel')\n\nonMounted(() => {\n  const observer = new ResizeObserver(([entry]) => console.log(entry.contentRect.width))\n  observer.observe(panel.value!)\n})\n</script>",
        valid:
          "<script setup lang=\"ts\">\nconst panel = useTemplateRef('panel')\n\nuseResizeObserver(panel, ([entry]) => console.log(entry.contentRect.width))\n</script>",
      },
    ],
  },
  "vueuse/prefer-use-scroll-and-element": {
    description:
      "Finds scroll coordinate and element bounds reads in a Nuxt app that has VueUse installed. Skips scroll commands and layout snapshots in template gesture handlers, in a Vue nextTick() callback or after a confirmed await, and in watchers with explicit pre or post flush timing. Named callbacks used outside these handlers or schedulers do not get the callback exemption.",
    why: "window.scrollY and getBoundingClientRect() give one value at one moment and do not exist during server rendering, so a read in setup throws on the server. useWindowScroll() and useElementBounding() return refs that are safe on the server and update on scroll and resize, with their listeners removed on unmount.",
    recommendedReplacement:
      "Use useWindowScroll() or useElementBounding() when the value needs to stay reactive. Keep native APIs for one-time measurements and scroll commands.",
    examples: [
      {
        title: "Use VueUse scroll helpers",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nconst y = ref(window.scrollY)\nwindow.addEventListener('scroll', () => { y.value = window.scrollY })\n</script>",
        valid: '<script setup lang="ts">\nconst { y } = useWindowScroll()\n</script>',
      },
    ],
  },
  "vueuse/prefer-use-storage": {
    description:
      "Flags reads and writes of localStorage and sessionStorage in a Nuxt app that has VueUse installed. Doctor skips .client files, typeof checks, .length, .key(), and loops over all keys.",
    why: "localStorage does not exist during server rendering, so a read in setup throws there. Hand-written code also has to parse and serialize values, write changes back, and listen for changes from other tabs. useLocalStorage() and useSessionStorage() return a ref that does all three.",
    recommendedReplacement:
      "Use VueUse useLocalStorage() or useSessionStorage() for client storage so refs, serialization, and cleanup stay together. In SSR apps, pass { initOnMounted: true } so the first client render matches the server, or use useCookie() for state the server must render.",
    examples: [
      {
        title: "Use VueUse storage",
        language: "ts",
        invalid:
          "const theme = ref(localStorage.getItem('theme') || 'light')\nwatch(theme, value => localStorage.setItem('theme', value))",
        valid: "const theme = useLocalStorage('theme', 'light', { initOnMounted: true })",
      },
    ],
  },
  "vueuse/ssr/require-init-on-mounted-storage": {
    description:
      "Finds VueUse useLocalStorage(), useSessionStorage(), and browser-backed useStorage() calls in SSR Nuxt apps that read storage before mount and can change the first client render. Skips .client files, calls inside onMounted(), apps with ssr: false, components proven client-only, and refs read only after mount.",
    why: "VueUse can read browser storage before the first client render. The server renders the default value, so a different stored value can cause a Vue hydration mismatch. Guarding the call with import.meta.client does not help because the client branch still runs during hydration. Doctor reports lower confidence when it cannot trace the value to SSR output. Pinia setup stores have a separate risk: Pinia can overwrite a returned storage ref with the server payload and VueUse can save that value over the user's data. With @vueuse/nuxt's ssrHandlers option, useStorage() without a storage argument uses cookies; Doctor cannot see that option, so it only reports useStorage() without a storage argument in apps without @vueuse/nuxt.",
    recommendedReplacement:
      "Pass { initOnMounted: true } so VueUse reads storage after the component mounts, or use useCookie() for state the server must render. Move any one-time setup read to onMounted() or a watcher that runs after storage initializes. For returned state in a Pinia setup store, wrap the ref in skipHydrate() from pinia to prevent a payload overwrite, and also pass { initOnMounted: true } if a component renders the ref and first creates the store during setup. For useStorage() calls that pass localStorage or sessionStorage explicitly, switch to useLocalStorage() or useSessionStorage() so the call does not throw on the server.",
    examples: [
      {
        title: "Read stored preferences after mount",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nconst granularity = useSessionStorage('plan-granularity', 'month')\n</script>\n\n<template>\n  <span>{{ granularity }}</span>\n</template>",
        valid:
          "<script setup lang=\"ts\">\nconst granularity = useSessionStorage('plan-granularity', 'month', { initOnMounted: true })\n</script>\n\n<template>\n  <span>{{ granularity }}</span>\n</template>",
      },
      {
        title: "Keep one-time storage reads after initialization",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nconst prefs = useLocalStorage('units', { springRate: 'nmm' })\nif (prefs.value.springRate === 'kgmm') prefs.value.springRate = 'nmm'\n</script>\n\n<template>\n  <span>{{ prefs.springRate }}</span>\n</template>",
        valid:
          "<script setup lang=\"ts\">\nconst prefs = useLocalStorage('units', { springRate: 'nmm' }, { initOnMounted: true })\nonMounted(() => {\n  if (prefs.value.springRate === 'kgmm') prefs.value.springRate = 'nmm'\n})\n</script>\n\n<template>\n  <span>{{ prefs.springRate }}</span>\n</template>",
      },
    ],
  },
  "vueuse/prefer-use-timers": {
    description:
      "Flags setTimeout(), setInterval(), and requestAnimationFrame() in a Nuxt app that has VueUse installed. It skips a setTimeout or requestAnimationFrame that only resolves a promise, such as new Promise(resolve => setTimeout(resolve, 100)).",
    why: "A timer started in setup also starts during server rendering, where unmount hooks never run, so it is never cleared. On the client it keeps firing after unmount unless the component clears it. useIntervalFn(), useTimeoutFn(), and useRafFn() stop with the component's scope.",
    recommendedReplacement:
      "Use useIntervalFn(callback, ms) for setInterval, useTimeoutFn(callback, ms) for setTimeout, and useRafFn(callback) for requestAnimationFrame. Each returns pause() and resume().",
    examples: [
      {
        title: "Use VueUse timers",
        language: "vue",
        invalid:
          '<script setup lang="ts">\nconst timer = setInterval(tick, 1000)\nonBeforeUnmount(() => clearInterval(timer))\n</script>',
        valid: '<script setup lang="ts">\nuseIntervalFn(tick, 1000)\n</script>',
      },
    ],
  },
  "vueuse/prefer-usebreakpoints": {
    description: "Finds browser matchMedia() calls in a Nuxt app that has VueUse installed.",
    why: "VueUse composables expose reactive media query state and manage change listeners for you.",
    recommendedReplacement:
      "Use VueUse useBreakpoints() for simple minimum or maximum width queries. Pass other queries to useMediaQuery().",
    examples: [
      {
        title: "Use VueUse breakpoints",
        language: "ts",
        invalid: "const isMobile = ref(matchMedia('(max-width: 640px)').matches)",
        valid:
          "const breakpoints = useBreakpoints({ mobile: 640 })\nconst isMobile = breakpoints.smallerOrEqual('mobile')",
      },
    ],
  },
  "vueuse/prefer-useclipboard": {
    description:
      "Finds navigator.clipboard.writeText() and write() calls in a Nuxt app that depends on @vueuse/core or @vueuse/nuxt. Files that already call useClipboard() are skipped, since a direct write there is usually a deliberate fallback.",
    why: "VueUse exposes isSupported and a copied ref that resets after copiedDuring. useClipboard() can fall back to a legacy copy and set copied without confirming a successful write.",
    recommendedReplacement:
      "Use VueUse useClipboard() for best-effort text copies and useClipboardItems() for ClipboardItem writes. Keep the direct text write if rejection controls success or error handling.",
    examples: [
      {
        title: "Use VueUse clipboard",
        language: "ts",
        invalid:
          "const copied = ref(false)\nasync function copy(text: string) {\n  await navigator.clipboard.writeText(text)\n  copied.value = true\n  setTimeout(() => (copied.value = false), 2000)\n}",
        valid: "const { copy, copied, isSupported } = useClipboard({ copiedDuring: 2000 })",
      },
    ],
  },
  "vueuse/prefer-useevent-listener": {
    description:
      "Flags addEventListener() calls on window, document, or an element in a Nuxt app that has VueUse installed, whether or not the file removes the listener.",
    why: "addEventListener() needs a matching removeEventListener() with the same function and options, registered in the right lifecycle hooks. useEventListener() adds the listener on the client and removes it when the component's scope is disposed, and returns a stop function.",
    recommendedReplacement:
      "Use useEventListener(event, handler) for window, or useEventListener(target, event, handler) with document or a template ref. Do not pass window explicitly in code that runs on the server.",
    examples: [
      {
        title: "Use VueUse event listeners",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nonMounted(() => window.addEventListener('resize', onResize))\nonBeforeUnmount(() => window.removeEventListener('resize', onResize))\n</script>",
        valid: "<script setup lang=\"ts\">\nuseEventListener('resize', onResize)\n</script>",
      },
    ],
  },
  "vueuse/prefer-usewindow-size": {
    description:
      "Flags reads of window.innerWidth and window.innerHeight that can run during server rendering in a Nuxt app that has VueUse installed. Reads inside onMounted(), event handlers, or an import.meta.client guard are skipped.",
    why: "window does not exist during server rendering, so the read throws there, and the value does not update when the window is resized. useWindowSize() returns width and height refs that are safe on the server and track resize events.",
    recommendedReplacement:
      "Use const { width, height } = useWindowSize(). On the server the refs hold initialWidth and initialHeight (Infinity by default); pass those options when the first render depends on the size.",
    examples: [
      {
        title: "Use VueUse window size",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nconst width = ref(window.innerWidth)\nwindow.addEventListener('resize', () => { width.value = window.innerWidth })\n</script>",
        valid: '<script setup lang="ts">\nconst { width } = useWindowSize()\n</script>',
      },
    ],
  },
  "vue/state/no-external-shared-state-mutation": {
    description:
      "Finds shared state that a module exports with Vue's `reactive()` or `ref()` and changes directly in a public function or state method, but that two or more other files still write directly. Doctor detects assignments (including destructuring), `++`/`--`, `delete`, builtin `Object.assign`, and mutating methods on arrays, Maps, or Sets identified from the initializer. It also detects these writes and `v-model` in `<script setup>` templates. It follows static imports and named, default, namespace, and single-star forwarding, but does not guess which export wins in a barrel with multiple star exports. It reports at the declaration and links each detected external write. Named reset functions that only restore the initial values do not establish an action API. Reads, writes inside the owning module, writes through an alias such as `const s = store`, Pinia stores, props, and `defineModel` are not reported. Strict Preset only.",
    why: "Vue's state management guide shows a module that exports reactive state and recommends defining the actions that mutate it in the same module, so every change can be found and traced from one place. When the module already provides those actions and components still write the state directly, the changes are scattered across files and skip whatever the actions enforce, such as validation or derived bookkeeping.",
    recommendedReplacement:
      "Call the module's existing actions from the components, or add an action for a change the module does not cover yet. Keep the state in the module; do not copy it into each component or move ownership into one component.",
    examples: [
      {
        title: "Define actions in store.ts and call them from each component",
        language: "ts",
        invalid:
          "// store.ts\nimport { reactive } from 'vue'\nexport const store = reactive({ count: 0 })\nexport function increment() {\n  store.count++\n}",
        valid:
          "// store.ts\nimport { reactive } from 'vue'\nexport const store = reactive({ count: 0 })\nexport function increment() {\n  store.count++\n}\nexport function reset() {\n  store.count = 0\n}",
      },
      {
        title: "Call store actions from Counter.vue and ResetButton.vue",
        language: "vue",
        invalid:
          '<!-- Counter.vue -->\n<script setup lang="ts">\nimport { store } from \'./store\'\n</script>\n<template>\n  <button @click="store.count++">{{ store.count }}</button>\n</template>\n\n<!-- ResetButton.vue -->\n<script setup lang="ts">\nimport { store } from \'./store\'\n</script>\n<template>\n  <button @click="store.count = 0">Reset</button>\n</template>',
        valid:
          '<!-- Counter.vue -->\n<script setup lang="ts">\nimport { increment, store } from \'./store\'\n</script>\n<template>\n  <button @click="increment()">{{ store.count }}</button>\n</template>\n\n<!-- ResetButton.vue -->\n<script setup lang="ts">\nimport { reset } from \'./store\'\n</script>\n<template>\n  <button @click="reset()">Reset</button>\n</template>',
      },
    ],
  },
  "vue/reactivity/no-shallow-ref-deep-mutation": {
    description:
      "Finds in-place changes to a plain object, array, `Map`, or `Set` inside a `const` `shallowRef()`, such as `list.value.push(item)`. Doctor looks for a template, `computed()`, or watcher in the same file that reads the ref, and for a change that can run after setup, such as one in a mounted hook, Nuxt’s `onNuxtReady()`, a post-flush watcher, a timer, or a template event handler. It leaves synchronous setup writes, accessors, and receivers that may have been replaced with reactive values alone. A `triggerRef()` call for the ref, a `.value` assignment in the same function, a template that replaces the ref's value, or passing the ref to code Doctor cannot follow keeps it quiet. Refs imported from another file are not followed.",
    why: "A `shallowRef()` tracks only its `.value` property: the getter tracks `value` and only the `.value` setter or `triggerRef()` triggers. The object inside stays a plain object, so pushing to an array or setting a property in it notifies nothing. The template, `computed()` values, and watchers that read the ref keep showing the old contents until something unrelated re-runs them, and a `computed()` keeps returning its cached result.",
    recommendedReplacement:
      "Call `triggerRef(ref)` after changing the value in place, or assign a new object or array to `.value`, such as `list.value = [...list.value, item]`. Use `ref()` when the value should track nested changes.",
    examples: [
      {
        title: "Replace the value or trigger the ref",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nimport { shallowRef } from 'vue'\n\nconst todos = shallowRef<string[]>([])\n\nfunction add(todo: string) {\n  todos.value.push(todo)\n}\n</script>\n\n<template>\n  <button @click=\"add('Write docs')\">Add</button>\n  <p>{{ todos.length }} todos</p>\n</template>",
        valid:
          "<script setup lang=\"ts\">\nimport { shallowRef } from 'vue'\n\nconst todos = shallowRef<string[]>([])\n\nfunction add(todo: string) {\n  todos.value = [...todos.value, todo]\n}\n</script>\n\n<template>\n  <button @click=\"add('Write docs')\">Add</button>\n  <p>{{ todos.length }} todos</p>\n</template>",
      },
    ],
  },
  "vue/watch/no-property-read-source": {
    description:
      "Finds direct property reads passed as a `watch()` source or as an entry in a source array, when the property is known to hold a primitive. Doctor looks at `defineProps()` declarations and local `const` objects initialized with `reactive()` and a literal. It leaves refs, getter functions, intentional deep watches of reactive objects, and unresolved values alone. Destructured props are covered by `vue/reactivity/defineprops-watch-getter`.",
    why: "`watch(props.userId, cb)` evaluates `props.userId` once and passes its current value. A primitive is not a valid watch source, so Vue cannot subscribe to changes to the property. A getter lets Vue track the property read and run the callback when the value changes.",
    recommendedReplacement:
      "Pass a getter, `watch(() => props.userId, cb)`. In a source array, wrap only the primitive property read: `watch([() => props.userId, otherSource], cb)`.",
    examples: [
      {
        title: "Watch a prop through a getter",
        language: "vue",
        invalid:
          "<script setup lang=\"ts\">\nimport { watch } from 'vue'\n\nconst props = defineProps<{ userId: string }>()\n\nwatch(props.userId, (id) => loadUser(id))\n</script>",
        valid:
          "<script setup lang=\"ts\">\nimport { watch } from 'vue'\n\nconst props = defineProps<{ userId: string }>()\n\nwatch(() => props.userId, (id) => loadUser(id))\n</script>",
      },
    ],
  },
} satisfies Record<string, RuleDocumentationMetadata>;
