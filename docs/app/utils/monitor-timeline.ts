export type MonitorSeverity = "blocker" | "error" | "warn" | "info";
export type MonitorTone = MonitorSeverity | "ok";

export const MONITOR_SEVERITIES: readonly MonitorSeverity[] = ["blocker", "error", "warn", "info"];
export const MONITOR_ROWS = [
  ["blockers", "blocker"],
  ["errors", "error"],
  ["warnings", "warn"],
  ["info", "info"],
] as const;

type Fix = readonly [count: number, at: number];
type Finding = readonly [
  code: string,
  severity: MonitorSeverity,
  title: string,
  confidence: string,
  fixes: readonly Fix[],
];

const BUILD_REPORT: readonly Finding[] = [
  [
    "VITE0005",
    "blocker",
    "Do not expose secrets through Vite define",
    "heuristic-medium",
    [[1, 13250]],
  ],
  [
    "VITE0009",
    "blocker",
    "Do not read secret-looking env vars in client code",
    "heuristic-medium",
    [[12, 13250]],
  ],
  ["VUE0009", "blocker", "Restrict v-html to trusted HTML", "heuristic-low", [[6, 14050]]],
  ["PINIA0001", "error", "Give every Pinia store a unique id", "heuristic-medium", [[8, 14850]]],
  [
    "PINIA0003",
    "error",
    "Don't let setup stores read each other's state during setup",
    "heuristic-high",
    [[3, 14850]],
  ],
  [
    "PINIA0005",
    "error",
    "Destructure store state and getters through storeToRefs()",
    "heuristic-high",
    [[1, 14850]],
  ],
  ["TS0004", "error", "Do not let callers invent result types", "proven", [[12, 17250]]],
  [
    "TS0005",
    "error",
    "Validate deserialized values before typing them",
    "heuristic-high",
    [
      [6, 18050],
      [12, 17250],
    ],
  ],
  [
    "VITE0031",
    "error",
    "Do not pass every loaded env variable to define",
    "heuristic-high",
    [[1, 26850]],
  ],
  ["VUE0004", "error", "Clean up lifecycle resources", "heuristic-medium", [[10, 18850]]],
  ["VUE0006", "error", "Use .value when refs are operands", "proven", [[8, 15650]]],
  ["VUE0027", "error", "Do not mutate props", "proven", [[6, 16450]]],
  [
    "VUE0028",
    "error",
    "Keep computed getters pure and synchronous",
    "heuristic-high",
    [[8, 15650]],
  ],
  [
    "VUE0029",
    "error",
    "Do not read v-for variables in v-if on the same element",
    "proven",
    [[6, 16450]],
  ],
  ["VUE0053", "error", "Route redirects must not form a cycle", "proven", [[3, 18850]]],
  [
    "DS0002",
    "warn",
    "Use design-system color tokens",
    "heuristic-medium",
    [
      [10, 21250],
      [36, 20450],
    ],
  ],
  ["DS0003", "warn", "Avoid arbitrary Tailwind values", "heuristic-high", [[12, 22050]]],
  ["DS0004", "warn", "Avoid inline styles", "heuristic-high", [[8, 20450]]],
  [
    "PINIA0007",
    "warn",
    "Return every ref and reactive() a setup store changes",
    "heuristic-high",
    [[8, 24450]],
  ],
  ["TS0001", "warn", "Do not chain type assertions", "proven", [[6, 25250]]],
  [
    "TS0008",
    "warn",
    "Explain necessary type assertions",
    "proven",
    [
      [6, 25250],
      [6, 18050],
      [12, 17250],
    ],
  ],
  [
    "TS0015",
    "warn",
    "Do not look up runtime keys in plain-object records",
    "heuristic-medium",
    [[6, 25250]],
  ],
  [
    "VITE0006",
    "warn",
    "Type custom Vite define globals",
    "heuristic-medium",
    [
      [1, 26850],
      [1, 13250],
    ],
  ],
  ["VITE0011", "warn", "Type Vite environment variables", "heuristic-medium", [[12, 19650]]],
  [
    "VUE0022",
    "warn",
    "Require explicit button type",
    "proven",
    [
      [22, 22850],
      [6, 22050],
    ],
  ],
  ["VUE0037", "warn", "Remove props the component never reads", "heuristic-high", [[10, 23650]]],
  [
    "DS0007",
    "info",
    "Use the project's component instead of a raw element",
    "proven",
    [
      [24, 28450],
      [4, 27650],
    ],
  ],
  [
    "PINIA0002",
    "info",
    "Name store composables after their id",
    "proven",
    [
      [2, 30050],
      [6, 29250],
      [4, 14850],
    ],
  ],
  ["TS0012", "info", "Review adjacent eager array transformations", "proven", [[8, 30050]]],
  [
    "VITE0007",
    "info",
    "Remove unused Vite define constants",
    "heuristic-medium",
    [
      [1, 26850],
      [1, 13250],
    ],
  ],
  ["VUE0017", "info", "Prefer useTemplateRef for template refs", "heuristic-high", [[8, 30050]]],
  ["VUE0023", "info", "Prefer same-name prop shorthand", "proven", [[6, 30050]]],
  ["VUE0039", "info", "Remove props no caller passes", "heuristic-medium", [[6, 23650]]],
];

