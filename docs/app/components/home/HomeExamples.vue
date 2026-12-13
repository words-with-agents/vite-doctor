<template>
  <section id="problem" class="section">
    <div class="frame">
      <div class="problem-grid">
        <div class="section-head problem-head">
          <h2>You wrote the rule. <em>Your agent ignored it.</em></h2>
          <p>Now you’re asking for <code>useClipboard()</code> again in code review.</p>
        </div>
        <div class="problem-stage">
          <figure
            class="term problem-file"
            aria-label="The agent ignores the clipboard rule in CLAUDE.md"
          >
            <div class="problem-rule">
              <span><UIcon name="i-lucide-file-text" mode="svg" />CLAUDE.md</span>
              <strong>Prefer <code>useClipboard()</code></strong>
            </div>
            <div class="problem-hunk is-edit">
              <div class="problem-path"><b>ShareButton.vue</b><span>agent's edit</span></div>
              <pre><span class="l"><span class="n">+</span>async function copyLink() {</span><span class="l x"><span class="n">+</span>  await <span class="bad">navigator.clipboard</span><wbr />.writeText(link.value)</span><span class="l"><span class="n">+</span>}</span></pre>
            </div>
          </figure>
        </div>
      </div>
    </div>
  </section>

  <section id="solution" class="section">
    <div class="frame">
      <span class="solution-tick" aria-hidden="true"></span>
      <div class="section-head solution-head">
        <h2>Vite Doctor points your agent to <em>the APIs in your repo</em>.</h2>
        <p>
          It checks your code against Vite and the installed stack, then gives your agent a fix and
          a docs link for each finding.
        </p>
      </div>
      <div class="solution-stage">
        <figure class="term solution-run">
          <figcaption class="solution-bar">Claude Code</figcaption>
          <div class="solution-out">
            <span class="l"
              >&gt; Run `npx -y vite-doctor@0.3.1 . --since main --format agent` in this repo. Fix
              each finding with its fix and docs link, then run the same command again until it
              reports clean.</span
            >
            <span class="l t-call"
              ><b>● Bash</b> npx -y vite-doctor@0.3.1 . --since main --format agent</span
            >
            <span class="l" data-indent="4"> <i>⎿</i> status: findings · 2 warnings</span>
            <span class="l" data-indent="5">
              NUXT0026 <NuxtLink to="/diagnostics/NUXT0026">/diagnostics/NUXT0026</NuxtLink> ·
              featured.vue:4</span
            >
            <span class="l" data-indent="5">
              NUXT0050 <NuxtLink to="/diagnostics/NUXT0050">/diagnostics/NUXT0050</NuxtLink> ·
              featured.vue:9</span
            >
            <span class="l t-call"><b>● Edit</b> app/pages/[chain]/drops/featured.vue</span>
            <span class="l t-del" data-indent="6">
              - const featured = await $fetch('/api/genart/list', { query: { featured: true }
              })</span
            >
            <span class="l t-add" data-indent="6">
              + const { data: featured } = await useFetch('/api/genart/list', { query: { featured:
              true } })</span
            >
            <span class="l t-call"><b>● Edit</b> app/pages/[chain]/drops/featured.vue</span>
            <span class="l t-del" data-indent="6"> - &lt;a href="/"&gt;Back to home&lt;/a&gt;</span>
            <span class="l t-add" data-indent="6">
              + &lt;NuxtLink to="/"&gt;Back to home&lt;/NuxtLink&gt;</span
            >
            <span class="l t-call"><b>● Edit</b> app/pages/[chain]/drops/featured.vue</span>
            <span class="l t-del" data-indent="6"> - in featured.data"</span>
            <span class="l t-add" data-indent="6"> + in featured?.data"</span>
            <span class="l t-call"
              ><b>● Bash</b> npx -y vite-doctor@0.3.1 . --since main --format agent</span
            >
            <span class="l" data-indent="4"> <i>⎿</i> <span class="t-ok">status: clean</span></span>
            <span class="l t-dim solution-src"
              >Claude Code · 7 turns, 28 s · excerpt with docs links</span
            >
          </div>
        </figure>
      </div>
    </div>
  </section>

  <section id="how-it-works" class="section">
    <div class="frame">
      <div class="section-head how-it-works-head">
        <h2>One prompt, and your agent checks its own code</h2>
      </div>
      <ol class="how-it-works-cells">
        <li class="how-it-works-cell how-it-works-wide">
          <div class="how-it-works-text">
            <span class="how-it-works-num" aria-hidden="true">01</span>
            <h3>Paste the prompt</h3>
            <p>
              Paste into Claude Code, Cursor or Codex. No install, no config. To run a check
              yourself, copy the command into your terminal.
            </p>
          </div>
          <HomeQuickStart expanded />
        </li>
        <li class="how-it-works-cell">
          <div class="how-it-works-text">
            <span class="how-it-works-num" aria-hidden="true">02</span>
            <h3>Let the agent fix and rerun</h3>
            <p>
              Median scan is 13 s across 38 Nuxt projects. Your agent reads the fixes and docs,
              edits the code, and reruns.
            </p>
          </div>
          <div class="term how-it-works-shot">
            <div class="how-it-works-bar">Claude Code</div>
            <pre
              class="how-it-works-out"
            ><span class="t-ink">●</span> <span class="t-ink">Edit</span>  app/pages/[chain]/drops/featured.vue
    <span class="t-del">- &lt;a href="/"&gt;Back to home&lt;/a&gt;</span>
    <span class="t-add">+ &lt;NuxtLink to="/"&gt;Back to home&lt;/NuxtLink&gt;</span>

