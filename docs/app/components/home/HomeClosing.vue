<template>
  <section id="final-cta" class="section">
    <div class="frame">
      <div class="final-cta-inner">
        <div class="section-head final-cta-head">
          <h2>Leave the agent working. <em>Merge what it ships.</em></h2>
          <p>
            Paste one prompt into Claude Code, Cursor or Codex. Your agent runs Vite Doctor, fixes
            what applies, and reruns.
          </p>
        </div>
        <HomeQuickStart />
        <p class="next">Free, MIT, no install.</p>
        <p class="final-cta-ctas2">
          <NuxtLink class="btn-secondary" to="/cli" title="Get started page for manual install"
            >Get started</NuxtLink
          >
        </p>
      </div>
      <figure class="term final-cta-term">
        <pre class="final-cta-out"><span class="cmd">$ npx vite-doctor . --since main</span>

Detected: Nuxt 4.4.5 + Vue 3.5.34
<span class="dim">Project: ~/app
Runtime: project -&gt; nuxt nuxt@4.4.5
Runtime: nuxt -&gt; nitro nitropack@2.13.4
Runtime: nitro -&gt; h3 h3@1.15.11
Runtime: project -&gt; vue vue@3.5.34
Nuxt compatibility: 4 (config)
Evidence used: manifest missing, route graph missing, build manifest missing, 0 prerender routes, 0 server routes
Confidence mix: 0 proven, 0 probable, 0 source-only</span>

Summary
<span class="clean">  0 blockers, 0 errors, 0 warnings, 0 info</span>
<span class="dim">  0 safe fixes available</span></pre>
      </figure>
    </div>
  </section>
  <footer id="footer">
    <div class="frame">
      <span class="logo">Vite <b>Doctor</b></span>
      <nav aria-label="Footer">
        <NuxtLink to="/cli">Get started</NuxtLink><NuxtLink to="/vite">Rule Packs</NuxtLink
        ><NuxtLink to="/diagnostics">Diagnostics</NuxtLink><NuxtLink to="/cli">CLI</NuxtLink
        ><a href="https://github.com/words-with-agents/vite-doctor" target="_blank" rel="noopener"
          >GitHub</a
        ><a href="https://www.npmjs.com/package/vite-doctor" target="_blank" rel="noopener">npm</a>
      </nav>
      <a
        class="footer-license"
        href="https://github.com/words-with-agents/vite-doctor/blob/main/LICENSE"
        target="_blank"
        rel="noopener"
        >MIT License</a
      >
    </div>
  </footer>
</template>
