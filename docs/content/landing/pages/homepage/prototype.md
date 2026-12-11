# Prototype: homepage

Based on: `pages/homepage/brief.md`, `product.md`, `features.md`, `story.md`, `research/icp.md`, `proof/proof.md`, `competitors.md`, `pages/homepage/openings/story.md`. Missing: `seo-brief.md` (homepage has no primary keyword), customer testimonials (none by choice), the Copy prompt widget (design step). Captures: `captures/README.md`.

- **Title tag:** Vite Doctor: Check AI agent code for Vite, Vue and Nuxt
- **Meta description:** Coding agents write `$fetch` and `<a>` instead of your stack's APIs. Paste one prompt to check your Vite, Vue, Nuxt, Nitro and H3 code with Vite Doctor. Free, MIT.
- **URL:** /

## Page strategy

- **For:** developers who work with AI agents (Claude Code, Cursor, Codex) and let them write most of the code, in Vite, Vue or Nuxt projects
- **Want:** to leave the agent working alone and merge what it ships
- **Main action:** copy a prompt and paste it into the coding agent, button "Copy prompt" → runs `npx vite-doctor .`, fixes what it reports and reruns; Terminal tab shows `pnpm dlx vite-doctor .`
- **Visitors know:** problem-aware. They have seen an agent write `navigator.clipboard`, `$fetch` or `<a>` where their stack already has `useClipboard`, `useFetch` or `<NuxtLink>`.
- **Primary keyword:** none
- **Lead:** story-led

## Page plan

- **Hero headline options:**
  1. (Picked 2026-12-01) "Stop telling your agent which API your stack uses." Shortest and clearest for cold, problem-aware readers from X or Nuxt threads; names the daily friction directly without tying the headline to one agent config file.
  2. "Leave the agent working. Merge code that uses your stack's APIs." Sells the founder's core outcome right away, though slightly softer as a first-screen hook for readers who have not heard of Vite Doctor yet.
  3. "Even with CLAUDE.md, your agent keeps skipping the APIs you installed." Draws from a real developer complaint and hits the exact trigger moment, though narrower for Cursor and Codex readers who do not use `CLAUDE.md`.
- **Pains → features:**
  - The agent ignores the APIs already installed (`navigator.clipboard` instead of `useClipboard`, `$fetch` instead of `useAsyncData`/`useFetch`, `<a>` instead of `<NuxtLink>`) → Rule Packs, Framework detection
  - Rules in `CLAUDE.md` / `AGENTS.md` don't stick and you keep repeating them → Agent report
  - Plausible code passes review and users hit a hydration mismatch, double fetch or full-app reload → Rule Packs
  - Checking every agent change by hand, fixing or rolling back → Changed lines only, CI gate
- **Promises:**
  - Free and MIT (`product.md`: Offer)
  - No install, no config (`product.md`: Offer, `features.md`: One-command run)
  - Read-only unless you pass the fix flag (`product.md`: Offer, `features.md`: Safe fixes)
  - Works in Claude Code, Cursor and Codex (`brief.md`: For, `features.md`: Agent report)
  - Runs next to ESLint and also finds what ESLint misses (`proof.md`: claims 1, 6)
- **Left out:** Testimonials: none exist, by choice (no customer quotes collected).
- **Added:** none

---

## 1. Nav

**Body:** "Vite Doctor | How it works | Pricing | FAQ"

**CTA Primary:** `Copy prompt` → copies a prompt for your coding agent that runs `npx vite-doctor .`, fixes what it reports and reruns

---

## 2. Hero

<!-- Layout: split -->

**Headline:** "Stop telling your agent which API your stack uses."
**Subhead:** "Paste one prompt into Claude Code, Cursor or Codex. Your agent checks your Vite, Vue or Nuxt repo, fixes what it finds, and reruns."