// Findings the build did not print and the first watch summary adds.
const WATCH_ADDED: readonly (readonly [
  code: string,
  severity: MonitorSeverity,
  fixes: readonly Fix[],
])[] = [
  ["PINIA0005", "error", [[7, 14850]]],
  ["PINIA0006", "warn", [[6, 24450]]],
];

const SAVED_FILES = [
  "vite.config.ts",
  "src/components/RefundNotes.vue",
  "src/stores/vendorSession.ts",
  "src/components/ShipmentBadge.vue",
  "src/components/RefundNotes.vue",
  "src/lib/api/order.ts",
  "src/lib/guestToken.ts",
  "src/router.ts",
  "src/lib/api/refund.ts",
  "src/components/OrderBadge.vue",
  "src/views/RefundView.vue",
  "src/components/InvoiceNotes.vue",
  "src/views/RefundView.vue",
  "src/components/SupplierCard.vue",
  "src/lib/couponTracker.ts",
  "src/lib/customerToken.ts",
  "src/lib/guestToken.ts",
  "vite.config.ts",
  "src/components/OrderNotes.vue",
  "src/views/RefundView.vue",
  "src/stores/categoryDraft.ts",
  "src/views/RefundView.vue",
];

const SECTION_LABELS: Record<MonitorSeverity, string> = {
  blocker: "Blockers",
  error: "Errors",
  warn: "Warnings",
  info: "Info",
};
const COUNT_CLASS: Record<MonitorSeverity, string> = {
  blocker: "b",
  error: "e",
  warn: "w",
  info: "i",
};

const FIRST_SECTION_AT = 1900;
const REPORT_STEP = 150;
const WATCH_COMMAND_AT = 9250;
const SUMMARY_AT = 11450;
const FIRST_RERUN_AT = 13130;
const SAVE_STEP = 800;
const SUMMARY_DELAY = 120;

export const MONITOR_START = WATCH_COMMAND_AT;
export const MONITOR_ENTER = 10750;
export const MONITOR_FADE = 500;

export interface MonitorDiagnostic {
  code: string;
  sev: MonitorSeverity;
  at: number;
  fixed: number;
}

export interface MonitorToken {
  code: string;
  sev: MonitorSeverity;
  total: number;
  gone: number;
  /** Open count from each time on, as [count, at]. */
  steps: readonly (readonly [number, number])[];
}

export interface MonitorLine {
  kind: "plain" | "head" | "doctor" | "codes";
  cls: string;
  at: number;
  until: number;
  gone: number;
  text: string;
  code?: string;
  typed?: { text: string; from: number; to: number };
  cursorUntil?: number;
  dim?: string;
  parts?: readonly { text: string; cls?: string }[];
  tokens?: readonly MonitorToken[];
}

