<p align="center">
  <img src="https://vite-doctor.wordswithagents.com/og/readme-banner.png?v=stethoscope" alt="Vite Doctor: stop telling your agent which API your stack uses. A terminal reports 348 diagnostics and a heartbeat monitor settles to zero." width="100%">
</p>

[![npm version](https://comark-ui.onmax.me/badge.svg?source=npm-version&package=vite-doctor&icon=npm)](https://www.npmjs.com/package/vite-doctor)
[![npm downloads](https://comark-ui.onmax.me/badge.svg?source=npm-downloads&package=vite-doctor&period=month&icon=npm)](https://www.npmjs.com/package/vite-doctor)
[![license: MIT](https://comark-ui.onmax.me/badge.svg?label=license&value=MIT)](./LICENSE)
[![docs](https://comark-ui.onmax.me/badge.svg?label=docs&value=vite-doctor.wordswithagents.com)](https://vite-doctor.wordswithagents.com)

Vite Doctor catches the framework bugs a generic linter and an AI agent miss in Nuxt, Vue, Vite, Nitro, and H3 projects. It reads app code, config, installed packages, and server handlers, follows the runtime versions the framework actually loads, and prints a report an agent can act on: a Diagnostic Code, the file and range, why it matters, and the fix.

[Docs](https://vite-doctor.wordswithagents.com) · [CLI](https://vite-doctor.wordswithagents.com/cli) · [Configuration](https://vite-doctor.wordswithagents.com/cli/configuration)

## Run it

From the project root, with dependencies installed, paste this prompt into Claude Code, Cursor, or Codex:

```text
Run npx vite-doctor . --format agent from the project root. For hidden details, use the report's more flags for the relevant group before requesting the full report. Use the suggested fixes and linked docs to address applicable findings, then rerun to verify.
```

Or run Doctor yourself:

```bash
pnpm dlx vite-doctor .
```

Doctor needs no config file. It activates Rule Packs from the project's dependencies. Narrow a run to changed lines, one Rule, or stricter presets:

```bash
pnpm dlx vite-doctor . --changed
pnpm dlx vite-doctor . --rules nuxt/fetch/no-raw-fetch-in-setup
pnpm dlx vite-doctor . --strict
pnpm dlx vite-doctor . --fix
```

When a coding agent runs it, Doctor prints the agent report: Diagnostics grouped by code, severity, and confidence, with remediation, Diagnostic Reference URLs, and commands to verify or rerun. `--format text`, `json`, `sarif`, or `agent` picks a fixed format. Agents can find every docs page, including each Rule and Diagnostic, from [llms.txt](https://vite-doctor.wordswithagents.com/llms.txt).

## Nuxt

```bash
pnpm add -D vite-doctor
```

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ["vite-doctor/nuxt"],
});
```

```bash
pnpm nuxt doctor
```

## Vite, Vue, and Nitro

The `doctor()` plugin covers Vite, Vue, and Nitro projects and picks the matching Diagnostics:

```ts [vite.config.ts]
import { doctor } from "vite-doctor";

export default {
  plugins: [doctor()],
};
```

## CI

Add a script and run it before the build for source Rules, or after the build when you enable Package Rule Pack artifact Rules:

```json [package.json]
{
  "scripts": {
    "check:doctor": "vite-doctor . --max-warnings 0"
  }
}
```

Don't name the script `doctor`: `npm doctor` runs npm's built-in installation check instead, and `pnpm doctor` does the same on pnpm versions that ship a built-in `doctor` command.

If your Nuxt project registers `vite-doctor/nuxt`, run `pnpm nuxt prepare` before `pnpm check:doctor` unless your install already runs it. This generates Doctor's Nuxt manifest without a build.

## Check a migration

```bash
pnpm dlx vite-doctor migrate .
pnpm dlx vite-doctor migrate . --to nuxt@5 --format json
```

`migrate` lists the source, dependency, and config changes Nuxt 5, Nitro 3, or H3 v2 needs. It never rewrites the project.

## Extensions

Library authors ship their own Rules as Doctor Extensions, with `createRule`, `defineRulePack`, and `defineDoctorExtension` from `vite-doctor/extension`. A Vite plugin attaches them through `api.doctor`, and a Nuxt module through the `doctor:extendExtensions` hook. [`comark-linter`](https://comark-ui.onmax.me/lint/vite-doctor/) is a published one. See [Extending Doctor](https://vite-doctor.wordswithagents.com/extending).

## License

MIT. Maintainers: see [RELEASING.md](./RELEASING.md).
