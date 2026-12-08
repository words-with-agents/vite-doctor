import { vueRulePack } from "../../../src/rule-packs/vue/index.ts";
import { expect, test } from "vite-plus/test";
import { runProjectFixture, runRuleFixture } from "../../../src/core/testkit.js";
import {
  requireLifecycleCleanup,
  verifyLifecycleCleanup,
} from "../../../src/rule-packs/vue/rules/vue/index.js";

test.each([
  `import { addEventListener } from './events'; export const directive = { created(el) { addEventListener(el, 'input', () => {}) } }`,
  `import { setInterval } from './scheduler'; setInterval(() => {}, 1000)`,
  `function addEventListener() {}; addEventListener('input', () => {})`,
  `function setup(setInterval) { setInterval(() => {}, 1000) }`,
  `function setup(window) { window.addEventListener('resize', () => {}) }`,
  `const window = { setInterval() {} }; window.setInterval(() => {}, 1000)`,
  `import { ResizeObserver } from './test-observer'; new ResizeObserver(() => {})`,
  `const setInterval = 'other'; window[setInterval](() => {}, 1000)`,
  `const directive = { created(el) { el.addEventListener('input', () => {}) } }`,
  `const message = "setInterval(() => {}, 1000)"`,
  `// addEventListener('input', () => {})`,
])("cleanup ignores browser API lookalikes: %s", async (source) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: { "src/useResource.ts": source },
  });
  expect(result.diagnostics).toHaveLength(0);
});

test.each([
  `setInterval(() => {}, 1000)`,
  `window.setInterval(() => {}, 1000)`,
  `window['setInterval'](() => {}, 1000)`,
  `globalThis.setInterval(() => {}, 1000)`,
  `addEventListener('input', () => {})`,
  `window.addEventListener('resize', () => {})`,
  `document.addEventListener('visibilitychange', () => {})`,
  `new ResizeObserver(() => {})`,
  `new window.ResizeObserver(() => {})`,
  `new IntersectionObserver(() => {})`,
  `new WebSocket('wss://example.test')`,
])("cleanup retains browser resource evidence: %s", async (source) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: { "src/Resource.vue": `<script setup>${source}</script>` },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.code).toBe("VUE0004");
});

test.each([
  `<script>window.addEventListener('resize', () => {})</script>\n<script setup>const window = {}</script>`,
  `<script>setInterval(() => {}, 1000)</script>\n<script setup>const setInterval = () => {}</script>`,
  `<script lang="ts">new ResizeObserver(() => {})</script>\n<script setup lang="ts">const ResizeObserver = class {}</script>`,
  `<script lang="ts">interface ResizeObserver { observe(): void }</script>\n<script setup lang="ts">new ResizeObserver(() => {})</script>`,
  `<template><div /></template><script setup lang="tsx">window.addEventListener('resize', () => <div />)</script>`,
])("cleanup preserves SFC browser resource scopes: %s", async (source) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: { "src/Component.vue": source },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.code).toBe("VUE0004");
});

test.each([
  `<script>import { setInterval } from './scheduler'</script>\n<script setup>setInterval(() => {}, 1000)</script>`,
  `<script>const window = { addEventListener() {} }</script>\n<script setup>window.addEventListener('resize', () => {})</script>`,
  `<script setup>const window = { addEventListener() {} }; window.addEventListener('resize', () => {})</script>`,
])("cleanup respects SFC local resource bindings: %s", async (source) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: { "src/Component.vue": source },
  });
  expect(result.diagnostics).toHaveLength(0);
});

const tabCapture = `export function useTabCapture() {
  let stream: MediaStream | null = null
  async function start() {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true })
    const track = stream.getVideoTracks()[0]!
    track.addEventListener("ended", stop)
  }
  function stop() {
    stream?.getTracks().forEach(track => track.stop())
    stream = null
  }
  onScopeDispose(stop)
  return { start, stop }
}`;