<span class="t-ink">●</span> <span class="t-ink">Edit</span>  app/pages/[chain]/drops/featured.vue
    <span class="t-del">- in featured.data"</span>
    <span class="t-add">+ in featured?.data"</span>

<span class="t-ink">●</span> <span class="t-ink">Bash</span>  npx -y vite-doctor@0.3.1 . --since main --format agent 2&gt;&amp;1 | grep -v '^npm warn' | head -c 1500

  <span class="t-dim">⎿</span> <span class="t-ok">status: clean</span>

<span class="t-ink">vite-doctor now reports `clean`. I didn't run lint or typecheck, and I haven't committed anything.</span></pre>
          </div>
        </li>
        <li class="how-it-works-cell">
          <div class="how-it-works-text">
            <span class="how-it-works-num" aria-hidden="true">03</span>
            <h3>Keep it in the loop or CI</h3>
            <p>
              Keep it in your agent loop, or run <code>vite-doctor . --max-warnings 0</code> in CI
              to check every PR before merge.
            </p>
          </div>
          <div class="term how-it-works-shot">
            <div class="how-it-works-bar">$ npx vite-doctor . --since main --max-warnings 0</div>
            <pre
              class="how-it-works-out"
            >Detected: <span class="t-ink">Nuxt 4.4.5 + Vue 3.5.34</span>
Project: ~/app
Runtime: project -&gt; nuxt nuxt@4.4.5
Runtime: nuxt -&gt; nitro nitropack@2.13.4
Runtime: nitro -&gt; h3 h3@1.15.11
Runtime: project -&gt; vue vue@3.5.34
Nuxt compatibility: 4 (config)
<span class="t-dim">Evidence used: manifest missing, route graph missing, build manifest missing, 0 prerender routes, 0 server routes</span>
<span class="t-dim">Confidence mix: 0 proven, 0 probable, 0 source-only</span>

<span class="t-ink">Summary</span>
  <span class="t-ok">0 blockers, 0 errors, 0 warnings, 0 info</span>
  0 safe fixes available

<span class="t-ink">Process exited with code 0</span></pre>
          </div>
        </li>
      </ol>
    </div>
  </section>
</template>
