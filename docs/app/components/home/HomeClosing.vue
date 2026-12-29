<template>
  <section id="final-cta" class="section">
    <div class="frame">
      <div class="final-cta-inner">
        <div class="section-head final-cta-head">
          <h2>Check <em>your project</em>.</h2>
          <p>Paste the prompt into your coding agent, or run the command from your project root.</p>
        </div>
        <HomeQuickStart />
        <p class="next">Free and open source under the MIT license.</p>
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
      <AppHeaderLogo class="logo" />
      <nav aria-label="Footer">
        <NuxtLink to="/cli">CLI guide</NuxtLink><NuxtLink to="/vite">Vite guide</NuxtLink
        ><NuxtLink to="/diagnostics">Diagnostics</NuxtLink
        ><NuxtLink to="/cli/commands">Commands</NuxtLink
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