test.each([
  ["a listener on a local object, stopped through onScopeDispose", tabCapture],
  [
    "a window listener removed by a named onScopeDispose callback",
    `export function useResize() {
  function onResize() {}
  window.addEventListener("resize", onResize)
  function stop() { window.removeEventListener("resize", onResize) }
  onScopeDispose(stop)
}`,
  ],
  [
    "a window listener removed by an auto-imported tryOnScopeDispose",
    `export function useResize() {
  function onResize() {}
  window.addEventListener("resize", onResize)
  tryOnScopeDispose(() => window.removeEventListener("resize", onResize))
}`,
  ],
  [
    "useEventListener, which removes its own listener",
    `export function useResize() { useEventListener(window, "resize", () => {}) }`,
  ],
])("cleanup accepts a Nuxt composable with %s", async (_, source) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "nuxt",
    files: { "app/composables/useResource.ts": source },
  });
  expect(result.diagnostics).toHaveLength(0);
});

test.each([
  [
    "never removes its listener",
    `export function useResize() { window.addEventListener("resize", () => {}) }`,
    "VUE0004",
  ],
  [
    "removes its listener from another composable's scope",
    `function onResize() {}
export function useResize() { window.addEventListener("resize", onResize) }
export function useOther() { onScopeDispose(() => window.removeEventListener("resize", onResize)) }`,
    "VUE0004",
  ],
] as const)("cleanup reports a Nuxt composable that %s", async (_, source, code) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "nuxt",
    files: { "app/composables/useResource.ts": source },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.code).toBe(code);
});

const helperCleanup = ({
  start = "stopWatching()",
  stop = "clearInterval(poller)\n  poller = undefined",
  caller = "watch(open, (value) => { if (value) startWatching(); else stopWatching() })",
  stopKeyword = "function",
  teardown = "onBeforeUnmount(() => {\n  stopWatching()\n})",
  acquire = "poller = setInterval(checkLanded, 3000)",
} = {}) => `<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue"
const open = ref(false)
let poller: ReturnType<typeof setInterval> | undefined
function checkLanded() {}
function startWatching() {
  ${start}
  ${acquire}
}
${stopKeyword} stopWatching() {
  ${stop}
}
${caller}
${teardown}
</script>`;

test.each(["vue", "nuxt"] as const)(
  "cleanup follows a local helper that onBeforeUnmount calls to clear an interval (%s)",
  async (framework) => {
    const result = await runProjectFixture({
      rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
      framework,
      files: { "app/components/OnboardingDemoWidget.vue": helperCleanup() },
    });
    expect(result.diagnostics).toHaveLength(0);
  },
);

test.each([
  ["if (poller !== undefined) return", 0],
  ["if (poller) return", 0],
  ["if (!open.value || poller != null) return", 0],
])("cleanup accepts a helper that returns while the interval runs: %s", async (start, count) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: { "src/components/Poller.vue": helperCleanup({ start }) },
  });
  expect(result.diagnostics).toHaveLength(count);
});

test.each([
  ["the guard checks other state", { start: "if (open.value) return" }, "VUE0058"],
  ["the guard does not exit", { start: "if (poller) console.log(poller)" }, "VUE0058"],
  ["the guard needs both conditions", { start: "if (open.value && poller) return" }, "VUE0058"],
  [
    "the guard runs only before entering the loop",
    {
      start: "if (poller) return",
      acquire:
        "for (const channel of [1, 2]) { poller = setInterval(() => checkLanded(channel), 3000) }",
    },
    "VUE0004",
  ],
  [
    "a later stop forgets the handle without clearing it",
    { start: "if (poller) return", stop: "poller = undefined" },
    "VUE0004",
  ],
] as const)("cleanup reports a guarded interval when %s", async (_, options, code) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: { "src/components/Poller.vue": helperCleanup(options) },
  });
  expect(result.diagnostics.map(({ code }) => code)).toEqual([code]);
});

test.each([
  ["getCurrentInstance", true],
  ["getCurrentScope", true],
  ["getCurrentInstance", false],
  ["getCurrentScope", false],
] as const)(
  "cleanup trusts %s only at setup registration (guard at registration: %s)",
  async (probe, atRegistration) => {
    const cleanup = atRegistration
      ? `if (${probe}()) onScopeDispose(() => clearInterval(timer))`
      : `onScopeDispose(() => { if (${probe}()) clearInterval(timer) })`;
    const result = await runProjectFixture({
      rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
      framework: "vue",
      files: {
        "src/Component.vue": `<script setup>
const timer = setInterval(() => {}, 1000)
${cleanup}
</script>`,
      },
    });
    expect(result.diagnostics.map(({ code }) => code)).toEqual(atRegistration ? [] : ["VUE0058"]);
  },
);

