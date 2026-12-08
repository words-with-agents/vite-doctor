import { join } from "pathe";
import { subset, validRange } from "semver";
import {
  coercedPropertyKey,
  literalValueOf,
  propertyName,
  staticString,
  TYPE_AND_PARENS,
  unwrapExpression,
  type Node,
} from "../../../core/ast.js";
import {
  createRule,
  defineRulePack,
  type DoctorRule,
  type RuleContext,
  type TemplateElementNode,
} from "../../../core/index.js";
import { projectWorkspacePackages } from "../../../core/internal/applicability.js";
import { readExportedNuxtOption } from "../../../core/internal/nuxt-config.js";
import { parseTemplateExpression } from "../../../core/internal/template.js";
import { TemplateNodeType } from "../../../core/rule-authoring.js";
import { ownerRoot } from "../../design-system/rules/inventory.js";
import { diagnostics } from "../diagnostics.js";
import { isBundledImageSource } from "./bundled-image-source.js";
import { readNuxtConfigFile } from "./nuxt/app-source-directory.js";
import { isUnoptimizedRemoteImage } from "./remote-image-source.js";

const nuxtImageTags = new Set([
  "NuxtImg",
  "nuxt-img",
  "nuxtImg",
  "Nuxt-Img",
  "nuxt-Img",
  "Nuxt-img",
  "NuxtPicture",
  "nuxt-picture",
  "nuxtPicture",
  "Nuxt-Picture",
  "nuxt-Picture",
  "Nuxt-picture",
]);
const nuxtImgTags = new Set(["NuxtImg", "nuxt-img", "nuxtImg", "Nuxt-Img", "nuxt-Img", "Nuxt-img"]);
const isNuxtImageTag = (name: string) => nuxtImageTags.has(name);
const isNuxtImgTag = (name: string) => nuxtImgTags.has(name);

type BoundKeyMatcher = (key: string, value: () => Node | null) => boolean;

function boundKeyMatches(
  key: string | undefined,
  value: () => Node | null,
  matches: BoundKeyMatcher,
): boolean {
  return key === undefined || matches(key.replace(/^[.^]/, ""), value);
}

function objectMaySetAttribute(expression: Node | null, matches: BoundKeyMatcher): boolean {
  const object = unwrapExpression(expression, TYPE_AND_PARENS);
  if (object?.type !== "ObjectExpression") return true;
  return object.properties.some((prop) => {
    if (prop.type === "SpreadElement") return objectMaySetAttribute(prop.argument, matches);
    const key = coercedPropertyKey(prop.key, prop.computed, TYPE_AND_PARENS);
    return (
      (key === "__proto__" &&
        !prop.computed &&
        !prop.shorthand &&
        !prop.method &&
        prop.kind === "init") ||
      boundKeyMatches(key, () => prop.value, matches)
    );
  });
}

function bindingMaySetAttribute(
  prop: TemplateElementNode["props"][number],
  matches: BoundKeyMatcher,
): boolean {
  if (prop.type !== TemplateNodeType.DIRECTIVE || prop.name !== "bind") return false;
  const value = () => (prop.exp ? parseTemplateExpression(prop.exp) : null);
  if (prop.arg) {
    const key = prop.arg.isStatic
      ? prop.arg.content
      : staticString(parseTemplateExpression(prop.arg), TYPE_AND_PARENS);
    return boundKeyMatches(key, value, matches);
  }
  return objectMaySetAttribute(value(), matches);
}

function reliableLiteral(node: TemplateElementNode, name: string): string | undefined {
  let value: string | undefined;
  for (const prop of node.props) {
    if (prop.type === TemplateNodeType.ATTRIBUTE) {
      if (prop.name.toLowerCase() !== name) continue;
      if (prop.name !== name) return undefined;
      value = prop.value?.content ?? "";
    } else if (bindingMaySetAttribute(prop, (key) => key.toLowerCase() === name)) {
      if (prop.arg?.isStatic) return undefined;
      value = undefined;
    }
  }
  return value;
}

