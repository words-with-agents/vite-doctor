<script setup lang="ts">
const { items } = useCart();
</script>

<template>
  <CartSummary :count="items.length" />
</template>