test.each([
  ["onMounted", "getCurrentInstance", "", false, 0],
  ["onBeforeMount", "getCurrentScope", "", false, 0],
  ["onMounted", "getCurrentScope", "await load();", false, 1],
  ["onMounted", "getCurrentInstance", "", true, 1],
] as const)(
  "%s cleanup with %s (%s, deferred probe: %s)",
  async (hook, probe, before, deferred, count) => {
    const cleanup = deferred
      ? `onScopeDispose(() => { if (${probe}()) clearInterval(timer) })`
      : `if (${probe}()) onScopeDispose(() => clearInterval(timer))`;
    const result = await runProjectFixture({
      rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
      framework: "vue",
      files: {
        "src/Component.vue": `<script setup>
${hook}(${before ? "async " : ""}() => {
  const timer = setInterval(tick, 1000)
  ${before}
  ${cleanup}
})
</script>`,
      },
    });
    expect(result.diagnostics).toHaveLength(count);
  },
);

test.each([
  ["clearInterval(poller); poller = undefined; await Promise.resolve()", 0],
  ["await Promise.resolve(); clearInterval(poller); poller = undefined", 1],
  ["for await (const item of [1]) {} clearInterval(poller); poller = undefined", 1],
] as const)(
  "watcher reuse checks when an async helper clears the interval: %s",
  async (stop, count) => {
    const result = await runProjectFixture({
      rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
      files: {
        "app/components/Poller.vue": `<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue"
const open = ref(false)
let poller: ReturnType<typeof setInterval> | undefined
async function stopWatching() { ${stop} }
watch(open, () => {
  stopWatching()
  poller = setInterval(() => {}, 3000)
})
onBeforeUnmount(stopWatching)
</script>`,
      },
    });
    expect(result.diagnostics).toHaveLength(count);
  },
);

test.each([
  ["vue", "the helper onBeforeUnmount calls does not clear it", { stop: "poller = undefined" }],
  ["vue", "the helper starts again without clearing the previous one", { start: "" }],
  [
    "nuxt",
    "setup starts it during SSR, where onBeforeUnmount never runs",
    { caller: "startWatching()" },
  ],
  [
    "vue",
    "the teardown hook registers in a function nothing calls",
    { teardown: "function registerCleanup() { onBeforeUnmount(stopWatching) }" },
  ],
  [
    "vue",
    "the helper that clears it before a restart is async",
    {
      stopKeyword: "async function",
      stop: "await Promise.resolve()\n  clearInterval(poller)\n  poller = undefined",
    },
  ],
  [
    "nuxt",
    "setup calls the watcher callback directly during SSR",
    {
      caller:
        "const onChange = (value: boolean) => { if (value) startWatching(); else stopWatching() }\nwatch(open, onChange)\nonChange(true)",
    },
  ],
] as const)("cleanup reports an interval in %s when %s", async (framework, _, options) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework,
    files: { "app/components/OnboardingDemoWidget.vue": helperCleanup(options) },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.code).toBe(
    "stop" in options && options.stop === "poller = undefined" ? "VUE0004" : "VUE0058",
  );
});

test.each([
  { body: "await load(); start()", hook: "onUnmounted" },
  { body: "if (skip) { await load(); return }; start()", hook: "onUnmounted" },
  { body: "await load(); if (disposed) return; start()", hook: "onUnmounted" },
  { body: "await load(); start()", hook: "onBeforeUnmount" },
  { body: "start()", hook: "onUnmounted", synchronous: true },
])("describes cleanup timing for $body ($hook)", async ({ body, hook, synchronous }) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: {
      "src/Late.vue": `<script setup>
import { onMounted, ${hook} } from 'vue'
let timer = null
let disposed = false
function stop() {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}
function start() {
  stop()
  timer = setInterval(tick, 1000)
}
onMounted(async () => {
  ${body}
})
${hook}(() => {
  disposed = true
  stop()
})
</script>`,
    },
  });
  expect(
    result.diagnostics.map(({ code, why, diagnostic }) => ({ code, why, fix: diagnostic.fix })),
  ).toEqual(
    synchronous
      ? []
      : [
          {
            code: "VUE0058",
            why: "Lifecycle cleanup is registered, but Doctor could not verify that this resource is acquired before teardown. If acquisition is delayed, cleanup could run first.",
            fix: "Verify that lifecycle cleanup covers this resource even if acquisition is delayed.",
          },
        ],
  );
});

