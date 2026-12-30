import { readFileSync, realpathSync, statSync, type Stats } from "node:fs";
import MagicString from "magic-string";
import type { Diagnostic, FixEdit } from "../primitives.js";
import { writeFileAtomicAsync } from "./atomic-write.js";
import { isPathInside, sha256 } from "./utils.js";
import { markSession, type ScanSession } from "./scan-session.js";

// Applies the safe, unsafe, or structural-review fixes a Doctor Run was asked for.

/** Node flushes files on four threads by default. More at once only leaves more temporary files behind a killed run. */
const CONCURRENT_WRITES = 4;

export interface AppliedFixes {
  files: number;
  edits: number;
  skipped: number;
}

export async function applyRequestedFixes(session: ScanSession): Promise<AppliedFixes | undefined> {
  if (!session.options.fix && !session.options.unsafeFix && !session.options.structuralReview)
    return undefined;
  const started = performance.now();
  const applied = await applyFixes(session.diagnostics, {
    root: session.root,
    handlesByPath: session.handlesByPath,
    ruleInputs: session.ruleInputs,
    includeUnsafe: session.options.unsafeFix,
    includeStructuralReview: session.options.structuralReview,
  });
  markSession(session, "fix", started);
  return applied;
}

async function applyFixes(
  diagnostics: Diagnostic[],
  options: {
    root: string;
    handlesByPath: ScanSession["handlesByPath"];
    ruleInputs: ScanSession["ruleInputs"];
    includeUnsafe?: boolean;
    includeStructuralReview?: boolean;
  },
): Promise<AppliedFixes> {
  const applied: AppliedFixes = { files: 0, edits: 0, skipped: 0 };
  const canonicalRoot = realpathSync(options.root);
  const byFile = new Map<string, Diagnostic[]>();
  for (const diagnostic of diagnostics) {
    if (!diagnostic.fix) continue;
    if (diagnostic.fix.kind === "suggestion") continue;
    if (diagnostic.fix.kind === "unsafe" && !options.includeUnsafe) continue;
    if (diagnostic.fix.kind === "structural-review" && !options.includeStructuralReview) continue;
    let target: string;
    try {
      target = realpathSync(diagnostic.file);
    } catch {
      applied.skipped += diagnostic.fix.edits.length;
      continue;
    }
    if (!isPathInside(canonicalRoot, target)) {
      applied.skipped += diagnostic.fix.edits.length;
      continue;
    }
    const list = byFile.get(target) ?? [];
    list.push(diagnostic);
    byFile.set(target, list);
  }
  // Fix offsets must still refer to the same text after earlier batches yield.
  const pending = [];
  for (const [file, items] of byFile) {
    try {
      const { dev, ino } = statSync(file);
      pending.push({
        file,
        items,
        inode: `${dev}:${ino}`,
        digest:
          options.handlesByPath.get(items[0].file)?.hash ??
          options.handlesByPath.get(file)?.hash ??
          options.ruleInputs.analyzedTextHash(items[0].file) ??
          options.ruleInputs.analyzedTextHash(file) ??
          sha256(readFileSync(file, "utf8")),
      });
    } catch {
      applied.skipped += planFixes(items, -1).skipped;
    }
  }
  let writes: Promise<void>[] = [];
  const inodes = new Set<string>();
  const settleWrites = async () => {
    const results = await Promise.allSettled(writes);
    writes = [];
    inodes.clear();
    for (const result of results) if (result.status === "rejected") throw result.reason;
  };
  for (const { file, items, inode, digest } of pending) {
    // Replacing one hard link changes the others' ctime, which their race check would reject.
    if (writes.length === CONCURRENT_WRITES || inodes.has(inode)) await settleWrites();
    inodes.add(inode);
    writes.push(applyFileFixes(file, items, applied, inode, digest));
  }
  await settleWrites();
  return applied;
}

