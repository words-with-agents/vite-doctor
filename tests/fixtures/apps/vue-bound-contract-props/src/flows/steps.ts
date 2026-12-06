import { defineAsyncComponent } from "vue";

export const steps = [
  { name: "amount", main: defineAsyncComponent(() => import("../components/AmountStep.vue")) },
  { name: "confirm", main: defineAsyncComponent(() => import("../components/ConfirmStep.vue")) },
];
