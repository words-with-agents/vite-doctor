<script setup lang="ts">
defineProps<{ count: number }>();
const { total } = useCart();
</script>

<template>
  <p>{{ count }} items, {{ formatPrice(total) }}</p>
</template>
