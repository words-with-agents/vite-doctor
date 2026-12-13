---
version: alpha
name: Vite Doctor brand
description: dark, calm and technical, a Vite family tool with one light-blue accent and a heartbeat monitor under the hero terminal
colors:
  primary: "#47bfff"
  main-action: "#47bfff"
  on-main-action: "#08060d"
  ink: "#f0f0f4"
  muted: "#a3a3b2"
  background: "#14141c"
  surface: "#1b1b25"
  line: "#2c2c38"
  grid: "#24242c"
  accent: "#47bfff"
  dark: "#101017"
  code-dim: "#7c7c8c"
  blocker: "#ff5555"
  error: "#ff805c"
  warn: "#e2aa53"
  info: "#969ab0"
typography:
  display:
    fontFamily: Inter
    fontSize: 60px
    fontWeight: 300
    lineHeight: 1.06
    letterSpacing: -0.035em
  h2:
    fontFamily: Inter
    fontSize: 40px
    fontWeight: 300
    lineHeight: 1.1
    letterSpacing: -0.03em
  h3:
    fontFamily: Inter
    fontSize: 20px
    fontWeight: 500
    lineHeight: 1.3
  lede:
    fontFamily: Inter
    fontSize: 17px
    fontWeight: 400
    lineHeight: 1.6
  body:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.4
  code:
    fontFamily: JetBrains Mono
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.65
rounded:
  sm: 4px
  md: 10px
  lg: 16px
  full: 9999px
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 48px
  section: 96px
components:
  button-main:
    backgroundColor: "{colors.main-action}"
    textColor: "{colors.on-main-action}"
    rounded: "{rounded.full}"
    typography: "{typography.label}"
  button-secondary:
    backgroundColor: "{colors.background}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    typography: "{typography.label}"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
  terminal:
    backgroundColor: "{colors.dark}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    typography: "{typography.code}"
  badge:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-main-action}"
    rounded: "{rounded.sm}"
    typography: "{typography.code}"
---

# Vite Doctor brand

Source: a new style. Research: 10 Landingfolio heroes, 21 dev tool homepages, then the Vite family (vite.dev, vitest.dev, oxc.rs, voidzero.dev, nuxt.com), with colors read from screenshot pixels and from `vite.dev/logo.svg`. Maxi picked direction 1, "Spark", of `content/landing/brand/directions.html` and asked for a canvas in the background; after seven rounds of heartbeat backgrounds Maxi picked a patient monitor whose beats are diagnostics, with severity rows ("Severidad", Q-596), then a build that fails with hundreds of diagnostics and a `--watch` run that fixes them (Q-596 rounds 12 to 14). Confirmed on the hero of `content/landing/pages/homepage/wireframe.html`, rendered in `content/landing/brand/hero.html`.

## Overview

Vite Doctor talks to developers who leave a coding agent working on a Vite, Vue or Nuxt repo and want to merge what it ships. The page looks like a sibling of Vite, Vitest and Oxc: a near-black page framed by thin grid lines, a light sans headline, pill buttons and one glowing accent. The difference is the accent: the light blue of the Vite logo, which no family site uses as its main color. The feel is direct, technical and calm, like a report that finds one thing and says how to fix it. When no token applies, choose the quieter option and let the code carry the page.

## Logo

The stethoscope forms a V. Use `/doctor-icon.svg` for the favicon and beside the name. The tubes and the word “Doctor” use `#47bfff`. The 180 × 180 Apple touch icon uses the same mark on `#14141c` with 18px of padding on each side.

After editing the SVG, run `node docs/scripts/og/generate.mjs` to rebuild the PNG and ICO favicons, Apple touch icon, home page social image and README banner. The docs build renders a separate image for each guide, rule and diagnostic.

## Colors

- **primary / main-action / accent** `#47bfff`: the blue of the Vite logo. The logo, the main button, the highlighted words of a headline, the active tab, added lines in a diff, the diagnostic code badge, and the heartbeat monitor once the run is clean. Nothing else.
- **blocker** `#ff5555`, **error** `#ff805c`, **warn** `#e2aa53`, **info** `#969ab0`: severity colors, only for diagnostic codes in the terminal and for the beats and rows of the heartbeat monitor while diagnostics are open.
- **on-main-action** `#08060d`: text on blue buttons and badges.
- **ink** `#f0f0f4`: headlines and body text.
- **muted** `#a3a3b2`: the subhead, nav links, captions, the trust line.
- **code-dim** `#7c7c8c`: dim lines inside the terminal (the command, the fix and see lines, removed diff lines). Only on `dark` or `background`, never for body text.
- **background** `#14141c`: the page, the same near-black as vite.dev, vitest.dev and oxc.rs.
- **surface** `#1b1b25`: cards and the Copy prompt box.
- **dark** `#101017`: terminals and code panels, a step darker than the page.
- **line** `#2c2c38`: borders of cards, terminals and buttons.
- **grid** `#24242c`: the frame lines at the edges of the content and between sections, and the dots of the background canvas.

