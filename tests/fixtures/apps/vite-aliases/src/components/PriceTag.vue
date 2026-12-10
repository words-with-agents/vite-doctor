<script setup lang="ts">
import { formatPrice } from "~/format";

const props = defineProps<{ cents: number }>();
</script>

<template>
  <span>{{ formatPrice(props.cents) }}</span>
</template>
