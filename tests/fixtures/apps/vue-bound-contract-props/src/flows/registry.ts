import { defineAsyncComponent, h, markRaw } from "vue";
import type { Flow, Panel, StepInit } from "./types";

const PinStep = defineAsyncComponent(() => import("../components/PinStep.vue"));
const SummaryStep = defineAsyncComponent(() => import("../components/SummaryStep.vue"));
const PanelBody = defineAsyncComponent(() => import("../components/PanelBody.vue"));

export const pinStep: StepInit = async () => ({
  name: "pin",
  main: markRaw((props) => h(PinStep, { ...props, length: 4 })),
});

export const panel: Panel = { name: "panel", main: markRaw(PanelBody) };

export const summaryStep: StepInit = async () => ({
  name: "summary",
  main: markRaw(SummaryStep),
});

export const flow: Flow = { steps: [] };
export const loadFlow = async () => flow.steps.push(await summaryStep());
