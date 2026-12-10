<script setup lang="ts">
const props = defineProps<{ cents: number }>();

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);

const half = (value: number) => value * 2;
</script>

<template>
  <span>{{ money(props.cents, "EUR") }} {{ half(1) }}</span>
</template>
