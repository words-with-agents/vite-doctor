import type { SFCDescriptor } from "@vue/compiler-sfc";
import type { TemplateElementNode } from "../../../../../core/index.js";
import type { Node } from "../../../../../core/ast.js";
import { createRule } from "../shared.js";
import { diagnostics } from "../../../diagnostics.js";
import {
  isDeclared,
  readDeclarations,
  type ComponentDeclarations,
  type EmitsForm,
} from "./declarations.js";
import { domTree, emitCandidates, pathIsClear, singleNativeRoot } from "./dom-events.js";
import type { EmitCall } from "./handler.js";

const RULE_ID = "vue/attrs/require-explicit-emits";

export const requireExplicitEmits = createRule({
  meta: {
    id: RULE_ID,
    title: "Declare emitted events that collide with native listeners",
    description:
      "Reports a template `$emit` of an undeclared event that runs in a handler for the native event of the same name, when that native event provably reaches the component's single native root element, where a parent's listener falls through.",
    why: "Vue 3 treats a parent's `v-on` listener as a fallthrough attribute unless the child declares the event in `defineEmits` or `emits`. A parent that listens with `@click` then has its handler bound on the child's root element as a native listener too, so `$emit('click', id)` from a click handler calls that handler twice: once with `id` and once with the `MouseEvent`. Doctor reports only when it can prove that path: the `$emit` runs in a `v-on` handler for the native event of the same name, the event name is a string literal, nothing declares it in the `defineEmits`, `emits`, `defineModel()` or `on<Event>` props Vue ends up with after merging `<script setup>` into the normal script, `inheritAttrs` stays on, and the template has a single native root. For a bubbling event, every element from the handler up to the root must be free of `.stop`, template refs, custom directives, object or dynamic listeners, and handlers that could reach the event object. A non-bubbling event such as `focus` counts only on the root itself. Components with declarations it cannot read, mixins, a shadowed `$emit`, multi-root templates and component roots are skipped.",
    recommendedReplacement:
      "Declare the event in `defineEmits` (or the `emits` option) so a parent's listener only receives the emitted event, or emit an event whose name is not a native DOM event when a parent should keep its native listener. Doctor skips once-only emitters (such as `@click.once`) because declaring their event would remove a parent's native callback on later clicks.",
    examples: [
      {
        title: "Declare the emitted click event",
        language: "vue",
        invalid:
          '<script setup lang="ts">\ndefineProps<{ id: string }>()\n</script>\n\n<template>\n  <button type="button" @click="$emit(\'click\', id)">Open</button>\n</template>',
        valid:
          '<script setup lang="ts">\ndefineProps<{ id: string }>()\nconst emit = defineEmits<{ click: [id: string] }>()\n</script>\n\n<template>\n  <button type="button" @click="emit(\'click\', id)">Open</button>\n</template>',
      },
    ],
    category: "attrs",
    severity: "warn",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://eslint.vuejs.org/rules/require-explicit-emits.html",
    requires: { template: true, vue: true },
    frameworkVersions: { vue: ">=3.0.0" },
  },
  create(ctx) {
    if (!ctx.file.isVueSfc || !ctx.file.text.includes("$emit")) return;
    return {
      template: {
        root(node) {
          const root = singleNativeRoot(node);
          if (!root) return;
          const dom = domTree(root);
          const candidates = emitCandidates(dom, root);
          if (candidates.length === 0) return;
          const declarations = readDeclarations(
            ctx.file.sfc?.getScriptAst("merged") ?? ctx.file.scriptAst ?? null,
            // Boundary: the SFC handle types its descriptor `unknown`; it is the compiler-sfc descriptor.
            ctx.file.sfc?.descriptor as SFCDescriptor | undefined,
            ctx.file.text,
          );
          if (!declarations || declarations.shadowsEmit) return;
          const reported = new Set<string>();
          for (const { emit, element, event } of candidates) {
            if (reported.has(event) || isDeclared(emit.name, declarations)) continue;
            if (!pathIsClear(element, root, event, dom.parents)) continue;
            reported.add(event);
            ctx.report(
              diagnostics.VUE0047({
                why: whyFor(emit, event, element, root),
                fix: fixFor(emit, event, root, declarations, ctx.file.text),
              }),
              {
                ruleId: RULE_ID,
                severity: "warn",
                category: "attrs",
                file: ctx.file.path,
                range: ctx.range(emit.start, emit.end),
                fix: suggestionFor(emit, declarations, ctx.file.text),
              },
            );
          }
        },
      },
    };
  },
});

