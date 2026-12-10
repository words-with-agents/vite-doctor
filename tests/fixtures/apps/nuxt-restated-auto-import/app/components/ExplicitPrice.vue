<script setup lang="ts">
import { formatPrice } from "~/other/price";

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);
</script>

<template>
  <span>{{ formatPrice(1) }} {{ money(1, "EUR") }}</span>
</template>
