import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import { watchDoctorRuns } from "../../src/doctor-process/watch.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("watch reruns for a file in a folder that was deleted and made again", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-watch-"));
  roots.push(root);
  mkdirSync(join(root, "src"));
  let runs = 0;
  const controller = new AbortController();
  const watching = watchDoctorRuns({
    root,
    ignore: [],
    debounceMs: 20,
    signal: controller.signal,
    run: async () => ++runs && 0,
  });
  await waitFor(() => runs === 1);

  // Both steps finish before the watch on the parent reports either.
  rmSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "src"));
  await waitFor(() => runs === 2);
  await new Promise((resolve) => setTimeout(resolve, 100));

  writeFileSync(join(root, "src", "a.ts"), "export {}\n");
  try {
    await waitFor(() => runs === 3);
  } finally {
    controller.abort();
    await watching;
  }
  expect(runs).toBe(3);
});

// Linux keeps 16,384 unread events by default. Two files in turn, as equal events in a row merge.
function loseFolderEvents(root: string): void {
  for (let index = 0; index < 20_000; index++) {
    utimesSync(join(root, index % 2 ? "one.ts" : "two.ts"), index, index);
  }
  rmSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "src", "nested"), { recursive: true });
}

test.each(["between runs", "during a run"])(
  "watch reruns for a file in a folder made again after a burst of changes %s",
  async (when) => {
    const root = mkdtempSync(join(tmpdir(), "doctor-watch-"));
    roots.push(root);
    mkdirSync(join(root, "src"));
    for (const name of ["one.ts", "two.ts"]) writeFileSync(join(root, name), "");
    let runs = 0;
    const settle = async (minimum: number) => {
      await waitFor(() => runs >= minimum, 10_000);
      for (let before = -1; before !== runs;) {
        before = runs;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    };
    const controller = new AbortController();
    const watching = watchDoctorRuns({
      root,
      ignore: [],
      debounceMs: 20,
      signal: controller.signal,
      run: async () => {
        runs++;
        if (runs === 2 && when === "during a run") loseFolderEvents(root);
        return 0;
      },
    });
    try {
      await settle(1);
      if (when === "between runs") loseFolderEvents(root);
      else writeFileSync(join(root, "one.ts"), "export {}\n");
      await settle(when === "between runs" ? 2 : 3);
      const before = runs;
      writeFileSync(join(root, "src", "nested", "a.ts"), "export {}\n");
      await waitFor(() => runs > before, 10_000);
    } finally {
      controller.abort();
      await watching;
    }
  },
);