function plain(cls: string, at: number, text: string, until = Infinity): MonitorLine {
  return { kind: "plain", cls, at, until, gone: Infinity, text };
}

function expand(code: string, sev: MonitorSeverity, at: number, fixes: readonly Fix[]) {
  return fixes.flatMap(([count, fixed]) =>
    Array.from({ length: count }, () => ({ code, sev, at, fixed })),
  );
}

function sum(fixes: readonly Fix[]) {
  return fixes.reduce((total, [count]) => total + count, 0);
}

function lastFix(fixes: readonly Fix[]) {
  return Math.max(...fixes.map(([, at]) => at));
}

function buildTimeline() {
  const lines: MonitorLine[] = [
    {
      ...plain("cmd", 0, "$ ", Infinity),
      typed: { text: "npx vite build", from: 300, to: 900 },
      cursorUntil: 1050,
    },
    plain("dim", 1050, "vite v8.4.1 building client environment for production..."),
    plain("dim", 1250, "transforming..."),
    plain("fail", 1600, "✗ Build failed in 1.45s"),
    plain("dim", 1660, "error during build:"),
    plain("res", 1720, "[plugin vite-doctor]"),
  ];
  const diag: MonitorDiagnostic[] = [];

  let at = FIRST_SECTION_AT;
  for (const sev of MONITOR_SEVERITIES) {
    const report = BUILD_REPORT.filter((f) => f[1] === sev);
    lines.push({
      ...plain(
        `sec ${sev}`,
        at,
        `${SECTION_LABELS[sev]} (${report.reduce((n, f) => n + sum(f[4]), 0)})`,
      ),
      gone: Math.max(...report.map((f) => lastFix(f[4]))),
    });
    at += REPORT_STEP;
    for (const [code, , title, confidence, fixes] of report) {
      const count = sum(fixes);
      lines.push({
        ...plain(`head ${sev}`, at, `${code}  `),
        kind: "head",
        code,
        gone: lastFix(fixes),
        dim: `${title} · ${count} ${count === 1 ? "Diagnostic" : "Diagnostics"} · ${confidence}`,
      });
      diag.push(...expand(code, sev, at, fixes));
      at += REPORT_STEP;
    }
  }
  for (const [code, sev, fixes] of WATCH_ADDED) diag.push(...expand(code, sev, SUMMARY_AT, fixes));

  const clean = Math.max(...diag.map((d) => d.fixed));
  const edges = [...new Set(diag.flatMap((d) => [d.at, d.fixed]))].sort((a, b) => a - b);
  const openAt = createOpenCounter(diag, edges);

  lines.push({
    ...plain("cmd doctor", WATCH_COMMAND_AT, "$ "),
    kind: "doctor",
    typed: { text: "npx vite-doctor . --watch", from: WATCH_COMMAND_AT, to: MONITOR_ENTER },
    cursorUntil: SUMMARY_AT,
  });

  const rerunAt = (i: number) => FIRST_RERUN_AT + i * SAVE_STEP;
  const nextRerun = (i: number) => (i < SAVED_FILES.length ? rerunAt(i) : Infinity);
  SAVED_FILES.forEach((file, i) =>
    lines.push(
      plain("rerun", rerunAt(i), `[vite-doctor] ${file} changed, rerunning`, nextRerun(i + 1)),
    ),
  );
  const summaryTimes = [SUMMARY_AT, ...SAVED_FILES.map((_, i) => rerunAt(i) + SUMMARY_DELAY)];
  summaryTimes.forEach((time, i) => {
    const counts = MONITOR_ROWS.map(([label, sev]) => ({
      text: `${openAt(time, sev)} ${label}`,
      sev,
      n: openAt(time, sev),
    }));
    lines.push({
      ...plain(time === clean ? "count clean" : "count", time, "  ", nextRerun(i)),
      parts: counts.flatMap(({ text, sev, n }, j) => [
        ...(j ? [{ text: ", " }] : []),
        n ? { text, cls: COUNT_CLASS[sev] } : { text },
      ]),
    });
  });

  const totals = new Map<string, { sev: MonitorSeverity; fixes: Fix[] }>();
  for (const [code, sev, , , fixes] of BUILD_REPORT) totals.set(code, { sev, fixes: [...fixes] });
  for (const [code, sev, fixes] of WATCH_ADDED) {
    const known = totals.get(code);
    if (known) known.fixes.push(...fixes);
    else totals.set(code, { sev, fixes: [...fixes] });
  }
  const tokens = MONITOR_SEVERITIES.flatMap((sev) =>
    [...totals]
      .filter(([, t]) => t.sev === sev)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([code, t]): MonitorToken => {
        const total = sum(t.fixes);
        const times = [...new Set(t.fixes.map(([, time]) => time))].sort((a, b) => a - b);
        let open = total;
        const steps: [number, number][] = [[total, SUMMARY_AT]];
        for (const time of times) {
          open -= t.fixes
            .filter(([, fixedAt]) => fixedAt === time)
            .reduce((n, [count]) => n + count, 0);
          steps.push([open, time]);
        }
        return { code, sev, total, gone: lastFix(t.fixes), steps };
      }),
  );
  lines.push({ ...plain("codes", SUMMARY_AT, "  Codes: ", clean), kind: "codes", tokens });

  return { lines, diag, edges, clean, openAt };
}

