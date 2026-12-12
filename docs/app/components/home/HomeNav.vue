<script setup lang="ts">
import { onClickOutside, onKeyStroke, useTimeoutFn } from "@vueuse/core";
import { groups } from "../../utils/guides";

const menu = useTemplateRef<HTMLDetailsElement>("menu");
const show = useTimeoutFn(
  () => {
    if (menu.value) menu.value.open = true;
  },
  180,
  { immediate: false },
);
const hide = useTimeoutFn(closeMenu, 220, { immediate: false });
function cancelHover() {
  show.stop();
  hide.stop();
}
function enter(event: PointerEvent) {
  cancelHover();
  if (event.pointerType === "mouse" && !menu.value?.open) show.start();
}
function leave() {
  cancelHover();
  if (!menu.value?.matches(":focus-within")) hide.start();
}
function focusOut(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && !menu.value?.contains(event.relatedTarget))
    closeMenu();
}
function closeMenu() {
  cancelHover();
  if (menu.value) menu.value.open = false;
}
onClickOutside(menu, closeMenu);
onKeyStroke("Escape", () => {
  if (!menu.value?.open) return;
  closeMenu();
  menu.value.querySelector("summary")?.focus();
});
</script>

<template>
  <header id="nav">
    <nav class="nav" aria-label="Main">
      <span class="logo">Vite <b>Doctor</b></span>
      <a href="#how-it-works">How it works</a>
      <a href="#faq">FAQ</a>
      <details
        ref="menu"
        class="docs-menu"
        @pointerenter="enter"
        @pointerleave="leave"
        @pointerdown="cancelHover"
        @focusout="focusOut"
      >
        <summary>Docs <UIcon mode="svg" name="i-lucide-chevron-down" /></summary>
        <div class="docs-pop">
          <div class="pop-entry">
            <NuxtLink to="/cli"
              ><UIcon mode="svg" name="i-lucide-terminal" /><span
                >Quick start<small>Run your first check</small></span
              ></NuxtLink
            >
            <NuxtLink to="/diagnostics"
              ><UIcon mode="svg" name="i-lucide-activity" /><span
                >Diagnostics<small>Look up a code or fix</small></span
              ></NuxtLink
            >
          </div>
          <div v-for="group in groups.slice(1)" :key="group.title" class="guide-group">
            <h3>{{ group.title }}</h3>
            <NuxtLink v-for="guide in group.guides" :key="guide.pack" :to="guide.path">
              <UIcon mode="svg" :name="guide.icon" />{{ guide.label }}
            </NuxtLink>
          </div>
        </div>
      </details>
      <NuxtLink class="nav-directory" to="/diagnostics">Diagnostics</NuxtLink>
      <AppSearchButton />
      <HomeCopyCommand />
    </nav>
  </header>
</template>
