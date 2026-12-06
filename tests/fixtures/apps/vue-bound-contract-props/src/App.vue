<script setup lang="ts">
import ProfileCard from "./components/ProfileCard.vue";
import Wizard from "./components/Wizard.vue";
import { steps } from "./flows/steps";
</script>

<template>
  <Wizard :steps="steps" :state="{}" />
  <ProfileCard step-name="profile" />
</template>
