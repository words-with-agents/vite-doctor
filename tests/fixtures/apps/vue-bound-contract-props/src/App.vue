<script setup lang="ts">
import { onMounted, ref } from "vue";
import Flow from "./components/Flow.vue";
import FlowShell from "./components/FlowShell.vue";
import ProfileCard from "./components/ProfileCard.vue";
import Wizard from "./components/Wizard.vue";
import { flow, loadFlow } from "./flows/registry";
import { steps } from "./flows/steps";

const flowReady = ref(false);
onMounted(async () => {
  await loadFlow();
  flowReady.value = true;
});
</script>

<template>
  <Wizard :steps="steps" :state="{}" />
  <ProfileCard step-name="profile" />
  <Flow />
  <FlowShell v-if="flowReady" :flow="flow" />
</template>
