import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fstatSync,
  fsync,
  fsyncSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { processIsAlive } from "./cache-directory.js";

const TEMPORARY_INFIX = ".vite-doctor-";

export interface AtomicWriteOptions {
  /** Permission bits of the new file, set with fchmod so the umask cannot narrow them. */
  mode?: number;
  /** Runs once the new contents are on disk; returning false leaves `path` untouched. */
  shouldReplace?: () => boolean;
  /** Replaces the write or rename step, so tests can make either fail. */
  fs?: { writeFileSync?: (fd: number, data: string) => void; renameSync?: typeof renameSync };
}

/**
 * Replaces `path` with `data` so a reader sees the old file or the new one, never part of either.
 * The data goes to a new sibling file (exclusive create, unique name), is flushed to disk, and
 * is renamed over `path`. The sibling is removed whenever the rename does not happen.
 * Returns the stats of the file written, or `undefined` when `shouldReplace` declined.
 * Data given in pieces is written piece by piece, so a large file never sits in memory whole.
 */
export function writeFileAtomic(
  path: string,
  data: string | Iterable<string>,
  options: AtomicWriteOptions = {},
): Stats | undefined {
  return stageFileAtomic(path, data, options).replace();
}

/** A `writeFileAtomic` stopped before it waits for the disk. Call one of the two, once. */
export interface StagedFile {
  replace(): Stats | undefined;
  discard(): void;
}

export function stageFileAtomic(
  path: string,
  data: string | Iterable<string>,
  options: AtomicWriteOptions = {},
): StagedFile {
  const sibling = openSibling(path, options);
  try {
    writeSibling(sibling, data, options);
  } catch (error) {
    closeSibling(sibling);
    throw error;
  }
  return {
    replace() {
      try {
        fsyncSync(sibling.fd);
        return replaceWithSibling(sibling, path, options);
      } finally {
        closeSibling(sibling);
      }
    },
    discard: () => closeSibling(sibling),
  };
}

/** `writeFileAtomic` that waits for the disk off the main thread, so several files can flush at once. */
export async function writeFileAtomicAsync(
  path: string,
  data: string,
  options: AtomicWriteOptions = {},
): Promise<Stats | undefined> {
  const sibling = openSibling(path, options);
  try {
    writeSibling(sibling, data, options);
    await flush(sibling.fd);
    return replaceWithSibling(sibling, path, options);
  } finally {
    closeSibling(sibling);
  }
}

const flush = promisify(fsync);

interface Sibling {
  path: string;
  fd: number;
  renamed: boolean;
}

function openSibling(path: string, { mode }: AtomicWriteOptions): Sibling {
  const temporary = `${path}${TEMPORARY_INFIX}${process.pid}-${randomUUID()}.tmp`;
  return { path: temporary, fd: openSync(temporary, "wx", mode), renamed: false };
}

function writeSibling(
  { fd }: Sibling,
  data: string | Iterable<string>,
  { fs, mode }: AtomicWriteOptions,
): void {
  const write = fs?.writeFileSync ?? writeFileSync;
  for (const piece of typeof data === "string" ? [data] : data) write(fd, piece);
  if (mode !== undefined) fchmodSync(fd, mode);
}

/** Checks and renames without yielding, so no other work in this process runs in between. */
function replaceWithSibling(
  sibling: Sibling,
  path: string,
  { fs, shouldReplace }: AtomicWriteOptions,
): Stats | undefined {
  if (shouldReplace && !shouldReplace()) return undefined;
  (fs?.renameSync ?? renameSync)(sibling.path, path);
  sibling.renamed = true;
  return fstatSync(sibling.fd);
}

function closeSibling({ path, fd, renamed }: Sibling): void {
  try {
    closeSync(fd);
  } finally {
    if (!renamed) rmSync(path, { force: true });
  }
}

/**
 * Removes the sibling files that writers of `path` left when they were killed between write and
 * rename. A writer in another PID namespace looks dead here; losing its file only fails its rename.
 */
export function removeAbandonedTemporaries(path: string): void {
  const dir = dirname(path);
  const prefix = `${basename(path)}${TEMPORARY_INFIX}`;
  for (const entry of readdirSync(dir))
    if (
      entry.startsWith(prefix) &&
      entry.endsWith(".tmp") &&
      !processIsAlive(Number.parseInt(entry.slice(prefix.length), 10))
    )
      rmSync(join(dir, entry), { force: true });
}