function maySetAttribute(
  node: TemplateElementNode,
  matches: (key: string) => boolean,
  nuxtPicture = false,
): boolean {
  const matchesAttribute = (key: string) => matches(key.toLowerCase());
  return node.props.some((prop) => {
    return prop.type === TemplateNodeType.ATTRIBUTE
      ? matchesAttribute(prop.name)
      : bindingMaySetAttribute(
          prop,
          (key, value) =>
            matchesAttribute(key) ||
            (nuxtPicture &&
              (key === "imgAttrs" || key === "img-attrs") &&
              objectMaySetAttribute(value(), matchesAttribute)),
        );
  });
}

function keepsRenderedAncestry(node: TemplateElementNode): boolean {
  if (node.tag === "Teleport" || node.tag === "teleport") {
    return reliableLiteral(node, "disabled") !== undefined;
  }
  return node.tagType === 0 || node.tagType === 3;
}

export const preferNuxtImg = createRule({
  meta: {
    id: "nuxt-image/prefer-nuxtimg",
    title: "Use NuxtImg for app images",
    examples: [
      {
        title: "Render app images with NuxtImg",
        language: "vue",
        filename: "app/components/Hero.vue",
        invalid:
          '<template>\n  <img src="/images/hero.jpg" alt="Product dashboard" width="1200" height="630">\n</template>',
        valid:
          '<template>\n  <NuxtImg src="/images/hero.jpg" alt="Product dashboard" width="1200" height="630" />\n</template>',
      },
    ],
    category: "images",
    severity: "info",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://image.nuxt.com/usage/nuxt-img#usage",
    requires: { template: true, nuxt: true },
  },
  create(ctx) {
    if (isNuxtOgImageTemplate(ctx)) return {};
    return {
      template: {
        element(node) {
          if (node.tag !== "img") return;
          const src = ctx.helpers.getStaticVueAttributeValue(node, "src");
          if (src && isBundledImageSource(ctx, src)) return;
          if (isUnoptimizedRemoteImage(ctx, node)) return;
          ctx.helpers.report(
            ctx,
            node,
            diagnostics.NUXT0006({
              why: "Raw <img> misses Nuxt Image optimization and responsive providers.",
              fix: "Use <NuxtImg> for application images.",
            }),
            {
              ruleId: "nuxt-image/prefer-nuxtimg",
              severity: "info",
              category: "images",
            },
          );
        },
      },
    };
  },
});

export const requireImageAlt = createRule({
  meta: {
    id: "nuxt-image/require-alt",
    title: "Provide alt text for Nuxt images",
    examples: [
      {
        title: "Describe the image",
        language: "vue",
        filename: "app/components/Team.vue",
        invalid:
          '<template>\n  <NuxtImg src="/images/team.jpg" width="640" height="480" />\n</template>',
        valid:
          '<template>\n  <NuxtImg src="/images/team.jpg" alt="The team at the 2026 offsite" width="640" height="480" />\n</template>',
      },
    ],
    category: "images",
    severity: "error",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://image.nuxt.com/usage/nuxt-img#alt",
    requires: { template: true, nuxt: true },
  },
  create(ctx) {
    if (isNuxtOgImageTemplate(ctx)) return {};
    const hidden = new WeakSet<TemplateElementNode>();
    return {
      template: {
        element(node, parent) {
          const hiddenByParent = parent.type === TemplateNodeType.ELEMENT && hidden.has(parent);
          const ariaHidden = reliableLiteral(node, "aria-hidden") === "true";
          if (
            keepsRenderedAncestry(node) &&
            (hiddenByParent || (node.tagType === 0 && ariaHidden))
          ) {
            hidden.add(node);
          }
          if (node.tag !== "img" && !isNuxtImageTag(node.tag)) return;
          const nuxtImg = isNuxtImgTag(node.tag);
          const nuxtPicture = isNuxtImageTag(node.tag) && !nuxtImg;
          if (maySetAttribute(node, (key) => key === "alt", nuxtPicture)) return;
          const nativeImage = node.tag === "img" && node.tagType === 0;
          const standardNuxtImg = nuxtImg && !maySetAttribute(node, (key) => key === "custom");
          const role = reliableLiteral(node, "role");
          if (
            (nativeImage || standardNuxtImg || nuxtPicture) &&
            (hiddenByParent || ariaHidden) &&
            !maySetAttribute(node, (key) => key === "tabindex", nuxtPicture)
          )
            return;
          const decorative =
            (nativeImage || standardNuxtImg) &&
            (role === "presentation" || role === "none") &&
            !maySetAttribute(node, (key) => key === "tabindex" || key.startsWith("aria-"));
          ctx.helpers.report(
            ctx,
            node,
            diagnostics.NUXT0009({
              why: "Images need alt text or an explicit empty alt for decorative images.",
              fix: decorative
                ? 'Add alt="" to mark the image as decorative.'
                : 'Describe meaningful images in alt. Add alt="" when the image is decorative or repeats a visible label.',
            }),
            {
              ruleId: "nuxt-image/require-alt",
              severity: decorative ? "warn" : "error",
              category: "images",
            },
          );
        },
      },
    };
  },
});