test("cleanup accepts listeners that remove themselves and disposers returned to the caller", async () => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: {
      "src/useDrag.ts": `import { onMounted, onBeforeUnmount } from 'vue'
export function useDrag() {
  const start = () => {
    const onDrag = () => {}
    const cleanup = () => {
      document.removeEventListener('drag', onDrag)
      document.removeEventListener('dragend', cleanup)
    }
    document.addEventListener('drag', onDrag)
    document.addEventListener('dragend', cleanup)
  }
  return { start }
}
function registerWarning() {
  const handler = (event) => event.preventDefault()
  window.addEventListener('beforeunload', handler)
  return () => window.removeEventListener('beforeunload', handler)
}
export function useWarning() {
  let cleanup = () => {}
  onMounted(() => (cleanup = registerWarning()))
  onBeforeUnmount(() => cleanup())
  window.addEventListener('keydown', () => {})
}`,
    },
  });
  expect(result.diagnostics.map(({ code, range }) => ({ code, line: range?.line }))).toEqual([
    { code: "VUE0004", line: 23 },
  ]);
});

test.each([
  [
    "conditional listener",
    `const move = () => {}
window.addEventListener('pointermove', move)
if (props.enabled) window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move))`,
    2,
  ],
  [
    "conditional return",
    `const timer = setInterval(() => {}, 1000)
if (props.enabled) return () => clearInterval(timer)`,
    1,
  ],
  [
    "uncalled helper",
    `const move = () => {}
window.addEventListener('pointermove', move)
window.addEventListener('pointerup', () => {
  const stop = () => window.removeEventListener('pointermove', move)
})`,
    2,
  ],
  [
    "old handle snapshot",
    `let timer
const previous = timer
timer = setInterval(() => {}, 1000)
return () => clearInterval(previous)`,
    3,
  ],
  [
    "reassigned listener",
    `let move = () => {}
window.addEventListener('pointermove', move)
move = () => {}
return () => window.removeEventListener('pointermove', move)`,
    2,
  ],
  [
    "early return",
    `const timer = setInterval(() => {}, 1000)
if (props.enabled) return
return () => clearInterval(timer)`,
    1,
  ],
  [
    "conditional release",
    `const timer = setInterval(() => {}, 1000)
return () => { if (props.enabled) clearInterval(timer) }`,
    1,
  ],
  [
    "reassigned controller",
    `let controller = new AbortController()
window.addEventListener('scroll', () => {}, { signal: controller.signal })
controller = new AbortController()
return () => controller.abort()`,
    2,
  ],
  [
    "function-scoped listener reinitialized on each loop iteration",
    `for (const item of props.items) {
  var move = () => item.move()
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move))
}`,
    3,
  ],
  [
    "disposer returned by the caller of the acquiring helper",
    `function init() {
  let timer
  function applySelection() {
    timer = setInterval(() => {}, 1000)
  }
  applySelection()
  return () => clearInterval(timer)
}
return init()`,
    4,
  ],
  [
    "optional call to a mutable cleanup callback",
    `let cleanup
function endDrag() { cleanup?.() }
function startDrag() {
  const move = () => {}
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', endDrag, { once: true })
  cleanup = () => window.removeEventListener('mousemove', move)
}
return { startDrag }`,
    5,
  ],
])("cleanup keeps the warning: %s", async (_name, body, line) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: { "src/useResource.ts": `export function useResource(props) {\n${body}\n}` },
  });
  expect(result.diagnostics.map(({ range }) => range?.line)).toContain(line + 1);
});

test("cleanup does not treat an imported live binding as a fixed listener", async () => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: {
      "src/listener.ts": `export let move = () => {}
export function replaceMove() { move = () => {} }`,
      "src/useResource.ts": `import { move } from './listener'
export function useResource() {
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true })
}`,
    },
  });
  expect(result.diagnostics.map(({ range }) => range?.line)).toContain(3);
});

