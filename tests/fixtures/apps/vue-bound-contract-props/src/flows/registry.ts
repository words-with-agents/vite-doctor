import { defineAsyncComponent, h, markRaw } from "vue";
import type { Panel, StepInit } from "./types";

const PinStep = defineAsyncComponent(() => import("../components/PinStep.vue"));
const PanelBody = defineAsyncComponent(() => import("../components/PanelBody.vue"));

export const pinStep: StepInit = async () => ({
  name: "pin",
  main: markRaw((props) => h(PinStep, { ...props, length: 4 })),
});

export const panel: Panel = { name: "panel", main: markRaw(PanelBody) };
