<template>
  <section id="showcase" class="section">
    <div class="frame">
      <div class="section-head showcase-head">
        <h2>Four <em>real bugs</em> from agent-written Nuxt apps</h2>
        <p>Found in public repos written with agents. Repo names left out on purpose.</p>
      </div>
      <div class="showcase-list">
        <article class="showcase-row">
          <div class="showcase-id">
            <span class="showcase-n">01</span>
            <p class="showcase-rule">
              <NuxtLink to="/diagnostics/NUXT0085"><code>NUXT0085</code></NuxtLink>
            </p>
          </div>
          <div class="showcase-text">
            <h3>Hydration mismatch on a saved filter panel</h3>
            <p class="showcase-ba">
              Anyone who left the panel open hit a hydration mismatch on every visit to
              <code>/graph</code>.
            </p>
          </div>
          <figure class="term showcase-diff">
            <figcaption>graph.vue · NUXT0085</figcaption>
            <pre><span class="del">- const filtersExpanded = useLocalStorage("graph-filters-expanded", false);</span><span class="add">+ const filtersExpanded = useLocalStorage("graph-filters-expanded", false, {</span><span class="add">+   initOnMounted: true,</span><span class="add">+ });</span></pre>
          </figure>
        </article>
        <article class="showcase-row">
          <div class="showcase-id">
            <span class="showcase-n">02</span>
            <p class="showcase-rule">
              <NuxtLink to="/diagnostics/NUXT0032"><code>NUXT0032</code></NuxtLink>
            </p>
          </div>
          <div class="showcase-text">
            <h3>Date frozen at build time</h3>
            <p class="showcase-ba">
              From the day after each deploy, visitors saw a jumping date and a hydration mismatch.
            </p>
          </div>
          <figure class="term showcase-diff">
            <figcaption>FormContentCode.vue · NUXT0032</figcaption>
            <pre><span class="ctx">  const date = new Date().toDateString()</span><span class="ctx">  …</span><span class="del">-   "&#123;&#123; date &#125;&#125;"</span><span class="add">+   &lt;ClientOnly&gt;"&#123;&#123; date &#125;&#125;"&lt;/ClientOnly&gt;</span></pre>
          </figure>
        </article>
        <article class="showcase-row">
          <div class="showcase-id">
            <span class="showcase-n">03</span>
            <p class="showcase-rule">
              <NuxtLink to="/diagnostics/NUXT0026"><code>NUXT0026</code></NuxtLink>
            </p>
          </div>
          <div class="showcase-text">
            <h3>Double fetch on every SSR load</h3>
            <p class="showcase-ba">
              The server fetched the list, then the browser fetched it again while hydration waited.
            </p>
          </div>
          <figure class="term showcase-diff">
            <figcaption>[slug].vue · NUXT0026</figcaption>
            <pre><span class="del">- const dropData = await $fetch('/api/genart/list', { query: { alias: params.slug?.toString() ?? '' } })</span><span class="add">+ const chain = params.chain?.toString() ?? ''</span><span class="add">+ const slug = params.slug?.toString() ?? ''</span><span class="add">+ const { data, error } = await useAsyncData(`drop:${JSON.stringify([chain, slug])}`, () =&gt;</span><span class="add">+   $fetch('/api/genart/list', { query: { alias: slug } }))</span><span class="add">+ if (error.value) throw error.value</span><span class="add">+ const dropData = data.value</span></pre>
          </figure>
        </article>
        <article class="showcase-row">
          <div class="showcase-id">
            <span class="showcase-n">04</span>
            <p class="showcase-rule">
              <NuxtLink to="/diagnostics/NUXT0050"><code>NUXT0050</code></NuxtLink>
            </p>
          </div>
          <div class="showcase-text">
            <h3>Logo link reloading the whole SPA</h3>
            <p class="showcase-ba">
              Clicking the logo restarted the app from scratch, reloading JS and plugins every time.
            </p>
          </div>
          <figure class="term showcase-diff">
            <figcaption>TopNavigation.vue · NUXT0050</figcaption>
            <pre><span class="del">- &lt;a href="/"&gt;</span><span class="add">+ &lt;NuxtLink to="/"&gt;</span><span class="ctx">    &lt;img class="size-16 shrink-0 grow-0" src="~/assets/images/logo.svg" alt="Logo" /&gt;</span><span class="del">- &lt;/a&gt;</span><span class="add">+ &lt;/NuxtLink&gt;</span></pre>
          </figure>
        </article>
      </div>
    </div>
  </section>
</template>
