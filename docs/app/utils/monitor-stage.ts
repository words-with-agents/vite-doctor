import {
  MONITOR_CLEAN,
  MONITOR_ENTER,
  MONITOR_FADE,
  MONITOR_LINES,
  MONITOR_LOOP,
  MONITOR_ROWS,
  MONITOR_START,
  MONITOR_STILL_AT,
  createMonitorTrace,
} from "./monitor-timeline.js";
import type {
  MonitorLine,
  MonitorSeverity,
  MonitorToken,
  MonitorTone,
  MonitorWave,
} from "./monitor-timeline.js";

type Rgb = readonly [number, number, number];

const GAP = 24;
const SPEED = 0.1; // px per ms the trace travels left
const TAU = Math.PI * 2;
const GREY: Rgb = [124, 124, 140];
const BLUE: Rgb = [71, 191, 255];
const COLOR: Record<MonitorSeverity, Rgb> = {
  blocker: [255, 85, 85],
  error: [255, 128, 92],
  warn: [226, 170, 83],
  info: [150, 154, 176],
};
const MONO = '12px "JetBrains Mono", ui-monospace, monospace';
const ROW_STARTS = [70, 26, 112, 48];
const ROW_STRENGTH = [0.9, 0.85, 0.75, 0.7];

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const ease = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : p * p * (3 - 2 * p));
const mix = (p: Rgb, q: Rgb, s: number): Rgb => [
  Math.round(p[0] + (q[0] - p[0]) * s),
  Math.round(p[1] + (q[1] - p[1]) * s),
  Math.round(p[2] + (q[2] - p[2]) * s),
];
const rgba = (c: Rgb, alpha: number) => `rgba(${c[0]},${c[1]},${c[2]},${alpha.toFixed(3)})`;
const tone = (l: number, sev: MonitorTone | undefined) =>
  sev && sev !== "ok"
    ? COLOR[sev]
    : mix(GREY, BLUE, l < MONITOR_CLEAN ? 0 : Math.min(1, (l - MONITOR_CLEAN) / 240));
const swell = (since: number) =>
  since < 0 ? 0 : since < 160 ? 1 - (1 - since / 160) ** 2 : Math.exp(-(since - 160) / 420);
const glow = (since: number) =>
  since < 0 ? 0 : since < 200 ? since / 200 : 0.35 + 0.65 * Math.exp(-(since - 200) / 1600);
const loopTime = (t: number) => ((t % MONITOR_LOOP) + MONITOR_LOOP) % MONITOR_LOOP;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Row {
  y: number;
  amp: number;
  x0: number;
  at: MonitorWave;
  strength: number;
  width: number;
  label?: string;
  sev?: MonitorSeverity;
}

interface LineEntry {
  spec: MonitorLine;
  el: HTMLElement;
  typed: HTMLElement | null;
  cursor: HTMLElement | null;
  tokens: { el: HTMLElement; num: HTMLElement; w: number; spec: MonitorToken }[];
  h: number;
}

export interface MonitorStageElements {
  page: HTMLElement;
  canvas: HTMLCanvasElement;
  demo: HTMLElement;
  roll: HTMLElement;
}

export interface MonitorStage {
  resize(): void;
  frame(t: number, reduced: boolean): void;
}

