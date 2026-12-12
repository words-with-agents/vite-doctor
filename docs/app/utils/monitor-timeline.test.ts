import { expect, test } from "vite-plus/test";
import {
  MONITOR_CLEAN,
  MONITOR_LINES,
  MONITOR_LOOP,
  createMonitorTrace,
} from "./monitor-timeline.js";

const summaries = MONITOR_LINES.filter((line) => line.cls.startsWith("count"));
const text = (line: (typeof MONITOR_LINES)[number]) =>
  (line.parts ?? []).map((part) => part.text).join("");

test("the monitor prints a summary that matches the open diagnostics at its time", () => {
  const { openAt } = createMonitorTrace();
  for (const line of summaries) {
    expect(text(line)).toBe(
      `${openAt(line.at, "blocker")} blockers, ${openAt(line.at, "error")} errors, ` +
        `${openAt(line.at, "warn")} warnings, ${openAt(line.at, "info")} info`,
    );
  }
  expect(text(summaries[0]!)).toBe("19 blockers, 91 errors, 168 warnings, 70 info");
  expect(text(summaries.at(-1)!)).toBe("0 blockers, 0 errors, 0 warnings, 0 info");
  expect(openAt(MONITOR_CLEAN)).toBe(0);
});

test("each rerun and summary replaces the one before it", () => {
  const reruns = MONITOR_LINES.filter((line) => line.cls === "rerun");
  reruns.forEach((line, i) => expect(line.until).toBe(reruns[i + 1]?.at ?? Infinity));
  summaries.forEach((line, i) => expect(line.until).toBe(reruns[i]?.at ?? Infinity));
  expect(summaries).toHaveLength(reruns.length + 1);
});

test("the Codes line counts every diagnostic and fixes them all by the clean summary", () => {
  const codes = MONITOR_LINES.find((line) => line.kind === "codes")!;
  expect(codes.tokens!.reduce((total, token) => total + token.total, 0)).toBe(348);
  for (const token of codes.tokens!) expect(token.steps.at(-1)).toEqual([0, token.gone]);
});

test("the trace is deterministic and loops after the clean pulse", () => {
  const first = createMonitorTrace();
  const second = createMonitorTrace();
  expect(second.beats).toEqual(first.beats);
  expect(first.beats.some((beat) => beat.sev === "ok" && beat.t >= MONITOR_CLEAN)).toBe(true);
  expect(Math.max(...first.beats.map((beat) => beat.t))).toBeLessThan(MONITOR_LOOP);
  const spikes = first.beats.filter((beat) => beat.sev !== "ok");
  for (let i = 1; i < spikes.length; i++)
    expect(spikes[i]!.t - spikes[i - 1]!.t).toBeGreaterThanOrEqual(320);
});

test("every active severity draws its own pulse, then goes quiet when cleared", () => {
  const { bars } = createMonitorTrace();
  const peak = (row: number, start: number) =>
    Math.max(...Array.from({ length: 1000 }, (_, ms) => Math.abs(bars[row]!(start + ms))));
  for (const row of [0, 1, 2, 3]) expect(peak(row, 8500)).toBeGreaterThan(0.5);
  expect(peak(0, 15500)).toBe(0);
  expect(peak(1, 15500)).toBeGreaterThan(0.5);
});