**CTA Primary:** `Copy prompt` → copies a prompt for your coding agent that runs `npx vite-doctor .`, fixes what it reports and reruns; a 'Terminal' tab in the same box shows `pnpm dlx vite-doctor .` for pnpm, npm, bun and yarn
**Next to the button:** "Free and MIT. Terminal is read-only. The prompt asks your agent to edit."
**CTA Secondary:** `Get started` → Get started page for manual install

> **Visual:** NUXT0026 CLI text report with a separate route-keyed before/after diff (`captures/hero-nuxt0026.png`).

---

## 3. Trust line

<!-- Layout: strip -->

**Body:** "{npm.week} npm downloads in the last 7 days."

---

## 4. Problem

<!-- Layout: cards -->

**Headline:** "You hand off the task, then fix the diff yourself."

### It skips the APIs you installed

VueUse is in `package.json`, and it still writes `navigator.clipboard` instead of `useClipboard`, `$fetch` instead of `useFetch`, and `<a>` instead of `<NuxtLink>`.

### Rules in CLAUDE.md don't stick

You add "use X, not Y" to `CLAUDE.md` or `AGENTS.md`. A few prompts later, you're repeating it in chat.

### Diffs that look right, then break

It compiles and passes review, then hits users with hydration mismatches, double fetches, or full-app reloads.

### Back to reviewing every line

A few missed bugs and you're back to checking every diff by hand, fixing it or rolling it back.

> **Visual:** Growing `CLAUDE.md` list of repeated API rules, built in HTML

---

## 5. Solution

<!-- Layout: statement -->

**Headline:** "Vite Doctor points your agent to the APIs in your repo."
**Body:** "It checks against the Nuxt, Vue, Vite, Nitro and H3 versions installed in your repo, then gives your agent a fix and docs link for each finding."

> **Visual:** Agent terminal fixing NUXT0026 and NUXT0050, built in HTML (file: captures/agent-fix.txt)

---

## 6. How it works

<!-- Layout: cards -->

**Headline:** "One prompt, and your agent checks its own code"

### Paste the prompt

Paste into Claude Code, Cursor or Codex. No install, no config. Or run `pnpm dlx vite-doctor .` from the Terminal tab.

**Prompt:** Run `npx vite-doctor . --format agent`. Follow any `more` or `full` instructions if details are hidden, fix the applicable findings using the remediation and docs, then rerun to verify.

> **Visual:** Prompt box with 'Copy prompt' and 'Terminal' tabs

### Let the agent fix and rerun

Median scan is 13 s across 38 Nuxt projects. Your agent reads the fixes and docs, edits the code, and reruns.

> **Visual:** Agent terminal applying a fix and rerunning Vite Doctor (file: captures/agent-rerun.png)

### Keep it in the loop or CI

Keep it in your agent loop, or run `vite-doctor . --max-warnings 0` in CI to check every PR before merge.

> **Visual:** Diff-scoped CI demo passing on `vite-doctor . --since main --max-warnings 0` (file: captures/ci-pass.png)

<!-- TODO: needs the Copy prompt/Terminal widget, drawn at the design step (it does not exist yet) -->

---

## 7. Promise strip

<!-- Layout: strip -->

### Free and MIT

### No install, no config

### Read-only unless you pass the fix flag

### Works in Claude Code, Cursor and Codex

### Runs next to ESLint and also finds what ESLint misses

> **Visual:** Five short promises with monochrome icons in one row

---

## 8. Features

<!-- Layout: bento -->

**Headline:** "Stack checks built for agent loops"

### Rule Packs

Nuxt, Vue, Vite, Nitro, H3, Pinia and TypeScript. Every finding has a code like `NUXT0026` or `VITE0005` and links to its docs and fix.

> **Visual:** Rule Pack list showing Nuxt, Vue, Vite, Nitro, H3 (file: captures/rule-packs.png)

### Framework detection

Resolves the `nuxt`, `nitropack` and `h3` versions your repo loads. Rules follow your upgrades with no config file to maintain.

> **Visual:** CLI output resolving installed Nuxt, Nitro and H3 versions (file: captures/framework-detection.png)

