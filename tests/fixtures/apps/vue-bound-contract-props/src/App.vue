<script setup lang="ts">
import Wizard from "@/components/Wizard.vue";
import { steps } from "@/flows/steps";
</script>

<template>
  <Wizard :steps="steps" :state="{}" />
</template>
