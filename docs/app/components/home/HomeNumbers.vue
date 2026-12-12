<script setup lang="ts">
defineProps<{ downloads?: { week: number[]; month: number[] } | null }>();
const { nuxtRuleCount } = useRuntimeConfig().public;
const periods = { week: 7, month: 30 };

function points(totals: number[]) {
  const max = Math.max(...totals, 1);
  return totals
    .map((value, i) => `${(312 * i) / (totals.length - 1)},${126 - (120 * value) / max}`)
    .join(" ");
}
</script>
<template>
  <section id="numbers" class="section">
    <div class="frame">
      <div class="section-head"><h2>Measured on npm and 38 real Nuxt projects</h2></div>
      <div class="numbers-row">
        <div v-for="(days, period) in periods" :key="period" class="numbers-cell">
          <svg
            v-if="downloads"
            class="npm-history"
            role="img"
            viewBox="0 0 312 132"
            preserveAspectRatio="none"
          >
            <title>Rolling {{ days }}-day downloads of vite-doctor on npm over the past year</title>
            <defs>
              <linearGradient :id="'area-' + period" x2="0" y2="1">
                <stop stop-color="currentColor" stop-opacity=".28" />
                <stop offset="1" stop-color="currentColor" stop-opacity=".015" />
              </linearGradient>
            </defs>
            <polygon
              :points="'0,132 ' + points(downloads[period]) + ' 312,132'"
              :fill="'url(#area-' + period + ')'"
            />
            <polyline
              :points="points(downloads[period])"
              stroke="currentColor"
              fill="none"
              stroke-opacity=".62"
              stroke-width="1.5"
              stroke-linejoin="round"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <div class="numbers-n">
            <span :data-live="'npm.' + period">{{
              downloads?.[period].at(-1)?.toLocaleString("en-US") ?? "—"
            }}</span>
          </div>
          <p>npm downloads, last {{ days }} days</p>
        </div>
        <div class="numbers-cell">
          <div class="numbers-n"><span data-live="rules.nuxt">{{ nuxtRuleCount }}</span></div>
          <p>rules available for Nuxt projects</p>
        </div>
        <div class="numbers-cell">
          <div class="numbers-n">13<span class="numbers-unit"> s</span></div>
          <p>median scan across 38 real Nuxt projects</p>
        </div>
      </div>
    </div>
  </section>
</template>