test("cleanup proves releases through called helpers and copies made after acquisition", async () => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: {
      "src/useResource.ts": `export function useResource(props) {
  if (!props.enabled) return
  const move = () => {}
  const up = () => {
    const stop = () => window.removeEventListener('pointermove', move)
    stop()
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  let timer
  timer = setInterval(() => {}, 1000)
  const current = timer
  return () => clearInterval(current)
}`,
    },
  });
  expect(result.diagnostics).toEqual([]);
});

test("cleanup does not credit a teardown helper that is never called", async () => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: {
      "src/Panel.vue": `<script setup>
import { onBeforeUnmount } from 'vue'
const timer = setInterval(() => {}, 1000)
onBeforeUnmount(() => {
  const stop = () => clearInterval(timer)
})
</script>`,
    },
  });
  expect(result.diagnostics.map(({ why }) => why)).toEqual([
    "This Vue scope creates a long-lived browser resource without lifecycle cleanup.",
  ]);
});

test("cleanup keeps the unverified teardown release out of VUE0004 and reports it as VUE0058", async () => {
  const files = {
    "src/components/Poll.vue": `<script setup>
import { onBeforeUnmount, watch } from 'vue'
const props = defineProps(['open'])
let timer
const controller = new AbortController()
const onScroll = () => {}
function stop() {
  if (timer) clearInterval(timer)
}
watch(() => props.open, async (open) => {
  if (!open) return
  await Promise.resolve()
  timer = setInterval(() => {}, 1000)
  window.addEventListener('scroll', onScroll, { signal: controller.signal })
})
onBeforeUnmount(() => {
  stop()
  controller.abort()
})
</script>`,
  };
  const required = await runRuleFixture({ rule: requireLifecycleCleanup, framework: "vue", files });
  expect(required.diagnostics).toEqual([]);
  const verified = await runRuleFixture({ rule: verifyLifecycleCleanup, framework: "vue", files });
  expect(
    verified.diagnostics.map(({ code, range, why }) => ({ code, line: range?.line, why })),
  ).toEqual([
    {
      code: "VUE0058",
      line: 13,
      why: "Lifecycle cleanup may release this handle, but Doctor could not verify that it releases every acquisition or that it runs on every path.",
    },
    {
      code: "VUE0058",
      line: 14,
      why: "Lifecycle cleanup may release this handle, but Doctor could not verify that it releases every acquisition or that it runs on every path.",
    },
  ]);
});

const escapeHandlerComponent = (teardown: string) => `<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
let escapeHandler: ((event: KeyboardEvent) => void) | null = null
onMounted(() => {
  escapeHandler = (event: KeyboardEvent) => {}
  addEventListener('keydown', escapeHandler)
})
onUnmounted(() => {
  ${teardown}
})
</script>`;

test("cleanup credits a listener removed behind a check of its own handler (capgo DialogV2.vue:195)", async () => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: {
      "src/Dialog.vue": escapeHandlerComponent(
        "if (escapeHandler) {\n    removeEventListener('keydown', escapeHandler)\n    escapeHandler = null\n  }",
      ),
    },
  });
  expect(result.diagnostics).toHaveLength(0);
});

const handlerDeclaration = "let handler: (() => void) | null = null";
const handlerHooks = `onMounted(() => {
  handler = () => {}
  window.addEventListener('keydown', handler)
})
onUnmounted(() => {
  if (handler) {
    window.removeEventListener('keydown', handler)
    handler = null
  }
})`;

test.each([
  [
    "shared by composable calls",
    {
      "src/useKeyboard.ts": `import { onMounted, onUnmounted } from 'vue'
${handlerDeclaration}
export function useKeyboard() {
  ${handlerHooks}
}`,
    },
    ["VUE0058"],
  ],
  [
    "declared in a composable call",
    {
      "src/useKeyboard.ts": `import { onMounted, onUnmounted } from 'vue'
export function useKeyboard() {
  ${handlerDeclaration}
  ${handlerHooks}
}`,
    },
    [],
  ],
  [
    "shared by SFC instances",
    {
      "src/Dialog.vue": `<script lang="ts">
${handlerDeclaration}
</script>
<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
${handlerHooks}
</script>`,
    },
    ["VUE0058"],
  ],
] as const)("cleanup checks whether the listener binding is %s", async (_, files, codes) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files,
  });
  expect(result.diagnostics.map(({ code }) => code)).toEqual(codes);
});

