<script setup lang="ts">
import {
  useIntersectionObserver,
  usePreferredReducedMotion,
  useRafFn,
  useResizeObserver,
} from "@vueuse/core";
import { computed, h, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import type { VNodeChild } from "vue";
import { createMonitorStage } from "../../utils/monitor-stage";
import type { MonitorStage } from "../../utils/monitor-stage";
import { MONITOR_LINES } from "../../utils/monitor-timeline";
import type { MonitorLine } from "../../utils/monitor-timeline";

const page = useTemplateRef<HTMLElement>("page");
const canvas = useTemplateRef<HTMLCanvasElement>("canvas");
const demo = useTemplateRef<HTMLElement>("demo");
const roll = useTemplateRef<HTMLElement>("roll");

const motion = usePreferredReducedMotion();
const reduced = computed(() => motion.value === "reduce");
const visible = ref(false);
const paused = ref(false);
let stage: MonitorStage | undefined;
let elapsed = 0;

function togglePlayback() {
  paused.value = !paused.value;
}

// Text children stay exact (the lines are white-space: pre), so the lines are built with h() instead of a template.
function renderLine(line: MonitorLine) {
  const children: VNodeChild[] = [line.text];
  if (line.typed)
    children.push(h("span", { class: "typed" }, line.typed.text), h("span", { class: "cur" }));
  if (line.dim) children.push(h("span", { class: "dim" }, line.dim));
  for (const part of line.parts ?? [])
    children.push(part.cls ? h("span", { class: part.cls }, part.text) : part.text);
  line.tokens?.forEach((token, i, all) =>
    children.push(
      h("span", { class: ["tok", token.sev] }, [
        `${token.code} ×`,
        h("span", { class: "n" }, String(token.total)),
        i < all.length - 1 ? ", " : "",
      ]),
    ),
  );
  return h("div", { class: ["l", line.cls] }, children);
}
const MonitorLines = () => MONITOR_LINES.map(renderLine);

const loop = useRafFn(
  ({ delta }) => {
    elapsed += delta;
    stage?.frame(elapsed, false);
  },
  { immediate: false },
);

function sync() {
  if (!stage) return;
  if (reduced.value) {
    loop.pause();
    stage.frame(0, true);
  } else if (!paused.value && visible.value) loop.resume();
  else loop.pause();
}

function measure() {
  stage?.resize();
  stage?.frame(elapsed, reduced.value);
}

onMounted(() => {
  if (!page.value || !canvas.value || !demo.value || !roll.value) return;
  stage = createMonitorStage({
    page: page.value,
    canvas: canvas.value,
    demo: demo.value,
    roll: roll.value,
  });
  measure();
  sync();
  void document.fonts.ready.then(measure);
});
onBeforeUnmount(() => {
  loop.pause();
  stage = undefined;
});

useResizeObserver(page, measure);
useIntersectionObserver(page, ([entry]) => {
  visible.value = entry?.isIntersecting ?? false;
  sync();
});
watch([reduced, paused], sync);
</script>

<template>
  <div id="v-hero-build" class="hero-stage">
    <div ref="page" class="page">
      <canvas ref="canvas" class="bg" aria-hidden="true" />
      <div class="glow" />
      <div ref="demo" class="demo" aria-hidden="true">
        <div ref="roll" class="roll"><MonitorLines /></div>
      </div>
      <slot :paused="paused" :reduced="reduced" :toggle-playback="togglePlayback" />
    </div>
  </div>
</template>
