<script setup lang="ts">
import { DOCTOR_DOCS_URL } from "../../../../src/core/docs-url.js";
const { packCounts, ruleCount } = useRuntimeConfig().public;
</script>

<template>
  <section id="promise-strip" class="section">
    <svg width="0" height="0" class="absolute" aria-hidden="true">
      <symbol id="i-license" viewBox="0 0 24 24">
        <path d="M6.5 3h7.5l4 4v14H6.5z" />
        <path d="M14 3v4h4" />
        <path d="M9.5 12h5M9.5 15.5h5" />
      </symbol>
      <symbol id="i-run" viewBox="0 0 24 24">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M7 10l3 2.2L7 14.4M12.5 15h4.5" />
      </symbol>
      <symbol id="i-read" viewBox="0 0 24 24">
        <path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
        <circle cx="12" cy="12" r="2.6" />
      </symbol>
      <symbol id="i-agent" viewBox="0 0 24 24">
        <path d="M4 5h16v11H9.5L5 19.5V16H4z" />
        <path d="M8 9.5h8M8 12.5h5" />
      </symbol>
      <symbol id="i-beside" viewBox="0 0 24 24">
        <rect x="3" y="5" width="7.5" height="14" rx="1.5" />
        <rect x="13.5" y="5" width="7.5" height="14" rx="1.5" />
        <path d="M15.8 12l1.4 1.4 2-2.6" />
      </symbol>
    </svg>
    <div class="frame">
      <ul class="promise-strip-row">
        <li class="promise-strip-item">
          <svg class="ico" aria-hidden="true"><use href="#i-license" /></svg>
          <h3>Free and MIT</h3>
        </li>
        <li class="promise-strip-item">
          <svg class="ico" aria-hidden="true"><use href="#i-run" /></svg>
          <h3>No install, no config</h3>
        </li>
        <li class="promise-strip-item">
          <svg class="ico" aria-hidden="true"><use href="#i-read" /></svg>
          <h3>Read-only unless you pass the fix flag</h3>
        </li>
        <li class="promise-strip-item">
          <svg class="ico" aria-hidden="true"><use href="#i-agent" /></svg>
          <h3>Works in Claude Code, Cursor and Codex</h3>
        </li>
        <li class="promise-strip-item">
          <svg class="ico" aria-hidden="true"><use href="#i-beside" /></svg>
          <h3>Runs next to ESLint and also finds what ESLint misses</h3>
        </li>
      </ul>
    </div>
  </section>

  <section id="features" class="section">
    <div class="frame">
      <div class="section-head features-head">
        <h2>Stack checks built for agent loops</h2>
      </div>
      <div class="features-grid">
        <article class="card features-big">
          <div class="features-text">
            <h3>Agent report</h3>
            <p>
              Switches to <code>--format agent</code> in Claude Code, Cursor or Codex with fixes,
              docs and verify commands.
            </p>
          </div>
          <div class="term">
            <pre><span class="c">$ npx vite-doctor . --since main --format agent   (selected fields)</span>
<span class="j">{</span><span class="j">  <span class="m">"status":</span> "findings",</span><span class="j">  <span class="m">"summary":</span> { <span class="m">"blocker":</span> 0, <span class="m">"error":</span> 0, <span class="m">"warn":</span> <span class="w">2</span>, <span class="m">"info":</span> 0, <span class="m">"fixable":</span> 1 },</span><span class="j">  <span class="m">"groups":</span> [{</span><span class="j">    <span class="m">"code":</span> <span class="w">"NUXT0026"</span>,</span><span class="hl">    <span class="m">"docs":</span> "{{ DOCTOR_DOCS_URL }}/diagnostics/NUXT0026",</span><span class="hl">    <span class="m">"remediation":</span> "Replace with await useFetch(...) or await useAsyncData(key, () =&gt; $fetch(...)).",</span><span class="j">    <span class="m">"diagnostics":</span> [{</span><span class="j">      <span class="m">"location":</span> { <span class="m">"path":</span> "app/pages/[chain]/drops/featured.vue", <span class="m">"line":</span> 4 }</span><span class="j">    }]</span><span class="j">  }]</span><span class="j">}</span></pre>
          </div>
        </article>
        <article class="card features-small">
          <h3>Rule Packs</h3>
          <p>Every code links to a fix and docs.</p>
          <div class="term">
            <pre>vite-doctor/nuxt    <b>{{ String(packCounts.nuxt).padStart(3) }}</b> <span class="m">rules</span>
vite-doctor/vue     <b>{{ String(packCounts.vue).padStart(3) }}</b> <span class="m">rules</span>
vite-doctor/vite    <b>{{ String(packCounts.vite).padStart(3) }}</b> <span class="m">rules</span>
<span class="fade">vite-doctor/nitro   {{ String(packCounts.nitro).padStart(3) }} rules</span>
<span class="c">                    ---</span>
total               <b>{{ ruleCount }}</b> <span class="m">rules</span></pre>
          </div>
        </article>
        <article class="card features-small">
          <h3>Framework detection</h3>
          <p>
            Resolves installed <code>nuxt</code>, <code>nitropack</code> and <code>h3</code>
            versions with no config file.
          </p>
          <div class="term">
            <pre>Detected: Nuxt 4.4.5 + Vue 3.5.34
<span class="c">Runtime:</span> project -> nuxt nuxt@4.4.5
<span class="c">Runtime:</span> nuxt -> nitro nitropack@2.13.4
<span class="c">Runtime:</span> nitro -> h3 h3@1.15.11
<span class="c">Runtime:</span> project -> vue vue@3.5.34</pre>
          </div>
        </article>
        <article class="card features-small">
          <h3>Findings tied to the diff</h3>
          <p>
            Scope runs with <code>--since origin/main</code> or <code>--changed</code>, including
            findings with changed supporting evidence.
          </p>
          <div class="term">
            <pre><span class="c">$ npx vite-doctor . --since main</span>
0 blockers, 0 errors, <span class="w">2 warnings</span>, 0 info
Codes: <span class="w">NUXT0026</span> ×1, <span class="w">NUXT0050</span> ×1</pre>
          </div>
        </article>
        <article class="card features-small">
          <h3>CI gate</h3>
          <p>
            Fail CI with <code>vite-doctor . --max-warnings 0</code>, output JSON or SARIF, or run
            <code>nuxt doctor</code> and the <code>doctor()</code> Vite plugin.
          </p>
          <div class="term">
            <pre><span class="c">$ npx vite-doctor . --since main --max-warnings 0</span>
0 blockers, 0 errors, <span class="w">2 warnings</span>, 0 info
<span class="e">Process exited with code 1</span></pre>
          </div>
        </article>
      </div>
    </div>
  </section>
</template>