test("cleanup still reports a listener removed behind an unrelated check", async () => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: {
      "src/Dialog.vue": escapeHandlerComponent(
        "if (isOpen.value) {\n    removeEventListener('keydown', escapeHandler)\n  }",
      ),
    },
  });
  expect(result.diagnostics.map(({ code }) => code)).toEqual(["VUE0058"]);
});

test.each([
  ["setup checks the handler before mount", "", "if (escapeHandler) ", ""],
  ["an earlier teardown clears the handler", "onUnmounted(() => { escapeHandler = null })", "", ""],
  ["teardown clears the handler between guard and removal", "", "", "escapeHandler = null"],
])("cleanup still reports when %s", async (_case, earlierTeardown, registrationGuard, write) => {
  const result = await runProjectFixture({
    rules: [requireLifecycleCleanup, verifyLifecycleCleanup],
    framework: "vue",
    files: {
      "src/Dialog.vue": `<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
let escapeHandler: ((event: KeyboardEvent) => void) | null = null
${earlierTeardown}
${registrationGuard}onUnmounted(() => {
  if (escapeHandler) {
    ${write}
    removeEventListener('keydown', escapeHandler)
  }
})
onMounted(() => {
  escapeHandler = (event: KeyboardEvent) => {}
  addEventListener('keydown', escapeHandler)
})
</script>`,
    },
  });
  expect(result.diagnostics.map(({ code }) => code)).toEqual(["VUE0058"]);
});

const rootListener = `<script setup lang="ts">
import { onMounted } from 'vue'
onMounted(() => {
  window.addEventListener('resize', () => {})
})
</script>`;

test.each([
  ["vue", "src/App.vue", rootListener],
  [
    "vue",
    "App.vue",
    `<script>export default { mounted() { window.addEventListener('resize', () => {}) } }</script>`,
  ],
  [
    "nuxt",
    "app/plugins/resize.ts",
    `export default defineNuxtPlugin(() => {
      if (import.meta.client) window.addEventListener('resize', () => {})
    })`,
  ],
] as const)("cleanup skips app-lifetime %s file %s", async (framework, file, source) => {
  const result = await runRuleFixture({
    rule: requireLifecycleCleanup,
    framework,
    files: { [file]: source },
  });
  expect(result.diagnostics).toHaveLength(0);
});

test.each([
  ["vue", "src/components/App.vue", rootListener],
  ["vue", "src/components/Header.vue", rootListener],
  ["nuxt", "app/components/Header.vue", rootListener],
  ["nuxt", "app/app.vue", rootListener],
  [
    "nuxt",
    "app.vue",
    `<script setup>
     if (import.meta.client) window.addEventListener('resize', () => {})
     </script>`,
  ],
] as const)("cleanup still reports a listener in %s file %s", async (framework, file, source) => {
  const result = await runRuleFixture({
    rule: requireLifecycleCleanup,
    framework,
    files: { [file]: source },
  });
  expect(result.diagnostics.map((item) => item.code)).toEqual(["VUE0004"]);
});

test.each([
  [
    "nuxt",
    "app/plugins/poll.ts",
    `export default defineNuxtPlugin(() => {
      if (import.meta.client) window.addEventListener('resize', () => {})
      if (import.meta.server) setInterval(() => {}, 1000)
    })`,
  ],
  [
    "nuxt",
    "app/plugins/resize.ts",
    `export default defineNuxtPlugin(() => {
       if (import.meta.client) window.addEventListener('resize', () => {})
     })
     export function useResize() { window.addEventListener('resize', () => {}) }`,
  ],
  [
    "nuxt",
    "app/plugins/global.ts",
    `export default defineNuxtPlugin(() => {
      if (import.meta.server) globalThis.addEventListener('message', () => {})
    })`,
  ],
  [
    "vue",
    "src/App.vue",
    `<script setup>
     import { onMounted } from 'vue'
     onMounted(() => { window.addEventListener('resize', () => {}) })
     function register() { window.addEventListener('resize', () => {}) }
     </script>
     <template><button @click="register">Register</button></template>`,
  ],
  [
    "vue",
    "src/App.vue",
    `<script setup>
     import { onMounted } from 'vue'
     onMounted(() => {
       for (const type of ['focus', 'blur']) window.addEventListener(type, () => {})
     })
     </script>`,
  ],
  ["nuxt", "app/app.vue", `<script setup>setInterval(() => {}, 1000)</script>`],
] as const)(
  "cleanup still reports non-app-lifetime resources in %s file %s",
  async (framework, file, source) => {
    const result = await runRuleFixture({
      rule: requireLifecycleCleanup,
      framework,
      files: { [file]: source },
    });
    expect(result.diagnostics.map((item) => item.code)).toEqual(["VUE0004"]);
  },
);