async function applyFileFixes(
  file: string,
  items: Diagnostic[],
  applied: AppliedFixes,
  inode: string,
  digest: string,
): Promise<void> {
  let original: Stats;
  let text: string;
  try {
    original = statSync(file);
    text = readFileSync(file, "utf8");
  } catch {
    applied.skipped += planFixes(items, -1).skipped;
    return;
  }
  if (`${original.dev}:${original.ino}` !== inode || sha256(text) !== digest) {
    applied.skipped += planFixes(items, -1).skipped;
    return;
  }
  const ms = new MagicString(text);
  const planned = planFixes(items, text.length);
  const edits = [
    ...planned.edits
      .filter((edit) => edit.range.start !== edit.range.end)
      .sort((a, b) => b.range.start - a.range.start),
    ...planned.edits
      .filter((edit) => edit.range.start === edit.range.end)
      .sort((a, b) => b.range.start - a.range.start),
  ];
  applied.skipped += planned.skipped;
  if (!edits.length) return;
  for (const edit of edits) {
    if (edit.range.start === edit.range.end) ms.appendLeft(edit.range.start, edit.text);
    else ms.overwrite(edit.range.start, edit.range.end, edit.text);
  }
  const written = await writeFileAtomicAsync(file, ms.toString(), {
    mode: original.mode & 0o7777,
    shouldReplace: () => isUnchanged(file, original, text),
  });
  if (!written) {
    applied.skipped += edits.length;
    return;
  }
  applied.files++;
  applied.edits += edits.length;
}

/** Whether `file` is still the file Doctor read as `original` with contents `text`. */
function isUnchanged(file: string, original: Stats, text: string): boolean {
  try {
    const current = statSync(file);
    return (
      current.dev === original.dev &&
      current.ino === original.ino &&
      current.mode === original.mode &&
      current.size === original.size &&
      current.mtimeMs === original.mtimeMs &&
      current.ctimeMs === original.ctimeMs &&
      readFileSync(file, "utf8") === text
    );
  } catch {
    // Deleted or unreadable since Doctor read it: the fix no longer applies to what is there.
    return false;
  }
}

// Applying only part of a fix can rename a declaration without renaming its uses.
function planFixes(items: Diagnostic[], sourceLength: number) {
  const unique = new Set<string>();
  const taken = new Set<string>();
  let malformed = 0;
  const plans: FixEdit[][] = [];
  for (const item of items) {
    const plan = new Map<string, FixEdit>();
    let valid = true;
    for (const edit of item.fix?.edits ?? []) {
      if (!hasFixEditShape(edit)) {
        malformed++;
        valid = false;
        continue;
      }
      const key = editKey(edit);
      unique.add(key);
      if (edit.range.end > sourceLength) {
        valid = false;
        continue;
      }
      plan.set(key, edit);
    }
    if (valid && plan.size) plans.push([...plan.values()].sort(bySourceOrder));
  }
  const accepted = new Set<FixEdit[]>();
  let active: FixEdit[] = [];
  for (const plan of plans.toSorted((a, b) => bySourceOrder(a[0], b[0]))) {
    // Earlier plans can extend into this one, but edits ending before it can never conflict again.
    active = active.filter((edit) => edit.range.end > plan[0].range.start);
    const fresh = plan.filter((edit) => !taken.has(editKey(edit)));
    const conflict = fresh.some(
      (edit, index) =>
        (index > 0 && overlaps(fresh[index - 1], edit)) ||
        active.some((other) => overlaps(edit, other)),
    );
    if (conflict) continue;
    accepted.add(plan);
    for (const edit of fresh) {
      taken.add(editKey(edit));
      active.push(edit);
    }
  }
  // Same-offset insertions follow diagnostic order, independent of conflict priority.
  const edits = new Map<string, FixEdit>();
  for (const plan of plans) {
    if (!accepted.has(plan)) continue;
    for (const edit of plan) edits.set(editKey(edit), edit);
  }
  return { edits: [...edits.values()], skipped: unique.size - edits.size + malformed };
}

function editKey(edit: FixEdit): string {
  return `${edit.range.start}:${edit.range.end}:${edit.text}`;
}

function bySourceOrder(a: FixEdit, b: FixEdit): number {
  return a.range.start - b.range.start || a.range.end - b.range.end;
}

/** An insertion at either end of a replacement, or two insertions at one offset, can both apply. */
function overlaps(a: FixEdit, b: FixEdit): boolean {
  return a.range.start < b.range.end && b.range.start < a.range.end;
}

function hasFixEditShape(edit: unknown): edit is FixEdit {
  if (typeof edit !== "object" || edit === null || !("text" in edit) || !("range" in edit))
    return false;
  const range = edit.range;
  return (
    typeof edit.text === "string" &&
    typeof range === "object" &&
    range !== null &&
    "start" in range &&
    "end" in range &&
    typeof range.start === "number" &&
    typeof range.end === "number" &&
    Number.isInteger(range.start) &&
    Number.isInteger(range.end) &&
    range.start >= 0 &&
    range.end >= range.start
  );
}
