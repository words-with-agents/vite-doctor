<template>
  <section id="faq" class="section">
    <div class="frame">
      <div class="faq-grid">
        <div class="faq-cell faq-headcell">
          <div class="section-head"><h2>Questions before you run it</h2></div>
        </div>
        <article class="faq-cell">
          <h3 class="faq-q">Doesn't Nuxt do this already?</h3>
          <p class="faq-a">
            <strong>Only for templates.</strong> Keep Nuxt's built-in checks on, since they're
            official, but they miss composables, SSR hydration, server routes and SPA links,
            including all four bugs above.
          </p>
        </article>
        <article class="faq-cell">
          <h3 class="faq-q">I already use ESLint. Why run both?</h3>
          <p class="faq-a">
            <strong>Keep ESLint.</strong> Vite Doctor runs next to it and also finds what ESLint
            misses. It resolves <code>nuxt</code>, <code>nitropack</code> and <code>h3</code> across
            your whole project instead of one file at a time. Basic Vue rules overlap slightly.
          </p>
        </article>
        <article class="faq-cell">
          <h3 class="faq-q">Claude and Codex handle Vue and Nuxt fine. Do I need this?</h3>
          <p class="faq-a">
            <strong>Most bad diffs compile and look right in review.</strong> All four bugs above
            came from public Nuxt apps written with agents. Run one scan and judge the findings
            yourself.
          </p>
        </article>
        <article class="faq-cell">
          <h3 class="faq-q">Will it change my code?</h3>
          <p class="faq-a">
            <strong>No, not on its own.</strong> <code>vite-doctor .</code> only reads source and
            config files, never installs anything, and only loads <code>doctor.config.ts</code> with
            <code>--config</code>. It edits files only with the fix flag, or when your agent runs
            the prompt.
          </p>
        </article>
        <article class="faq-cell">
          <h3 class="faq-q">What doesn't Vite Doctor cover?</h3>
          <p class="faq-a">
            <strong>No Rule Packs for React, Svelte or Angular.</strong> It reads source and config
            files only, never runs your app or hits a live server, and doesn't replace tests or
            human review.
          </p>
        </article>
      </div>
    </div>
  </section>
</template>