Rules: blue is never a background for a section or a large panel; it is a light, not a paint. One blue element per view carries text on blue (the main button). No second accent color: no purple (Vite's), no green (Vitest's, Nuxt's), no teal (Oxc's).

## Typography

Inter for everything that is not code, because the Vite family uses Inter for its body text and its own heading font (APK Protocol) is not on Google Fonts. JetBrains Mono for code, commands and diagnostic codes.

- **display:** the hero headline only, light (300) and tight.
- **h2:** section headlines, also light.
- **h3:** card titles and step titles.
- **lede:** the hero subhead and section intros, in muted.
- **body:** paragraphs and FAQ answers.
- **label:** buttons, tabs, nav links.
- **code:** terminals, diffs, the command in the Copy prompt box, rule IDs inline.

## Layout

Content is 1200px wide, framed by a 1px `grid` line on the left and the right, the way vite.dev frames its page. Sections are split by a full-width 1px `grid` line, with 96px of space inside. The hero is split: text left, terminal right, 56px gap. Card rows use 3 columns at 24px gaps. Under 900px everything stacks into one column, the frame lines stay at 16px from the screen edge, and the headline drops to 40px.

## Elevation & Depth

Flat. Depth comes from light, not shadows: the terminal in the hero has a soft blue glow under it (`0 30px 80px -30px rgba(71,191,255,.35)` and a 1px ring at 8% blue), and a radial blue glow sits behind the hero visual. Cards have only a `line` border.

### Background canvas

Behind the hero, a `<canvas>` draws a dot grid in the `grid` color, 24px apart, aligned to the frame, and a patient monitor in the space under the terminal. The terminal plays a real `npx vite build` that Doctor's plugin fails, then a real `npx vite-doctor . --watch` session that fixes it, and the monitor beats in time with both:

- **The build:** the terminal starts empty and the trace flat. `npx vite build` is typed and the plugin's report comes out code by code, 335 diagnostics from Vite, Vue, TypeScript, Pinia and the design system. Each code beats once as it comes out, in its severity color, and then joins the rotation, so the trace races. Beats are never closer than 320ms.
- **Doctor:** `npx vite-doctor . --watch` is typed under the build without clearing. The build report dims, the command glows, and a marker rides the trace. Each rerun after a save prints in place of the last, and the codes it fixed leave the trace, the report and the Codes line.
- **Four small rows under the trace:** blockers, errors, warnings and info. Each row beats only with the diagnostics of its severity. Their counts and the large count of all diagnostics appear with Doctor's first summary (348: Doctor finds 13 the build did not print), never during the build, then follow the last summary in the terminal down to 0.
- **Colors:** each beat in its severity color while diagnostics are open. When the rerun reports 0 blockers, 0 errors, 0 warnings and 0 info, the beats turn regular and the lines, dots and counts turn blue.
- **Text:** every line in the terminal and on the canvas is real Doctor output, from the vite-doctor 0.4.0 captures. The lines and dots fade out under the headline and text, so the copy always sits on a plain background.

With `prefers-reduced-motion`, it draws one still frame of the clean state. It stops when the hero is off screen. Only the hero has the monitor; later sections use the still grid lines.

## Shapes

Pill buttons (`rounded.full`), like the Vite family. Cards, terminals and the Copy prompt box: 10px. Code badges: 4px. No other radius.

## Components

- **button-main:** blue pill, dark text, "Copy prompt". One per view.
- **button-secondary:** transparent pill with a `line` border and ink text, for example "Get started".
- **The line next to the button:** 13.5px in muted, under the Copy prompt box.
- **Copy prompt box:** a `surface` card with two tabs (Copy prompt, Terminal); the active tab has a 2px blue underline; the command is in code type with the blue button on the right.
- **Terminal:** `dark` panel, code type, a dim command line, the diagnostic code as a blue badge, and a diff under a `line` divider with added lines in blue and removed lines in code-dim. In the hero, it plays a real failed `vite build` and the `vite-doctor --watch` session that fixes it, in time with the monitor under it.
- **Cards:** `surface` with a `line` border, an h3 and body text, no icons in circles.
- **Section labels:** 13px uppercase in muted, 0.08em letter spacing.
- **Icons:** thin line icons (1.5px stroke) in muted; blue only when active.
- **Images:** real terminal output and code diffs from Vite Doctor, never stock photos or illustrations of people.