function createOpenCounter(diag: readonly MonitorDiagnostic[], edges: readonly number[]) {
  const tables = new Map<MonitorSeverity | undefined, number[]>(
    [undefined, ...MONITOR_SEVERITIES].map((sev) => [
      sev,
      edges.map(
        (edge) =>
          diag.filter((d) => d.at <= edge && d.fixed > edge && (!sev || d.sev === sev)).length,
      ),
    ]),
  );
  return (l: number, sev?: MonitorSeverity) => {
    let lo = 0;
    let hi = edges.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (edges[mid]! <= l) lo = mid + 1;
      else hi = mid;
    }
    return lo ? tables.get(sev)![lo - 1]! : 0;
  };
}

const timeline = buildTimeline();

export const MONITOR_LINES: readonly MonitorLine[] = timeline.lines;
export const MONITOR_CLEAN = timeline.clean;
export const MONITOR_LOOP = timeline.clean + 4400;
export const MONITOR_STILL_AT = timeline.clean + 2600;

export interface MonitorBeat {
  t: number;
  code: string;
  sev: MonitorTone;
  amp: number;
  label?: boolean;
}

export interface MonitorWave {
  (l: number): number;
  sev(l: number): MonitorTone | undefined;
}

const DT = 2;
const AMP: Record<MonitorSeverity, number> = { blocker: 1.25, error: 1.05, warn: 0.75, info: 0.5 };
const SEV_INDEX: Record<MonitorTone, number> = { blocker: 1, error: 2, warn: 3, info: 4, ok: 5 };
const TONES: readonly (MonitorTone | undefined)[] = [undefined, ...MONITOR_SEVERITIES, "ok"];

const gauss = (u: number, c: number, s: number) => Math.exp(-0.5 * ((u - c) / s) ** 2);
const spike = (u: number) =>
  1.1 * gauss(u, 0, 11) - 0.62 * gauss(u, 28, 13) + 0.2 * gauss(u, 250, 60);
const sinus = (u: number) =>
  0.1 * gauss(u, -170, 30) -
  0.08 * gauss(u, -40, 12) +
  gauss(u, 0, 16) -
  0.28 * gauss(u, 38, 14) +
  0.24 * gauss(u, 290, u < 290 ? 64 : 48);
const shake = (l: number, n: number, s: number) =>
  n * 0.03 * (Math.sin(l / 37 + s) + 0.6 * Math.sin(l / 23 + 1 + s));

