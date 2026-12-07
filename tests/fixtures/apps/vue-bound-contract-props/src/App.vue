<script setup lang="ts">
import Flow from "./components/Flow.vue";
import FlowShell from "./components/FlowShell.vue";
import ProfileCard from "./components/ProfileCard.vue";
import Wizard from "./components/Wizard.vue";
import { flow } from "./flows/registry";
import { steps } from "./flows/steps";
</script>

<template>
  <Wizard :steps="steps" :state="{}" />
  <ProfileCard step-name="profile" />
  <Flow />
  <FlowShell :flow="flow" />
</template>