### Landing page sections

- **Hero:** split, headline with "your stack" in blue, Copy prompt box, the line next to it, Get started, the terminal with its glow, the heartbeat monitor under it, and the background canvas.
- **Trust line:** one muted line under a full-width grid line.
- **Card rows (pains, features):** 3 cards on `surface`, each with a short code snippet in code type where it helps.
- **Bento:** cards of different widths in the same frame, with terminal panels inside.
- **Dark band:** `dark` background between two grid lines, numbers in display type at 48px in ink, captions in muted.
- **Comparison:** a table with `line` borders, check marks in blue, crosses in code-dim.
- **Pricing:** cards on `surface`; the picked tier has a blue border and the blue button, the others use button-secondary.
- **FAQ:** a list split by `line` dividers, questions in h3, answers in body.
- **Final CTA:** the hero again in short: a centered h2, the Copy prompt box and the still dot grid behind it.

### CSS starter

```css
:root {
  --color-primary: #47bfff;
  --color-main-action: #47bfff;
  --color-on-main-action: #08060d;
  --color-ink: #f0f0f4;
  --color-muted: #a3a3b2;
  --color-code-dim: #7c7c8c;
  --color-background: #14141c;
  --color-surface: #1b1b25;
  --color-dark: #101017;
  --color-line: #2c2c38;
  --color-grid: #24242c;
  --color-accent: #47bfff;

  --font-sans: "Inter", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;

  --text-display: 300 60px/1.06 var(--font-sans);
  --text-display-track: -0.035em;
  --text-h2: 300 40px/1.1 var(--font-sans);
  --text-h3: 500 20px/1.3 var(--font-sans);
  --text-lede: 400 17px/1.6 var(--font-sans);
  --text-body: 400 16px/1.6 var(--font-sans);
  --text-label: 500 14px/1.4 var(--font-sans);
  --text-code: 400 13px/1.65 var(--font-mono);

  --rounded-sm: 4px;
  --rounded-md: 10px;
  --rounded-lg: 16px;
  --rounded-full: 9999px;

  --space-xs: 4px;
  --space-sm: 8px;
  --space-md: 16px;
  --space-lg: 24px;
  --space-xl: 48px;
  --space-section: 96px;

  --content-width: 1200px;
  --glow-terminal: 0 0 0 1px rgba(71, 191, 255, 0.08), 0 30px 80px -30px rgba(71, 191, 255, 0.35);
}
```

## Do's and Don'ts

- Do frame the content with thin `grid` lines and split sections with them.
- Do keep blue for the main action, the highlighted words, the active state and the diff.
- Do show real Vite Doctor output: diagnostic codes, fixes and diffs.
- Do keep the background canvas faint and out from under the text, and keep the monitor in time with the terminal: one abnormal beat per real diagnostic.
- Don't use a serif headline, cream or paper backgrounds, or coral and lavender buttons (rejected in round 1: Night shift, Paper, Mint terminal).
- Don't make the page light (rejected in round 2: Clinic) or set the headline in mono (rejected in round 2: Readout).
- Don't use Vite's purple, Vitest's or Nuxt's green, or Oxc's teal as a color.
- Don't say "by VoidZero" or use the VoidZero or Vite logo; Vite Doctor is a family look, not a family product.
- Don't put code-dim or muted text on `surface` at small sizes below 13px.
- Don't add gradients on text, glassmorphism or more than one glow per view.

### Prompt for any agent

> Vite Doctor's page is a dark, calm, technical sibling of vite.dev and vitest.dev: a `#14141c` page framed by thin `#24242c` grid lines, Inter at weight 300 for headlines, JetBrains Mono for code, pill buttons and one accent, the light blue `#47bfff` from the Vite logo. Blue is only for the logo, the main button, highlighted words, active states, diff additions and the diagnostic badge; there is no second accent, and the four severity colors (`#ff5555`, `#ff805c`, `#e2aa53`, `#969ab0`) live only in the terminal and the monitor. Text is `#f0f0f4`, secondary text `#a3a3b2`, cards `#1b1b25` with `#2c2c38` borders and 10px corners, terminals `#101017` with a soft blue glow. The hero has a faint canvas dot grid and, under the terminal, a heartbeat monitor: a tall trace whose abnormal beats are the diagnostics of a real failed build and the Doctor run that fixes it, four small rows for blockers, errors, warnings and info, in severity colors while diagnostics are open and blue once the run is clean. Nothing sits behind the text. Show real Vite Doctor output, never illustrations or stock photos, and never use the purple, green or teal of the other Vite family tools.
