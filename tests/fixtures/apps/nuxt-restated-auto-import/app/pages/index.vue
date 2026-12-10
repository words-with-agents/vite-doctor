<script setup lang="ts">
const label = formatPrice(1999, "EUR");
</script>

<template>
  <PriceTag :cents="1999" />
  <p>{{ label }}</p>
</template>