function sampleWave(beats: readonly MonitorBeat[], noise: (l: number) => number): MonitorWave {
  const n = MONITOR_LOOP / DT;
  const values = new Float32Array(n);
  const tones = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const l = i * DT;
    values[i] = noise(l);
    let best = 0;
    for (const b of beats) {
      const u = l - b.t;
      if (u <= -300) break;
      if (u >= 520) continue;
      const v = b.amp * (b.code === "sinus" ? sinus(u) : spike(u));
      values[i] += v;
      if (Math.abs(v) > 0.05 && Math.abs(v) > best) {
        best = Math.abs(v);
        tones[i] = SEV_INDEX[b.sev];
      }
    }
  }
  const index = (l: number) => Math.max(0, Math.min(n - 2, l / DT));
  const wave = (l: number) => {
    const f = index(l);
    const i = Math.floor(f);
    return values[i]! + (values[i + 1]! - values[i]!) * (f - i);
  };
  wave.sev = (l: number) => TONES[tones[Math.floor(index(l))]!];
  return wave;
}

export function createMonitorTrace() {
  const { diag, edges, clean, openAt } = timeline;
  const loop = MONITOR_LOOP;
  const MIN = 320; // no two beats closer than this, however many codes come out

  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  const arrivals = [...new Map(diag.map((d) => [d.code + d.at, d])).values()].sort(
    (a, b) => a.at - b.at,
  );
  const beats: MonitorBeat[] = [];
  let k = 0;
  let lastLabel = -1e9;
  let a = 0;
  const push = (t: number, d: MonitorDiagnostic) => {
    const label = t - lastLabel >= 620;
    if (label) lastLabel = t;
    beats.push({ t, code: d.code, sev: d.sev, amp: AMP[d.sev] * (0.85 + 0.3 * rnd()), label });
  };
  for (let t = arrivals[0]!.at + 40; t < clean;) {
    const f = openAt(t) / diag.length;
    const next = t + Math.max(MIN, (1000 - 600 * f) * (1 + (rnd() - 0.5) * 0.5 * f));
    while (a < arrivals.length && arrivals[a]!.at + 40 < t + MIN) a++;
    if (a < arrivals.length && arrivals[a]!.at + 40 < next) {
      t = arrivals[a]!.at + 40;
      push(t, arrivals[a++]!);
      continue;
    }
    t = next;
    const now = diag.filter((d) => d.at <= t && d.fixed > t);
    if (now.length) push(t, now[k++ % now.length]!);
  }
  const sinusBeats: MonitorBeat[] = [];
  for (let t = clean; t < loop; t += 950) sinusBeats.push({ t, code: "sinus", sev: "ok", amp: 1 });
  beats.push(...sinusBeats);

  const primary = sampleWave(beats, (l) => shake(l, openAt(l) / diag.length, 0));
  // The main trace skips nearby events. A severity row must still beat when its own count changes.
  const bars = MONITOR_ROWS.map(([, sev]) => {
    const findings = diag.filter((d) => d.sev === sev);
    const sevEdges = [...new Set(findings.flatMap((d) => [d.at, d.fixed]))].sort((x, y) => x - y);
    const activity = (t: number) => openAt(t, sev) / findings.length;
    const own: MonitorBeat[] = [];
    for (let i = 0; i < sevEdges.length; i++) {
      const count = activity(sevEdges[i]!);
      if (!count) continue;
      const period = 1000 - 600 * count;
      for (let t = sevEdges[i]! + 40; t < sevEdges[i + 1]!; t += period) {
        if (t > sevEdges[i]! + 40 && sevEdges[i + 1]! - t < 140) break;
        own.push({ t, code: sev, sev, amp: AMP[sev] * (0.85 + 0.3 * rnd()) });
      }
    }
    return sampleWave([...own, ...sinusBeats], (t) => shake(t, activity(t), 3));
  });

  const lastBeat = (l: number, code?: string) => {
    let found = -Infinity;
    for (const b of beats) {
      if (b.t > l) break;
      if (!code || b.code === code) found = b.t;
    }
    return found;
  };
  const lastChange = (l: number) => {
    let found = -Infinity;
    for (const edge of edges) {
      if (edge > l) break;
      found = edge;
    }
    return found;
  };
  const worst = (l: number) => MONITOR_SEVERITIES.find((s) => openAt(l, s));

  return { beats, primary, bars, openAt, lastBeat, lastChange, worst };
}