const disposerInit = (tail: string) => `import { watch } from 'vue'
export async function init(state) {
  await load()
  if (start() !== 0) {
    throw new Error('failed to start')
  }
  let timer
  const apply = () => {
    clearInterval(timer)
    timer = setInterval(() => {}, 1000)
  }
  apply()
  const stopWatching = watch(() => state.selected, apply)
  ${tail}
}`;

test.each([
  ["opposite if branches", "if (fast) start(100); else start(1000)", []],
  ["a conditional expression", "fast ? start(100) : start(1000)", []],
  ["sequential calls", "start(100); start(1000)", ["VUE0004"]],
  ["sequential calls with caller cleanup", "start(100); clearInterval(timer); start(1000)", []],
  [
    "a break skipping cleanup in a do loop",
    "start(100); do { if (fast) break; clearInterval(timer) } while (false); start(1000)",
    ["VUE0004"],
  ],
  [
    "a labeled break skipping caller cleanup",
    "start(100); cleanup: { if (fast) break cleanup; clearInterval(timer) } start(1000)",
    ["VUE0004"],
  ],
  [
    "a break skipping cleanup in a do loop condition",
    "start(100); do { if (fast) break } while ((clearInterval(timer), false)); start(1000)",
    ["VUE0004"],
  ],
  [
    "a continue skipping cleanup before a do loop exits",
    "start(100); do { if (fast) continue; clearInterval(timer) } while (false); start(1000)",
    ["VUE0004"],
  ],
  [
    "a break that does not skip caller cleanup",
    "start(100); cleanup: { do { if (fast) break } while (false); clearInterval(timer) } start(1000)",
    [],
  ],
  [
    "a continue that skips cleanup only when it also skips the call",
    "for (const delay of speeds) { if (fast) continue; clearInterval(timer); start(delay) }",
    [],
  ],
  [
    "a loop with caller cleanup",
    "for (const delay of speeds) { clearInterval(timer); start(delay) }",
    [],
  ],
  ["a loop without caller cleanup", "for (const delay of speeds) { start(delay) }", ["VUE0004"]],
  [
    "conditional caller cleanup",
    "for (const delay of speeds) { if (fast) clearInterval(timer); start(delay) }",
    ["VUE0004"],
  ],
  [
    "cleanup before the loop only",
    "clearInterval(timer); for (const delay of speeds) { start(delay) }",
    ["VUE0004"],
  ],
  [
    "cleanup before only the first of two calls in a loop",
    "for (const delay of speeds) { clearInterval(timer); start(delay); start(1000) }",
    ["VUE0004"],
  ],
  [
    "cleanup before each of two calls in a loop",
    "for (const delay of speeds) { clearInterval(timer); start(delay); clearInterval(timer); start(1000) }",
    [],
  ],
  [
    "cleanup outside the innermost loop",
    "for (const delays of speeds) { clearInterval(timer); for (const delay of delays) start(delay) }",
    ["VUE0004"],
  ],
  [
    "opposite branches in a loop",
    "for (const fast of speeds) { if (fast) start(100); else start(1000) }",
    ["VUE0004"],
  ],
])("cleanup checks the returned disposer for %s", async (_name, calls, expectedCodes) => {
  const result = await runRuleFixture({
    rule: requireLifecycleCleanup,
    framework: "vue",
    files: {
      "src/polling.ts": `export function usePolling(fast, speeds) {
        let timer
        function start(delay) { timer = setInterval(() => {}, delay) }
        ${calls}
        return () => clearInterval(timer)
      }`,
    },
  });
  expect(result.diagnostics.map(({ code }) => code)).toEqual(expectedCodes);
});