function whyFor(
  emit: EmitCall,
  event: string,
  element: TemplateElementNode,
  root: TemplateElementNode,
): string {
  const where =
    element === root
      ? `the root <${root.tag}>`
      : `<${element.tag}>, and nothing between it and the root <${root.tag}> stops the native ${event} from bubbling there`;
  return `$emit('${emit.name}') runs in a @${event} handler on ${where}. "${emit.name}" is not declared in defineEmits or emits, so Vue treats a parent's @${event} listener as a fallthrough attribute and also binds it as a native ${event} listener on the root <${root.tag}>. A parent that listens with @${event} gets its handler called twice: once by this $emit with its payload, and once by the native ${event} listener with the DOM event object.`;
}

function fixFor(
  emit: EmitCall,
  event: string,
  root: TemplateElementNode,
  declarations: ComponentDeclarations,
  source: string,
): string {
  const rename = `If the parent should keep a native ${event} listener on <${root.tag}>, emit an event whose name is not a native DOM event instead.`;
  return `${declareGuidance(emit.name, declarations, source)} The parent's @${event} then only receives the emitted event. ${rename}`;
}

function declareGuidance(name: string, declarations: ComponentDeclarations, source: string) {
  const quoted = `'${name}'`;
  const form = declarations.emits.kind === "known" ? declarations.emits.form : undefined;
  switch (form?.style) {
    case "array": {
      if (!form.array) return `Replace \`defineEmits()\` with \`defineEmits([${quoted}])\`.`;
      // A hole would have made the emits unknown, so every element is a node.
      const elements = form.array.elements.filter((element) => element !== null);
      const quote = quoteOf(elements.at(-1), source);
      const list = `[${[...elements.map((element) => source.slice(element.start, element.end)), `${quote}${name}${quote}`].join(", ")}]`;
      return form.source === "defineEmits"
        ? `Add it to defineEmits: \`defineEmits(${list})\`.`
        : `Add it to the emits option: \`emits: ${list}\`.`;
    }
    case "object":
      return `Add \`${objectKey(name)}: null\` to the ${form.source === "defineEmits" ? "defineEmits" : "emits"} object.`;
    case "properties":
      return `Add the property \`${objectKey(name)}: [...args: any[]]\` to ${form.target}, with the payload types in the tuple.`;
    case "call-signatures":
      return `Add the call signature \`(${form.param}: ${quoted}, ...args: any[]): void\` to ${form.target}, with the payload types after the event name.`;
    case "function":
      return `Add ${quoted} to the event type of the defineEmits function type: \`${functionTypeWith(form, name, source)}\`.`;
    case "models":
      return `Add \`defineEmits([${quoted}])\` to <script setup>. Vue merges it with the defineModel() update events.`;
  }
  if (declarations.hasOptionsObject && !declarations.hasScriptSetup)
    return `Add \`emits: [${quoted}]\` to the component options.`;
  if (declarations.hasScriptSetup)
    return `Declare it in <script setup>: \`defineEmits([${quoted}])\`.`;
  return `Declare it in a <script setup> block: \`defineEmits([${quoted}])\`.`;
}

function functionTypeWith(
  form: Extract<EmitsForm, { style: "function" }>,
  name: string,
  source: string,
): string {
  const { type, eventType } = form;
  return `${source.slice(type.start, eventType.end)} | '${name}'${source.slice(eventType.end, type.end)}`;
}

function suggestionFor(emit: EmitCall, declarations: ComponentDeclarations, source: string) {
  const emits = declarations.emits;
  const form = emits.kind === "known" ? emits.form : undefined;
  if (form?.style !== "array" || form.source !== "defineEmits" || !form.array) return null;
  const last = form.array.elements.filter((element) => element !== null).at(-1);
  const quote = quoteOf(last, source);
  const literal = `${quote}${emit.name}${quote}`;
  const at = last ? last.end : form.array.start + 1;
  return {
    kind: "suggestion" as const,
    message: `Declare "${emit.name}" in defineEmits.`,
    edits: [{ range: { start: at, end: at }, text: last ? `, ${literal}` : literal }],
  };
}

function quoteOf(node: Node | undefined, source: string): string {
  return node && source[node.start] === '"' ? '"' : "'";
}

function objectKey(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : `'${name}'`;
}
