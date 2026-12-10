import type { Component } from "vue";

export type Step = { name: string; main: Component };
export type Panel = { name: string; main: Component };
export type StepInit = () => Promise<Step>;
export type Flow = { steps: Step[] };
