<script setup lang="ts">
const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);
</script>

<template>
  <span v-for="formatPrice of [String]">{{ money(100, "EUR") }}</span>
</template>