### Agent report

Inside Claude Code, Cursor or Codex, it switches to `--format agent` and prints a compact report with fixes, docs links and verify commands.

> **Visual:** Excerpt from `--format agent` showing remediation and docs (see the [capture notes](captures/README.md) for focused verification) (file: captures/agent-report.png)

### Findings tied to the diff

Use `--since origin/main` for a branch diff or `--changed` for staged, unstaged, and untracked changes against `HEAD`. Findings can also point to unchanged code when its supporting evidence, such as a lockfile resolution, changed.

> **Visual:** Filtered output from `vite-doctor . --since main` (local ref) (file: captures/since-origin-main.png)

### CI gate

Fail CI on warnings with `vite-doctor . --max-warnings 0`, or output JSON and SARIF. Also ships as `vite-doctor/nuxt` with `nuxt doctor` and the `doctor()` Vite plugin.

> **Visual:** Diff-scoped CI demo failing on a NUXT0026 warning (`vite-doctor . --since main --max-warnings 0`) (file: captures/ci-fail.png)

**CTA Primary:** `Copy prompt` → copies a prompt for your coding agent that runs `npx vite-doctor .`, fixes what it reports and reruns
**Next to the button:** "One command. No config."

---

## 9. Showcase

<!-- Layout: before-after -->

**Headline:** "Four real bugs from agent-written Nuxt apps"
**Subhead:** "Found in public repos written with agents. Repo names left out on purpose."

### Hydration mismatch on a saved filter panel

Before: The server rendered the panel closed on `/graph`. During client setup, `useLocalStorage("graph-filters-expanded", false)` read the saved open state, so hydration didn't match the server HTML.

After: `useLocalStorage("graph-filters-expanded", false, { initOnMounted: true })` waits for mount so HTML matches.

Rule NUXT0085.

> **Visual:** Before/after code card for NUXT0085 adding `initOnMounted: true` (file: captures/case-1-nuxt0085.png)

### Date frozen at build time

Before: `const date = new Date().toDateString()` ran at prerender time. A day after deploy, visitors hit a hydration mismatch and a jumping date.

After: Wrap `new Date().toDateString()` in `<ClientOnly>` so static HTML doesn't freeze the build date.

Rule NUXT0032.

> **Visual:** Before/after code card for NUXT0032 wrapping date in `<ClientOnly>` (file: captures/case-2-nuxt0032.png)

### Double fetch on every SSR load

Before: Top-level `await $fetch(...)` ran twice. SSR waited for the server request, and hydration waited for the repeated request in the browser.

After: Wrap it in `await useAsyncData(...)` so the server result travels in the Nuxt payload.

Rule NUXT0026.

