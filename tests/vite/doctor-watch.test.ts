import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
