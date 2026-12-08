import { limitPerView } from "./limit-per-view.js";
import { preferProjectComponent } from "./prefer-project-component.js";
import { createDesignSystemRule } from "./shared.js";
import { unreadableContract } from "./unreadable-contract.js";

export { limitPerView, preferProjectComponent, unreadableContract };

export const noRestyle = createDesignSystemRule({
  id: "design-system/no-restyle",
  title: "Avoid restyling design-system components",
  description: "Keep component-owned visual styles inside the component contract.",
  rule: "no-restyle",
  confidence: "heuristic-medium",
  docsUrl: "https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-restyle.md",
});
export const noRawColors = createDesignSystemRule({
  id: "design-system/no-raw-colors",
  title: "Use design-system color tokens",
  description:
    "Reports color classes the theme does not declare and palette colors that differ from DESIGN.md.",
  rule: "no-raw-colors",
  confidence: "heuristic-medium",
  docsUrl: "https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-raw-colors.md",
  colors: "theme",
});
export const noFixedColors = createDesignSystemRule({
  id: "design-system/no-fixed-colors",
  title: "Avoid colors no theme or dark mode reaches",
  description:
    "Reports Tailwind palette classes with no `dark:` pair or only a `dark:` variant, literal colors in SVG `fill`/`stroke` attributes, and color literals in Vue `<style>` blocks.",
  rule: "no-raw-colors",
  confidence: "heuristic-medium",
  docsUrl: "https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-raw-colors.md",
  styleBlocks: true,
  colors: "fixed",
  examples: [
    {
      title: "Use a theme color instead of a fixed palette color",
      language: "vue",
      filename: "src/components/Badge.vue",
      invalid: '<template>\n  <span class="bg-pink-500">New</span>\n</template>',
      valid: '<template>\n  <span class="bg-primary">New</span>\n</template>',
    },
  ],
});
export const noHandPairedColors = createDesignSystemRule({
  id: "design-system/no-hand-paired-colors",
  title: "Avoid hand-paired dark: palette colors",
  description:
    "Strict-only. Reports Tailwind palette classes that switch for dark mode through a hand-written `dark:` pair, such as `bg-gray-100 dark:bg-gray-800`, except red, amber and emerald, which `no-raw-status-colors` reports.",
  rule: "no-raw-colors",
  confidence: "heuristic-medium",
  docsUrl: "https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-raw-colors.md",
  colors: "pair",
  examples: [
    {
      title: "Use a theme color instead of a hand-paired palette color",
      language: "vue",
      filename: "src/components/Panel.vue",
      invalid: '<template>\n  <div class="bg-gray-100 dark:bg-gray-800" />\n</template>',
      valid: '<template>\n  <div class="bg-muted" />\n</template>',
    },
  ],
});
export const noRawStatusColors = createDesignSystemRule({
  id: "design-system/no-raw-status-colors",
  title: "Use design-system status tokens",
  description:
    "Reports red, amber and emerald palette classes that already switch for dark mode through a `dark:` pair, the hand-written way many projects show error, warning and success states.",
  rule: "no-raw-colors",
  confidence: "heuristic-medium",
  docsUrl: "https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-raw-colors.md",
  colors: "status",
  examples: [
    {
      title: "Use a status token instead of a hand-paired palette color",
      language: "vue",
      filename: "src/components/Notice.vue",
      invalid:
        '<template>\n  <p class="text-red-600 dark:text-red-400">Upload failed</p>\n</template>',
      valid: '<template>\n  <p class="text-error">Upload failed</p>\n</template>',
    },
  ],
});
export const noArbitraryValues = createDesignSystemRule({
  id: "design-system/no-arbitrary-values",
  title: "Avoid arbitrary Tailwind values",
  description: "Use the design system's existing values instead of arbitrary utilities.",
  rule: "no-arbitrary-values",
  confidence: "heuristic-high",
  docsUrl: "https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-arbitrary-values.md",
});
export const noInlineStyles = createDesignSystemRule({
  id: "design-system/no-inline-styles",
  title: "Avoid inline styles",
  description: "Keep styling in the design system rather than component call sites.",
  rule: "no-inline-styles",
  confidence: "heuristic-high",
  docsUrl: "https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-inline-styles.md",
  ownsMessage: (messageId) => messageId !== "dynamicStyle",
});
export const noDynamicInlineStyles = createDesignSystemRule({
  id: "design-system/no-dynamic-inline-styles",
  title: "Avoid dynamic inline style objects",
  description: "Flag style bindings whose properties Doctor cannot read.",
  rule: "no-inline-styles",
  confidence: "heuristic-high",
  docsUrl: "https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-inline-styles.md",
  ownsMessage: (messageId) => messageId === "dynamicStyle",
  examples: [
    {
      title: "Bind classes instead of a computed style object",
      language: "vue",
      filename: "src/components/Badge.vue",
      invalid:
        '<script setup lang="ts">\nconst props = defineProps<{ tone: string }>()\nconst style = computed(() => ({ color: props.tone }))\n</script>\n\n<template>\n  <span :style="style">New</span>\n</template>',
      valid:
        "<script setup lang=\"ts\">\nconst props = defineProps<{ tone: string }>()\n</script>\n\n<template>\n  <span :class=\"props.tone === 'warn' ? 'text-warning' : 'text-primary'\">New</span>\n</template>",
    },
  ],
});
export const requireStaticClasses = createDesignSystemRule({
  id: "design-system/require-static-classes",
  title: "Keep component classes statically analyzable",
  description: "Use class values that the design-system analyzer can resolve.",
  rule: "require-static-classes",
  confidence: "heuristic-high",
  docsUrl: "https://github.com/shadcn-ui/lint/blob/main/docs/rules/require-static-classes.md",
});
export const noUnknownClasses = createDesignSystemRule({
  id: "design-system/no-unknown-classes",
  title: "Use known design-system classes",
  description: "Flag class names that Doctor cannot resolve as utilities or known selectors.",
  rule: "no-unknown-classes",
  confidence: "heuristic-medium",
  docsUrl: "https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-unknown-classes.md",
});

export const designSystemRules = [
  noRestyle,
  noRawColors,
  noArbitraryValues,
  noInlineStyles,
  requireStaticClasses,
  noUnknownClasses,
  preferProjectComponent,
  limitPerView,
  unreadableContract,
  noDynamicInlineStyles,
  noRawStatusColors,
  noFixedColors,
  noHandPairedColors,
];