function isNuxtOgImageTemplate(ctx: RuleContext): boolean {
  const path = ctx.file.relativePath;
  if (
    !/(?:^|\/)components\/(?:OgImage|OgImageCommunity|og-image|OgImageTemplate)\/.+\.vue$/.test(
      path,
    ) ||
    path.endsWith(".browser.vue")
  )
    return false;

  const project = ctx.project;
  const root = ownerRoot(ctx);
  if (isOgImageDisabled(ctx, root)) return false;
  const owner = projectWorkspacePackages(project).find((item) => item.root === root);
  const nuxt =
    project.workspaceNuxt?.find((item) => item.root === root)?.nuxt ??
    ((project.runtimeGraphRoot ?? ".") === root ? project.nuxt : undefined);
  const ogImage = nuxt?.modules?.find((module) => module.name === "nuxt-og-image");
  const version = owner?.packages["nuxt-og-image"] ?? ogImage?.version;
  const seoVersion =
    owner?.packages["@nuxtjs/seo"] ??
    nuxt?.modules?.find((module) => module.name === "@nuxtjs/seo")?.version;
  if (/\.(?:satori|takumi)\.vue$/.test(path)) {
    return Boolean(
      ogImage ||
      version ||
      owner?.packages["@nuxtjs/seo"] ||
      nuxt?.modules?.some((module) => module.name === "@nuxtjs/seo"),
    );
  }
  if (version) return isWithin(version, "^5.0.0");
  return Boolean(seoVersion && isWithin(seoVersion, "^3.0.0"));
}

function isOgImageDisabled(ctx: RuleContext, root: string): boolean {
  const key = `nuxt-image:og-image-disabled:${root}`;
  const cached = ctx.cache.get<boolean>(key);
  if (cached !== undefined) return cached;
  const config = readNuxtConfigFile(ctx, join(ctx.project.root, root));
  const modules = config && readExportedNuxtOption(config.file, config.text, "modules");
  const inlineEnabled = readInlineOgImageEnabled(modules);
  const topLevelEnabled =
    config && readExportedNuxtOption(config.file, config.text, "ogImage", "enabled");
  const disabled = (inlineEnabled ?? literalValueOf(topLevelEnabled)) === false;
  ctx.cache.set(key, disabled);
  return disabled;
}

function readInlineOgImageEnabled(modules: Node | null | undefined): boolean | undefined {
  if (modules?.type !== "ArrayExpression") return undefined;
  for (const element of modules.elements) {
    const entry = unwrapExpression(element, TYPE_AND_PARENS);
    if (staticString(entry) === "nuxt-og-image") return undefined;
    if (entry?.type !== "ArrayExpression") continue;
    if (staticString(entry.elements[0], TYPE_AND_PARENS) !== "nuxt-og-image") continue;
    const options = unwrapExpression(entry.elements[1], TYPE_AND_PARENS);
    if (options?.type !== "ObjectExpression") return undefined;
    const property = options.properties.findLast((candidate) => {
      const name = propertyName(candidate, TYPE_AND_PARENS);
      return name === "enabled" || name === undefined;
    });
    if (property?.type !== "Property" || propertyName(property, TYPE_AND_PARENS) !== "enabled")
      return undefined;
    const enabled = literalValueOf(unwrapExpression(property.value, TYPE_AND_PARENS));
    return typeof enabled === "boolean" ? enabled : undefined;
  }
  return undefined;
}

