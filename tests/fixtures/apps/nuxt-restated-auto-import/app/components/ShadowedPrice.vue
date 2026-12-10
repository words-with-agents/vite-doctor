<script setup lang="ts">
const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);

const render = (formatPrice: (cents: number, currency: string) => string) =>
  money(100, "EUR") + formatPrice(1, "EUR");
</script>

<template>
  <span>{{ render(money) }}</span>
</template>
