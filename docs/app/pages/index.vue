<script setup lang="ts">
import { DOCTOR_DOCS_URL } from "../../../src/core/docs-url.js";
import { homeDescription, homeTitle } from "../utils/home-copy";

definePageMeta({ header: false, footer: false, layout: false });

const image = `${DOCTOR_DOCS_URL}/og/doctor-home.png?v=stethoscope`;
const imageAlt =
  "Vite Doctor: stop telling your agent which API your stack uses. A terminal reports 348 diagnostics and a heartbeat monitor settles to zero.";

useSeoMeta({
  themeColor: "#14141c",
  applicationName: "Vite Doctor",
  title: homeTitle,
  description: homeDescription,
  ogTitle: homeTitle,
  ogDescription: homeDescription,
  ogSiteName: "Vite Doctor",
  ogType: "website",
  ogUrl: `${DOCTOR_DOCS_URL}/`,
  ogImage: {
    url: image,
    width: 1200,
    height: 630,
    type: "image/png",
    alt: imageAlt,
  },
  twitterCard: "summary_large_image",
  twitterTitle: homeTitle,
  twitterDescription: homeDescription,
  twitterImage: image,
  twitterImageAlt: imageAlt,
});

useHead({
  titleTemplate: "%s",
  link: [{ rel: "canonical", href: `${DOCTOR_DOCS_URL}/` }],
});

const { data: downloads } = useFetch("/api/downloads", { server: false });
</script>

<template>
  <main class="lp">
    <HomeMonitor v-slot="{ paused, reduced, togglePlayback }">
      <div class="frame">
        <HomeNav />
        <section id="hero">
          <div class="hero">
            <div class="copy">
              <h1>Stop telling your agent which API <em>your stack</em> uses.</h1>
              <p class="sub">
                Paste the prompt into Claude Code, Cursor or Codex. Your agent runs Vite Doctor to
                find and fix issues like duplicate requests in Nuxt.
              </p>
              <HomeQuickStart />
            </div>
            <div class="term"></div>
          </div>
          <div class="trust">
            <p id="trust-line">
              <template v-if="downloads"
                ><span data-live="npm.week">{{
                  downloads.week.at(-1)?.toLocaleString("en-US")
                }}</span>
                npm downloads in the last 7 days.</template
              >
              <a v-else href="https://www.npmjs.com/package/vite-doctor">View vite-doctor on npm</a>
            </p>
            <button v-if="!reduced" type="button" class="monitor-playback" @click="togglePlayback">
              {{ paused ? "Resume build monitor" : "Pause build monitor" }}
            </button>
          </div>
        </section>
      </div>
    </HomeMonitor>
    <HomeExamples />
    <HomeFeatures />
    <HomeShowcase />
    <HomeNumbers :downloads="downloads" />
    <HomeComparison />
    <HomeFaq />
    <HomeClosing />
  </main>
</template>

<style src="../assets/css/landing.css"></style>