function isWithin(version: string, range: string): boolean {
  return Boolean(validRange(version) && subset(version, range));
}

export const preferResponsiveDimensions = createRule({
  meta: {
    id: "nuxt-image/prefer-responsive-dimensions",
    title: "Provide image dimensions or sizes",
    examples: [
      {
        title: "Declare the image size",
        language: "vue",
        filename: "app/components/Avatar.vue",
        invalid: '<template>\n  <NuxtImg src="/images/avatar.jpg" alt="Maria" />\n</template>',
        valid:
          '<template>\n  <NuxtImg src="/images/avatar.jpg" alt="Maria" width="96" height="96" />\n</template>',
      },
    ],
    category: "images",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://image.nuxt.com/usage/nuxt-img#width-height",
    requires: { template: true, nuxt: true },
  },
  create(ctx) {
    return {
      template: {
        element(node) {
          if (!isNuxtImageTag(node.tag)) return;
          const hasSizing = ["width", "height", "sizes"].some(
            (name) =>
              ctx.helpers.hasVueAttribute(node, name) ||
              ctx.helpers.hasVueDirective(node, "bind", name),
          );
          if (hasSizing) return;
          ctx.helpers.report(
            ctx,
            node,
            diagnostics.NUXT0008({
              why: "Nuxt images should declare dimensions or responsive sizes.",
              fix: "Add width/height for fixed images or sizes for responsive images.",
            }),
            {
              ruleId: "nuxt-image/prefer-responsive-dimensions",
              severity: "warn",
              category: "images",
            },
          );
        },
      },
    };
  },
});

export const preferNuxtPictureForFormats = createRule({
  meta: {
    id: "nuxt-image/prefer-nuxtpicture-for-formats",
    title: "Use NuxtPicture for format negotiation",
    examples: [
      {
        title: "Negotiate formats with NuxtPicture",
        language: "vue",
        filename: "app/components/Cover.vue",
        invalid:
          '<template>\n  <NuxtImg src="/images/cover.jpg" alt="Cover" width="1200" height="630" format="avif" />\n</template>',
        valid:
          '<template>\n  <NuxtPicture src="/images/cover.jpg" alt="Cover" width="1200" height="630" format="avif,webp" />\n</template>',
      },
    ],
    category: "images",
    severity: "info",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://image.nuxt.com/usage/nuxt-picture#format",
    requires: { template: true, nuxt: true },
  },
  create(ctx) {
    return {
      template: {
        element(node) {
          if (!isNuxtImgTag(node.tag)) return;
          const format = ctx.helpers.getStaticVueAttributeValue(node, "format");
          if (!format || !/(webp|avif)/i.test(format) || isUnoptimizedRemoteImage(ctx, node))
            return;
          ctx.helpers.report(
            ctx,
            node,
            diagnostics.NUXT0007({
              why: `This <NuxtImg> serves only ${format}, with no fallback for browsers that cannot decode it.`,
              fix: 'Use <NuxtPicture format="avif,webp">, which adds a fallback <img>.',
            }),
            {
              ruleId: "nuxt-image/prefer-nuxtpicture-for-formats",
              severity: "info",
              category: "images",
            },
          );
        },
      },
    };
  },
});

const recommendedRules: DoctorRule[] = [requireImageAlt, preferResponsiveDimensions];
const rules: DoctorRule[] = [preferNuxtImg, ...recommendedRules, preferNuxtPictureForFormats];

export const nuxtImageRulePack = defineRulePack({
  name: "vite-doctor/nuxt-image",
  version: "0.0.0",
  activation: { nuxt: ">=4", packages: ["@nuxt/image"], modules: ["@nuxt/image"] },
  rules,
  presets: {
    recommended: recommendedRules.map((rule) => rule.meta.id),
    strict: rules.map((rule) => rule.meta.id),
  },
});
