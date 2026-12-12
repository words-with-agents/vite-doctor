<script setup lang="ts">
import { homeDescription, homeTitle } from "../utils/home-copy";

definePageMeta({ header: false, footer: false, layout: false });

const image = "https://vite-doctor.onmax.me/og/doctor-home.png?v=monitor";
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
  ogUrl: "https://vite-doctor.onmax.me/",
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
  link: [{ rel: "canonical", href: "https://vite-doctor.onmax.me/" }],
});

const { data: downloads } = useFetch("/api/downloads", { server: false });
</script>

<template>
  <main class="lp">
    <HomeMonitor>
      <div class="frame">
        <HomeNav />
        <section id="hero">
          <div class="hero">
            <div class="copy">
              <h1>Stop telling your agent which API <em>your stack</em> uses.</h1>
              <p class="sub">
                Paste one prompt into Claude Code, Cursor or Codex. Your agent checks your Vite, Vue
                or Nuxt repo, fixes what it finds, and reruns.
              </p>
              <HomeQuickStart />
              <p class="next">
                Free and MIT. Terminal is read-only. The prompt asks your agent to edit.
              </p>
              <p class="ctas2"><NuxtLink class="btn-secondary" to="/cli">Get started</NuxtLink></p>
            </div>
            <div class="term"></div>
          </div>
          <p id="trust-line" class="trust">
            <template v-if="downloads"
              ><span data-live="npm.week">{{
                downloads.week.at(-1)?.toLocaleString("en-US")
              }}</span>
              npm downloads in the last 7 days.</template
            >
            <a v-else href="https://www.npmjs.com/package/vite-doctor">View vite-doctor on npm</a>
          </p>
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
