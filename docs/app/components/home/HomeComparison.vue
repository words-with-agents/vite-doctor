<template>
  <section id="comparison" class="section">
    <div class="frame">
      <div class="section-head">
        <h2>Vite Doctor vs. CLAUDE.md and generic linters</h2>
      </div>
      <table class="comparison-table">
        <colgroup>
          <col class="comparison-label" />
          <col />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th scope="col"><span hidden>Row</span></th>
            <th scope="col" class="comparison-with">With Vite Doctor</th>
            <th scope="col" class="comparison-without">Without</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Stack API rules</th>
            <td class="comparison-with">
              <span class="comparison-col-name">With Vite Doctor</span>
              <div class="comparison-cell">
                <svg class="mark yes" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M3.5 9.5l3.5 3.5 7.5-8" /></svg
                ><span>Checks code against installed Nuxt, Vue, Vite, Nitro and H3 versions.</span>
              </div>
            </td>
            <td class="comparison-without">
              <span class="comparison-col-name">Without</span>
              <div class="comparison-cell">
                <svg class="mark no" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M5 5l8 8M13 5l-8 8" /></svg
                ><span
                  >Repeating "use X, not Y" in <code>CLAUDE.md</code> or
                  <code>AGENTS.md</code>.</span
                >
              </div>
            </td>
          </tr>
          <tr>
            <th scope="row">Framework bugs</th>
            <td class="comparison-with">
              <span class="comparison-col-name">With Vite Doctor</span>
              <div class="comparison-cell">
                <svg class="mark yes" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M3.5 9.5l3.5 3.5 7.5-8" /></svg
                ><span
                  >Resolves <code>nuxt</code>, <code>nitropack</code> and <code>h3</code> across app
                  code, config and server routes.</span
                >
              </div>
            </td>
            <td class="comparison-without">
              <span class="comparison-col-name">Without</span>
              <div class="comparison-cell">
                <svg class="mark no" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M5 5l8 8M13 5l-8 8" /></svg
                ><span
                  >File-by-file linters miss hydration bugs, double <code>$fetch</code> and SPA
                  reload links.</span
                >
              </div>
            </td>
          </tr>
          <tr>
            <th scope="row">Fixing findings</th>
            <td class="comparison-with">
              <span class="comparison-col-name">With Vite Doctor</span>
              <div class="comparison-cell">
                <svg class="mark yes" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M3.5 9.5l3.5 3.5 7.5-8" /></svg
                ><span>Agent report with fixes, docs and verify commands.</span>
              </div>
            </td>
            <td class="comparison-without">
              <span class="comparison-col-name">Without</span>
              <div class="comparison-cell">
                <svg class="mark no" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M5 5l8 8M13 5l-8 8" /></svg
                ><span>Pasting errors into chat, editing by hand or rolling back.</span>
              </div>
            </td>
          </tr>
          <tr>
            <th scope="row">Reviewing diffs</th>
            <td class="comparison-with">
              <span class="comparison-col-name">With Vite Doctor</span>
              <div class="comparison-cell">
                <svg class="mark yes" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M3.5 9.5l3.5 3.5 7.5-8" /></svg
                ><span
                  ><code>--since origin/main</code> for branch diffs, <code>--changed</code> for
                  local edits, <code>--max-warnings 0</code> for CI.</span
                >
              </div>
            </td>
            <td class="comparison-without">
              <span class="comparison-col-name">Without</span>
              <div class="comparison-cell">
                <svg class="mark no" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M5 5l8 8M13 5l-8 8" /></svg
                ><span>Reading every agent diff line by line.</span>
              </div>
            </td>
          </tr>
          <tr>
            <th scope="row">Cost and setup</th>
            <td class="comparison-with">
              <span class="comparison-col-name">With Vite Doctor</span>
              <div class="comparison-cell">
                <svg class="mark yes" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M3.5 9.5l3.5 3.5 7.5-8" /></svg
                ><span>Free, MIT, one command, no config.</span>
              </div>
            </td>
            <td class="comparison-without">
              <span class="comparison-col-name">Without</span>
              <div class="comparison-cell">
                <svg class="mark no" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M5 5l8 8M13 5l-8 8" /></svg
                ><span>Per-seat AI reviewers or custom lint rules.</span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