> **Visual:** Before/after code card for NUXT0026 (`captures/case-3-nuxt0026.png`). The [route-keyed example](../../proof/benchmark/api-check.md#page-candidates) shows the downstream collection lookup.

### Logo link reloading the whole SPA

Before: `<a href="/">` reloaded the whole app on every click, four lines above a `<NuxtLink>` in the same file.

After: `<NuxtLink to="/">` keeps navigation client-side.

Rule NUXT0050.

> **Visual:** Before/after code card for NUXT0050 replacing `<a>` with `<NuxtLink>` (file: captures/case-4-nuxt0050.png)

---

## 10. Numbers

<!-- Layout: stat-row -->

**Headline:** "Measured on npm and 38 real Nuxt projects"

### {npm.week}

npm downloads, last 7 days

### {npm.month}

npm downloads, last 30 days

### {rules.nuxt}

rules available for Nuxt projects

### 13 s

median scan across 38 real Nuxt projects

> **Live:** {npm.week} and {npm.month} from api.npmjs.org, {rules.nuxt} from the rule catalog, through one stats API refreshed every 24 h.

---

## 11. Comparison

<!-- Layout: table -->

**Headline:** "Vite Doctor vs. CLAUDE.md and generic linters"

**Row:** Stack API rules
**With Vite Doctor:** Checks code against installed Nuxt, Vue, Vite, Nitro and H3 versions.
**Without:** Repeating "use X, not Y" in `CLAUDE.md` or `AGENTS.md`.

**Row:** Framework bugs
**With Vite Doctor:** Resolves `nuxt`, `nitropack` and `h3` across app code, config and server routes.
**Without:** File-by-file linters miss hydration bugs, double `$fetch` and SPA reload links.

**Row:** Fixing findings
**With Vite Doctor:** Agent report with fixes, docs and verify commands.
**Without:** Pasting errors into chat, editing by hand or rolling back.

**Row:** Reviewing diffs
**With Vite Doctor:** `--since origin/main` for branch diffs, `--changed` for local edits, `--max-warnings 0` for CI.
**Without:** Reading every agent diff line by line.

**Row:** Cost and setup
**With Vite Doctor:** Free, MIT, one command, no config.
**Without:** Per-seat AI reviewers or custom lint rules.

---

## 13. Pricing

<!-- Layout: single-card -->

**Headline:** "Free and MIT, no paid tier"
**Subhead:** "One package. No account, no usage caps."

### Everything in Vite Doctor

**Price:** Free, MIT license

- Run `npx vite-doctor .` or `pnpm dlx vite-doctor .` with no install or config
- All Rule Packs: Nuxt, Vue, Vite, Nitro, H3, Pinia, TypeScript, MCP sources, packages and design systems
- Agent, text, JSON and SARIF output, plus `--changed` and `--max-warnings 0`
- `vite-doctor/nuxt`, the `doctor()` Vite plugin, `vite-doctor migrate` and custom extensions

**CTA Primary:** `Copy prompt` → copies a prompt for your coding agent that runs `npx vite-doctor .`, fixes what it reports and reruns
**Next to the button:** "Nothing to buy. The prompt asks your agent to edit."
**CTA Secondary:** `Get started` → Get started page for manual install

---

## 14. FAQ

<!-- Layout: accordion -->

**Headline:** "Questions before you run it"

### Doesn't Nuxt do this already?

Only for templates. Keep Nuxt's built-in checks on, since they're official, but they miss composables, SSR hydration, server routes and SPA links, including all four bugs above.

### I already use ESLint. Why run both?

Keep ESLint. Vite Doctor runs next to it and also finds what ESLint misses. It resolves `nuxt`, `nitropack` and `h3` across your whole project instead of one file at a time. Basic Vue rules overlap slightly.

### Claude and Codex handle Vue and Nuxt fine. Do I need this?

Most bad diffs compile and look right in review. All four bugs above came from public Nuxt apps written with agents. Run one scan and judge the findings yourself.

### Will it change my code?

No, not on its own. `vite-doctor .` only reads source and config files, never installs anything, and only loads `doctor.config.ts` with `--config`. It edits files only with the fix flag, or when your agent runs the prompt.

### What doesn't Vite Doctor cover?

No Rule Packs for React, Svelte or Angular. It reads source and config files only, never runs your app or hits a live server, and doesn't replace tests or human review.

---

## 15. Final CTA

<!-- Layout: banner -->

**Headline:** "Leave the agent working. Merge what it ships."
**Body:** "Paste one prompt into Claude Code, Cursor or Codex. Your agent runs Vite Doctor, fixes what applies, and reruns."

**CTA Primary:** `Copy prompt` → copies a prompt for your coding agent that runs `npx vite-doctor .`, fixes what it reports and reruns
**Next to the button:** "Free, MIT, no install."
**CTA Secondary:** `Get started` → Get started page for manual install

> **Visual:** Clean diff-scoped summary after fixes (`vite-doctor . --since main`); not a clean bill for the full project (file: captures/clean-rerun.png)

---

## 16. Footer

**Body:** "Vite Doctor | Get started | Rule Packs | Diagnostics | CLI | GitHub | npm | MIT License"