test("cleanup credits a disposer that a named function returns to its caller", async () => {
  const result = await runRuleFixture({
    rule: requireLifecycleCleanup,
    framework: "vue",
    files: {
      "src/visualizer.ts": disposerInit(`return () => { clearInterval(timer); stopWatching() }`),
    },
  });
  expect(result.diagnostics).toHaveLength(0);
});

test("cleanup reports a restarted interval when the returned function never clears it", async () => {
  const result = await runRuleFixture({
    rule: requireLifecycleCleanup,
    framework: "vue",
    files: { "src/visualizer.ts": disposerInit(`return () => { stopWatching() }`) },
  });
  expect(result.diagnostics.map((item) => item.code)).toEqual(["VUE0004"]);
});

test.each([
  [
    "watch discards the acquiring function's return",
    `import { watch } from 'vue'
function start() {
  const timer = setInterval(() => {}, 1000)
  return () => clearInterval(timer)
}
watch(source, start)`,
  ],
  [
    "the disposer is returned only from a mount callback",
    `import { onMounted } from 'vue'
export function useTimer() {
  const timer = setInterval(() => {}, 1000)
  onMounted(() => { return () => clearInterval(timer) })
}`,
  ],
  [
    "a throw follows the call to a hoisted acquiring helper",
    `import { watch } from 'vue'
export function init(state) {
  let timer
  apply()
  if (state.failed) throw new Error('failed to start')
  const stopWatching = watch(() => state.selected, apply)
  return () => { clearInterval(timer); stopWatching() }
  function apply() {
    clearInterval(timer)
    timer = setInterval(() => {}, 1000)
  }
}`,
  ],
  [
    "a watcher replaces the interval without clearing the previous one",
    disposerInit(`return () => { clearInterval(timer); stopWatching() }`).replace(
      "clearInterval(timer)\n",
      "",
    ),
  ],
])("cleanup reports a leaked interval when %s", async (_name, source) => {
  const result = await runRuleFixture({
    rule: requireLifecycleCleanup,
    framework: "vue",
    files: { "src/visualizer.ts": source },
  });
  expect(result.diagnostics.map((item) => item.code)).toEqual(["VUE0004"]);
});

test.each([
  [
    "a stop() helper that nothing calls",
    `let t
function stop() { clearInterval(t) }
t = setInterval(() => {}, 1000)`,
  ],
  [
    "a stored remover that nothing calls",
    `const handler = () => {}
window.addEventListener('resize', handler)
const off = () => window.removeEventListener('resize', handler)`,
  ],
])("cleanup reports %s", async (_name, body) => {
  const result = await runRuleFixture({
    rule: requireLifecycleCleanup,
    framework: "vue",
    files: { "src/Chart.vue": `<script setup>\n${body}\n</script>` },
  });
  expect(result.diagnostics.map((item) => item.code)).toEqual(["VUE0004"]);
});

test.each([
  `let t
function stop() { if (t) clearInterval(t); t = undefined }
function start() { stop(); t = setInterval(() => {}, 1000) }
onMounted(start)
onBeforeUnmount(stop)`,
  `const handler = () => {}
window.addEventListener('resize', handler)
const off = () => window.removeEventListener('resize', handler)
onBeforeUnmount(() => off())`,
])("cleanup credits a stop helper or stored remover called on unmount: %s", async (body) => {
  const result = await runRuleFixture({
    rule: requireLifecycleCleanup,
    framework: "vue",
    files: {
      "src/Chart.vue": `<script setup>\nimport { onBeforeUnmount, onMounted } from 'vue'\n${body}\n</script>`,
    },
  });
  expect(result.diagnostics).toHaveLength(0);
});

test("VUE0004 is part of the strict preset only", () => {
  expect(vueRulePack.presets.recommended).not.toContain(requireLifecycleCleanup.meta.id);
  expect(vueRulePack.presets.strict).toContain(requireLifecycleCleanup.meta.id);
});
