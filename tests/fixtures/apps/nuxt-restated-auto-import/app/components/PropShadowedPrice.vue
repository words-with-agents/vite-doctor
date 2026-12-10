<script setup lang="ts">
defineProps<{ formatPrice: (cents: number, currency: string) => string }>();

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);
</script>

<template>
  <span>{{ money(100, "EUR") }}</span>
</template>
