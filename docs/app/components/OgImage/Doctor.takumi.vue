<script setup lang="ts">
const { title, description } = defineProps<{ title: string; description?: string }>();
const intro = description?.replaceAll("`", "").split(/(?<=\.)\s/, 1)[0];
const summary =
  intro && intro.length > 150 ? intro.slice(0, 150).replace(/\s+\S*$/, "") + "…" : intro;
</script>

<template>
  <div class="card flex h-full w-full flex-col">
    <div class="brand flex items-center font-semibold">
      <img src="/doctor-icon.svg" alt="" width="46" height="46" class="mr-3" />
      Vite <span class="accent ml-2">Doctor</span>
      <svg class="ml-auto" width="300" height="72" viewBox="0 0 300 72" fill="none">
        <path
          d="M0 40H96L108 29L120 40H140L150 62L164 5L178 51L190 40H213Q229 13 245 40H294"
          stroke="#47bfff"
          stroke-width="3"
          stroke-linejoin="round"
        />
        <circle cx="294" cy="40" r="5" fill="#47bfff" />
      </svg>
    </div>
    <div class="flex flex-1 flex-col justify-center">
      <h1 class="title m-0 font-bold wrap-break-word">{{ title }}</h1>
      <p v-if="summary" class="summary m-0 mt-6">
        {{ summary }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.card {
  padding: 60px 72px;
  background-color: #14141c;
  color: #f0f0f4;
}
.brand {
  font-size: 34px;
}
.accent {
  color: #47bfff;
}
.title {
  font-size: 54px;
  line-height: 1.12;
}
.summary {
  font-size: 30px;
  line-height: 1.4;
  color: #a3a3b2;
}
</style>