export function createMonitorStage({
  page,
  canvas,
  demo,
  roll,
}: MonitorStageElements): MonitorStage {
  const ctx = canvas.getContext("2d");
  const grid = document.createElement("canvas");
  const gctx = grid.getContext("2d");
  if (!ctx || !gctx) return { resize() {}, frame() {} };

  const trace = createMonitorTrace();
  const entries: LineEntry[] = MONITOR_LINES.map((spec, i) => {
    const el = roll.children[i] as HTMLElement;
    const toks = [...el.querySelectorAll<HTMLElement>(".tok")];
    return {
      spec,
      el,
      typed: el.querySelector<HTMLElement>(".typed"),
      cursor: el.querySelector<HTMLElement>(".cur"),
      tokens: toks.map((tokEl, j) => ({
        el: tokEl,
        num: tokEl.querySelector<HTMLElement>(".n")!,
        w: 0,
        spec: spec.tokens![j]!,
      })),
      h: 0,
    };
  });

  let width = 0;
  let height = 0;
  let near = (_x: number, _y: number) => 1;
  let rows: Row[] = [];
  let xDot = 0;
  let left = 0;
  let labelY = 0;
  let colRight = 0;
  let colBase = 0;
  let inner = 0;
  let chW = 7.5;
  let cache = new WeakMap<Element, Record<string, string | number>>();

  const set = (
    el: Element,
    key: string,
    v: string | number,
    apply: (v: string | number) => void,
  ) => {
    const m = cache.get(el) ?? {};
    if (m[key] !== v) {
      m[key] = v;
      cache.set(el, m);
      apply(v);
    }
  };
  const rectOf = (el: Element, origin: DOMRect): Rect => {
    const r = el.getBoundingClientRect();
    return { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height };
  };

  function resize() {
    if (!page.clientWidth) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    width = page.clientWidth;
    height = page.clientHeight;
    for (const c of [canvas, grid]) {
      c.width = width * dpr;
      c.height = height * dpr;
    }
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    gctx!.setTransform(dpr, 0, 0, dpr, 0, 0);

    const origin = page.getBoundingClientRect();
    const copyEl = page.querySelector(".copy");
    const termEl = page.querySelector(".term");
    const trustEl = page.querySelector(".trust");
    if (!copyEl || !termEl || !trustEl) return;
    const copy = rectOf(copyEl, origin);
    const box = rectOf(termEl, origin);
    const trust = rectOf(trustEl, origin);
    Object.assign(demo.style, {
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.w}px`,
      height: `${box.h}px`,
    });
    near = (x, y) =>
      Math.min(
        1,
        Math.hypot(
          Math.max(copy.x - 40 - x, 0, x - copy.x - copy.w - 24),
          Math.max(copy.y - 32 - y, 0, y - copy.y - copy.h - 32),
        ) / 120,
      );

    const ox = ((width - Math.min(width, 1200)) / 2) % GAP;
    gctx!.clearRect(0, 0, width, height);
    for (let y = GAP / 2; y < height; y += GAP)
      for (let x = ox; x < width; x += GAP) {
        const fade = near(x, y);
        if (fade < 0.02) continue;
        gctx!.fillStyle = `rgba(60,60,76,${0.9 * fade})`;
        gctx!.beginPath();
        gctx!.arc(x, y, 1, 0, TAU);
        gctx!.fill();
      }

    // Natural sizes, so lines and Codes tokens can arrive, collapse and push the rest without guessing.
    cache = new WeakMap();
    for (const e of entries) {
      e.el.style.height = "";
      if (e.typed) e.typed.style.width = "";
      for (const tk of e.tokens) tk.el.style.width = "";
    }
    for (const e of entries) {
      e.h = e.el.offsetHeight;
      for (const tk of e.tokens) tk.w = tk.el.getBoundingClientRect().width;
    }
    const first = entries[0]!;
    chW = first.typed!.getBoundingClientRect().width / first.spec.typed!.text.length || chW;
    inner = box.h - 36;

    const below = box.y + box.h;
    colRight = box.x + box.w - 2;
    ctx!.font = MONO;
    const colW = Math.max(...MONITOR_ROWS.map(([lab]) => ctx!.measureText(lab).width + 22));
    xDot = Math.round(colRight - colW - 22);
    left = box.x + 6;
    const amp = Math.min(50, (trust.y - below) * 0.24);
    labelY = below + 20;
    const base = labelY + 10 + amp;
    const firstBar = base + 52;
    const step = Math.min(26, (trust.y - 18 - firstBar) / 3);
    rows = [
      { y: base, amp, x0: left, at: trace.primary, strength: 1, width: 1.6 },
      ...MONITOR_ROWS.map(([label, sev], j) => ({
        y: firstBar + j * step,
        amp: 11,
        x0: left + ROW_STARTS[j]! * Math.min(1, (xDot - left) / 400),
        at: trace.bars[j]!,
        strength: ROW_STRENGTH[j]!,
        width: 1.25,
        label,
        sev,
      })),
    ];
    colBase = base + 14;
  }

  function drawRow(r: Row, main: boolean, l: number, vis: number) {
    const c2 = ctx!;
    const len = xDot - r.x0;
    c2.lineWidth = r.width;
    c2.lineJoin = "round";
    let run = "";
    let open = false;
    let prev: [number, number] | null = null;
    const flush = () => {
      if (open) {
        c2.strokeStyle = run;
        c2.stroke();
      }
      open = false;
    };
    for (let j = Math.floor(len / 0.5); j >= 0; j--) {
      const x = xDot - j * 0.5;
      const s = l - (j * 0.5) / SPEED;
      const al =
        clamp((x - r.x0) / Math.min(120, len / 2)) *
        (0.3 + 0.7 * (1 - (j * 0.5) / len)) *
        r.strength *
        near(x, r.y) *
        vis;
      if (al <= 0.004 || s < 0) {
        flush();
        prev = null;
        continue;
      }
      const c = rgba(tone(s, r.at.sev(s)), Math.round(al * 40) / 40);
      const pt: [number, number] = [x, r.y - r.amp * r.at(s)];
      if (c !== run || !open) {
        flush();
        run = c;
        c2.beginPath();
        open = true;
        c2.moveTo(...(prev ?? pt));
      }
      c2.lineTo(...pt);
      prev = pt;
    }
    flush();
    const y = r.y - r.amp * r.at(l);
    const c = tone(l, r.at.sev(l));
    if (main) {
      c2.fillStyle = rgba(c, 0.16 * vis);
      c2.beginPath();
      c2.arc(xDot, y, 7, 0, TAU);
      c2.fill();
      c2.save();
      c2.shadowColor = rgba(c, 0.9 * vis);
      c2.shadowBlur = 10;
      c2.fillStyle = rgba(c, 0.95 * vis);
      c2.beginPath();
      c2.arc(xDot, y, 2.4, 0, TAU);
      c2.fill();
      c2.restore();
    } else {
      c2.fillStyle = rgba(c, (0.5 + 0.5 * r.strength) * vis);
      c2.beginPath();
      c2.arc(xDot, y, 1.5, 0, TAU);
      c2.fill();
    }
  }

  function drawTerminal(l: number, vis: number, reduced: boolean) {
    for (const { spec, typed, cursor } of entries) {
      if (typed && spec.typed) {
        const { from, to, text } = spec.typed;
        set(typed, "w", Math.round(text.length * clamp((l - from) / (to - from))), (v) => {
          typed.style.width = `${Number(v) * chW}px`;
        });
      }
      if (cursor)
        set(
          cursor,
          "o",
          l >= spec.at && l < spec.cursorUntil! && Math.floor(l / 530) % 2 === 0 ? 1 : 0,
          (v) => {
            cursor.style.opacity = String(v);
          },
        );
    }
    for (const { tokens } of entries)
      for (const tk of tokens) {
        const { steps, gone: goneAt, code } = tk.spec;
        let n = 0;
        for (const [cnt, at] of steps) if (at <= l) n = cnt;
        const gone = l >= goneAt;
        const p = gone ? clamp((l - goneAt - 220) / 300) : 0;
        if (n > 0)
          set(tk.num, "n", n, (v) => {
            tk.num.textContent = String(v);
          });
        set(tk.el, "s", gone ? 1 : 0, (v) => tk.el.classList.toggle("fixed", !!v));
        set(tk.el, "w", (tk.w * (1 - ease(p))).toFixed(1), (v) => {
          tk.el.style.width = `${v}px`;
        });
        set(
          tk.el,
          "o",
          ((1 - 0.6 * (gone ? clamp((l - goneAt) / 200) : 0)) * (1 - p)).toFixed(2),
          (v) => {
            tk.el.style.opacity = String(v);
          },
        );
        set(
          tk.el,
          "f",
          (reduced || gone ? 0 : swell(l - trace.lastBeat(l, code))).toFixed(2),
          (v) => {
            tk.el.style.setProperty("--f", String(v));
          },
        );
      }

    let total = 0;
    let watchTop = Infinity;
    for (const { spec, el, h: natural } of entries) {
      if (spec.kind === "doctor" && spec.at <= l) watchTop = total;
      let o = spec.at <= l ? Math.min(1, (l - spec.at) / 90) : 0;
      let hf = spec.at <= l ? 1 : 0;
      let strike = 0;
      if (l >= spec.until) {
        o *= 1 - clamp((l - spec.until) / 70);
        hf *= 1 - ease(clamp((l - spec.until - 30) / 130));
      }
      if (l >= spec.gone) {
        strike = spec.kind === "head" ? 1 : 0;
        o *= 1 - 0.65 * clamp((l - spec.gone) / 200);
        const p = clamp((l - spec.gone - 260) / 320);
        o *= 1 - p;
        hf *= 1 - ease(p);
      }
      if (spec.kind !== "doctor" && spec.at < MONITOR_START)
        o *= 1 - 0.6 * ease(clamp((l - MONITOR_ENTER) / 600)); // the build steps back once Doctor runs
      o *= vis;
      const h = (spec.kind === "codes" ? el.scrollHeight : natural) * hf;
      total += h;
      set(el, "o", o.toFixed(2), (v) => {
        el.style.opacity = String(v);
      });
      set(el, "h", h.toFixed(1), (v) => {
        el.style.height = `${v}px`;
      });
      if (spec.kind === "doctor")
        set(el, "hit", (reduced ? 0 : glow(l - MONITOR_ENTER)).toFixed(2), (v) => {
          el.style.setProperty("--hit", String(v));
        });
      if (spec.kind === "head") {
        set(el, "s", strike, (v) => el.classList.toggle("fixed", !!v));
        set(
          el,
          "f",
          (reduced || strike ? 0 : swell(l - trace.lastBeat(l, spec.code))).toFixed(2),
          (v) => {
            el.style.setProperty("--f", String(v));
          },
        );
      }
    }
    const scroll = Math.max(0, Math.min(total - inner, watchTop - 4));
    set(roll, "y", scroll.toFixed(1), (v) => {
      roll.style.transform = `translateY(${-Number(v)}px)`;
    });
  }

  function drawBigNumber(l: number, reduced: boolean) {
    const c = ctx!;
    const ok = l >= MONITOR_CLEAN;
    const open = trace.openAt(l);
    const bad = trace.worst(l);
    const p = reduced ? 0 : swell(l - trace.lastBeat(l));
    const pop = reduced ? 0 : swell(l - trace.lastChange(l));
    const big = ok ? BLUE : bad ? COLOR[bad] : GREY;
    const txt = String(open);
    c.textAlign = "right";
    c.font = "300 44px Inter, system-ui, sans-serif";
    const nw = c.measureText(txt).width;
    const sc = 1 + 0.06 * p + 0.12 * pop;
    const cx = colRight - nw / 2;
    const cy = colBase - 16;
    c.save();
    c.translate(cx, cy);
    c.scale(sc, sc);
    c.translate(-cx, -cy);
    c.shadowColor = rgba(big, 0.7 * Math.max(p, pop));
    c.shadowBlur = 26 * Math.max(p, pop);
    c.fillStyle = rgba(big, 0.8 + 0.2 * p);
    c.fillText(txt, colRight, colBase);
    c.restore();

    c.font = MONO;
    c.textAlign = "right";
    const gap = c.measureText("000").width + 8;
    for (const r of rows) {
      if (!r.sev) continue;
      const cnt = trace.openAt(l, r.sev);
      const col = ok ? BLUE : cnt ? COLOR[r.sev] : GREY;
      c.fillStyle = rgba(col, 0.22 + 0.3 * r.strength + (cnt ? 0.2 : 0));
      c.fillText(r.label!, colRight - gap, r.y + 4);
      c.fillStyle = rgba(col, 0.4 + 0.5 * r.strength);
      c.fillText(String(cnt), colRight, r.y + 4);
    }
  }

  function frame(time: number, reduced: boolean) {
    if (!rows.length) return;
    const t = reduced ? MONITOR_STILL_AT : time;
    const l = loopTime(t);
    const vis = reduced ? 1 : ease(Math.min(l / 300, (MONITOR_LOOP - l) / MONITOR_FADE, 1));
    drawTerminal(l, vis, reduced);

    const c = ctx!;
    c.clearRect(0, 0, width, height);
    c.drawImage(grid, 0, 0, width, height);
    rows.forEach((r, i) => drawRow(r, i === 0, l, vis));

    c.font = MONO;
    c.textBaseline = "alphabetic";
    c.textAlign = "center";
    const span = xDot - left;
    const markX = l >= MONITOR_ENTER ? xDot - (l - MONITOR_ENTER) * SPEED : -1e9;
    if (l >= MONITOR_ENTER) {
      const age = l - MONITOR_ENTER;
      const main = rows[0]!;
      const al =
        Math.min(1, age / 150) *
        clamp((markX - left) / 120) *
        near(markX, main.y) *
        vis *
        (0.55 + 0.45 * swell(age));
      if (al > 0.01) {
        c.strokeStyle = rgba(BLUE, al);
        c.lineWidth = 1 + 1.5 * swell(age);
        c.setLineDash([3, 4]);
        c.beginPath();
        c.moveTo(markX, labelY + 6);
        c.lineTo(markX, main.y + main.amp * 0.8);
        c.stroke();
        c.setLineDash([]);
        c.fillStyle = rgba(BLUE, al);
        c.font = `600 ${MONO}`;
        c.fillText("vite-doctor", markX, labelY);
        c.font = MONO;
      }
    }
    for (const b of trace.beats) {
      if (b.t > l) break;
      if (!b.label || b.sev === "ok") continue;
      const age = l - b.t;
      const x = xDot - age * SPEED;
      if (x < left || Math.abs(x - markX) < 90) continue;
      const al =
        0.85 *
        Math.min(1, age / 200) *
        (1 - (age * SPEED) / span) *
        clamp((x - left) / 120) *
        near(x, labelY) *
        vis;
      if (al <= 0.01) continue;
      c.fillStyle = rgba(COLOR[b.sev], al);
      c.fillText(b.code, x, labelY);
    }
    drawBigNumber(l, reduced);
  }

  return { resize, frame };
}
