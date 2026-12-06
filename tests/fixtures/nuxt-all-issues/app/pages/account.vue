<template>
  <form><button>Toast</button></form>
</template>

<script setup lang="ts">
const content = queryContent("/docs");
const toast = useToast();
toast.add({ title: "Saved" });

console.log(content);
</script>
