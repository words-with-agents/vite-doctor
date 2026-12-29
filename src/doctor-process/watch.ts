import { readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { DoctorEngine } from "./engine.js";

export interface WatchOptions {
  root: string;
  /** Directories whose changes never trigger a rerun, such as the Doctor cache directory. */
  ignore: string[];
  run: () => Promise<number>;
  signal: AbortSignal;
  debounceMs?: number;
  onRerun?: (changed: string) => void;
}

const IGNORED_NAMES = new Set(["node_modules", ".git"]);

/**
 * Linux drops file events past 16,384 unread ones by default, and Node does not say so. A burst
 * this large may have lost the event for a new folder.
 */
const LARGE_BURST = 1000;

/**
 * Runs Doctor, then reruns it through the long-lived Doctor engine whenever a project file changes,
 * until `signal` aborts. Resolves with the exit code of the last completed run.
 */
export async function watchDoctorRuns(options: WatchOptions): Promise<number> {
  const engine = new DoctorEngine();
  let exitCode = await engine.enqueue(options.run);
  if (options.signal.aborted) return exitCode;

  let timer: NodeJS.Timeout | undefined;
  let pending: string | undefined;
  let running = false;
  const rerun = async () => {
    if (running || pending === undefined) return;
    running = true;
    // A run mostly blocks the event loop. The first turn may end the poll already under way; the
    // second follows a full one, which reads every event the run held up.
    await nextTurn();
    await nextTurn();
    if (options.signal.aborted) return;
    watcher.refresh();
    const changed = pending;
    pending = undefined;
    options.onRerun?.(changed);
    try {
      exitCode = await engine.enqueue(options.run);
    } finally {
      running = false;
      // A change during the run left a new `pending`; rerun returns at once when none did.
      void rerun();
    }
  };
  const root = resolve(options.root);
  const ignoredDirectories = options.ignore.map((directory) => resolve(directory));
  const ignored = (path: string) =>
    relative(root, path)
      .split(sep)
      .some((name) => IGNORED_NAMES.has(name)) ||
    ignoredDirectories.some((directory) => path === directory || path.startsWith(directory + sep));
  const watcher = watchTree(root, ignored, (path) => {
    pending = path;
    clearTimeout(timer);
    timer = setTimeout(() => void rerun(), options.debounceMs ?? 100);
  });

  await new Promise<void>((resolve) => options.signal.addEventListener("abort", () => resolve()));
  clearTimeout(timer);
  watcher.close();
  await engine.idle();
  return exitCode;
}

interface TreeWatcher {
  /** Watches the whole tree again after a burst of changes large enough to have lost events. */
  refresh(): void;
  close(): void;
}

interface WatchedFolder {
  watcher: FSWatcher;
  children: Map<string, WatchedFolder>;
}

/**
 * Watches a directory tree without entering ignored directories. Linux has no native recursive
 * watch, and Node's emulation would watch every node_modules directory.
 */
function watchTree(
  root: string,
  ignored: (path: string) => boolean,
  onChange: (path: string) => void,
): TreeWatcher {
  if (process.platform === "darwin" || process.platform === "win32") {
    const watcher = watch(root, { recursive: true }, (_event, name) => {
      const path = name ? join(root, name.toString()) : root;
      if (!ignored(path)) onChange(path);
    });
    watcher.on("error", () => {});
    return { refresh() {}, close: () => watcher.close() };
  }
  const roots = new Map<string, WatchedFolder>();
  let events = 0;
  const add = (siblings: Map<string, WatchedFolder>, directory: string) => {
    if (siblings.has(directory) || ignored(directory)) return;
    const children = new Map<string, WatchedFolder>();
    let watcher: FSWatcher;
    try {
      watcher = watch(directory, (event, name) => {
        events++;
        if (!name) return onChange(directory);
        const path = join(directory, name.toString());
        if (ignored(path)) return;
        const stats = statSync(path, { throwIfNoEntry: false });
        if (stats?.isDirectory()) {
          // A folder deleted and made again before this event keeps a watch on the deleted one.
          if (event === "rename") remove(children, path);
          add(children, path);
        } else if (!stats) remove(children, path);
        onChange(path);
      });
    } catch {
      return;
    }
    watcher.on("error", () => remove(siblings, directory));
    siblings.set(directory, { watcher, children });
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries)
      if (entry.isDirectory()) add(children, join(directory, entry.name));
  };
  const remove = (siblings: Map<string, WatchedFolder>, directory: string) => {
    const folder = siblings.get(directory);
    if (!folder) return;
    siblings.delete(directory);
    folder.watcher.close();
    for (const child of folder.children.keys()) remove(folder.children, child);
  };
  add(roots, root);
  return {
    refresh() {
      if (events >= LARGE_BURST) {
        remove(roots, root);
        add(roots, root);
      }
      events = 0;
    },
    close: () => remove(roots, root),
  };
}
