<script setup lang="ts">
const { items } = useCart();
if (import.meta.client) void import("../helpers/auditLazy");
</script>

<template>
  <CartSummary :count="items.length" />
</template>
