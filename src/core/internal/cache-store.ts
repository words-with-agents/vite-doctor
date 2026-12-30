import { constants } from "node:buffer";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  type Stats,
} from "node:fs";
import { Diagnostic as NosticsDiagnostic } from "nostics";
import { resolve } from "pathe";
import type { Diagnostic, FileFacts, ProjectInfo } from "../primitives.js";
import type { RuleInputs } from "./rule-inputs.js";
import type { SourceInventoryMemo } from "./source-inventory.js";
import { removeAbandonedTemporaries, stageFileAtomic, type StagedFile } from "./atomic-write.js";
import {
  acquireStoreLock,
  assertCacheDirectory,
  assertCachePath,
  releaseStoreLock,
  UnrecognizedStoreLockError,
} from "./cache-directory.js";
import {
  CACHE_STORE_VERSION,
  engineIdentity,
  isEvidenceGaps,
  isStoreIndex,
  matches,
  readStore,
  readStoreIndex,
  ruleInputValue,
  textDigest,
  type ReasonlessDirective,
  type Signature,
  type StoredFile,
  type StoredRuleResult,
  type StoreIndex,
} from "./cache-store-format.js";
import { errorCode, isRecord, ownValue, sha256 } from "./utils.js";

const CACHE_STORE_FILE = "store.json";

export type EvidenceGap = NonNullable<ProjectInfo["evidenceGaps"]>[number];

export type StoredDiagnostic = Omit<Diagnostic, "diagnostic"> & {
  diagnostic: { code: string; why: string; fix?: string; docs?: string; sources?: string[] };
};

export interface GraphSummary {
  files: number;
  importEdges: number;
  exportEdges: number;
  virtualRoots: number;
  cycles: number;
}

export interface CacheRunStats {
  at: number;
  files: number;
  filesRead: number;
  filesParsed: number;
  ruleResultsReused: number;
  ruleResultsComputed: number;
  ruleResultsUncacheable: number;
  graphReused: boolean;
}

// Calls dominate the facts section. Store each range without repeating its field names.
type StoredCall = [string] | [string, number, number, number, number];
type StoredFacts = Omit<FileFacts, "fileId" | "calls"> & { calls: StoredCall[] };

function isStoredCall(value: unknown): value is StoredCall {
  return (
    Array.isArray(value) &&
    typeof value[0] === "string" &&
    (value.length === 1 || (value.length === 5 && value.slice(1).every(Number.isSafeInteger)))
  );
}

interface PersistOptions {
  files: number;
  activeRuleKeys?: ReadonlySet<string>;
}

/** A store written beside the current one. Call one of the two, once. */
export interface StagedStore {
  replace(): void;
  discard(): void;
}

export interface CachedFile {
  shape: number;
  gaps: EvidenceGap[];
  facts(): Omit<FileFacts, "fileId"> | undefined;
}

export interface CacheStatus {
  path: string;
  exists: boolean;
  bytes: number;
  version?: number;
  compatible: boolean;
  writtenAt?: string;
  files: number;
  ruleResults: { file: number; run: number };
  inputs: number;
  graph: boolean;
  lastWrite?: CacheRunStats;
}

/**
 * The persistent Doctor cache for one Doctor Run, stored as one packed file. Line one is the
 * index (file signatures, Rule results, Rule inputs); line two holds File Facts and is parsed
 * only when the run needs facts it did not compute itself.
 */
export class DoctorCache implements SourceInventoryMemo {
  readonly enabled: boolean;
  private readonly root: string;
  private readonly dir: string;
  private readonly engine: string;
  /** Store identity observed when this run loaded its retained snapshot. */
  private readonly loadedStoreSignature: string | undefined;
  private readonly startedAt = Date.now();
  private loaded: StoreIndex | undefined;
  private loadedFactsText: string | undefined;
  private loadedFacts: Record<string, StoredFacts> | undefined;
  private resident: LoadedStore | undefined;
  private readonly loadedRuleSets: Set<number>[] = [];
  private readonly loadedRuleKeys = new Map<string, number>();
  private readonly ruleKeys = new Map<string, number>();
  private readonly inputs = new Map<string, number>();
  private readonly signatures: Record<string, Signature> = {};
  private readonly files: Record<string, StoredFile> = {};
  private readonly facts: Record<string, StoredFacts> = {};
  private readonly runs: Record<string, StoredRuleResult> = {};
  private readonly emptyRules = new Map<string, Set<number>>();
  private graphEntry: StoreIndex["graph"];
  private readonly walks: Record<string, string[]> = {};
  private readonly generated: Record<string, Signature> = {};
  private readonly validInputs = new Map<number, boolean>();
  private readonly statCache = new Map<string, Stats | undefined>();
  private readonly hashCache = new Map<string, string>();
  private inputValue: (id: string) => string = () => "-";
  private dirty = false;
  private poisoned = false;
  private factsDirty = false;
  private readonly stats: CacheRunStats = {
    at: 0,
    files: 0,
    filesRead: 0,
    filesParsed: 0,
    ruleResultsReused: 0,
    ruleResultsComputed: 0,
    ruleResultsUncacheable: 0,
    graphReused: false,
  };

  constructor(root: string, dir: string, enabled: boolean) {
    this.enabled = enabled;
    this.root = resolve(root);
    this.dir = dir;
    this.engine = enabled ? engineIdentity() : "";
    if (!enabled) return;
    assertCachePath(this.root, this.dir);
    flushStoreWrites();
    let loaded: LoadedStore | undefined;
    try {
      const storePath = this.storePath();
      this.loadedStoreSignature = fileSignature(storePath);
      loaded = readResidentStore(storePath);
    } catch {
      // A store path that escapes the project root is never read; the write path refuses it too.
      loaded = undefined;
    }
    if (loaded?.index.engine === this.engine) {
      this.loaded = loaded.index;
      this.loadedFactsText = loaded.factsText;
      this.loadedFacts = loaded.facts;
      this.resident = loaded;
      this.loadedRuleSets = loaded.index.ruleSets.map((indices) => new Set(indices));
      loaded.index.ruleKeys.forEach((key, index) => this.loadedRuleKeys.set(key, index));
    }
  }

  /** Binds Rule input validation to the run's view of the file system. */
  bindInputs(inputs: RuleInputs, sourceHash: (path: string) => string | undefined): void {
    inputs.bindKnownHash((path) => sourceHash(path) ?? this.hashCache.get(path));
    this.inputValue = (id) =>
      ruleInputValue(id, inputs, (path) => sourceHash(path) ?? this.textHash(path, inputs));
  }

  ruleInputValue(id: string): string {
    return this.inputValue(id);
  }

  selected(key: string): readonly string[] | undefined {
    const files = this.loaded?.walks?.[key];
    if (!Array.isArray(files)) return undefined;
    this.walks[key] = files;
    return files;
  }

  rememberSelected(key: string, files: string[]): void {
    if (!this.enabled) return;
    this.walks[key] = files;
    this.dirty = true;
  }

  /** A file keeps its generated-header verdict while its signature is unchanged. */
  authored(path: string): boolean | undefined {
    const stats = this.stat(path);
    if (!stats?.isFile()) return undefined;
    const generated = this.loaded?.generated?.[path];
    if (generated && matches(generated, stats)) {
      this.generated[path] = generated;
      return false;
    }
    const signature = this.loaded?.signatures[path];
    if (signature && this.loaded?.files[path] && matches(signature, stats)) return true;
    return undefined;
  }

  rememberAuthored(path: string, authored: boolean): void {
    if (!this.enabled || authored) return;
    const stats = this.stat(path);
    if (!stats) return;
    this.generated[path] = [
      stats.size,
      stats.mtimeMs,
      stats.ctimeMs,
      stats.ino,
      this.startedAt,
      "",
    ];
    this.dirty = true;
  }

  /** Content hash of a project file. The file is read only when its signature changed. */
  fileHash(path: string): { hash: string; text?: string } | undefined {
    const stats = this.stat(path);
    if (!stats?.isFile()) return undefined;
    const previous = this.loaded?.signatures[path];
    if (previous && matches(previous, stats)) {
      this.signatures[path] = previous;
      return { hash: previous[5] };
    }
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
    const hash = sha256(text);
    this.stats.filesRead++;
    if (this.enabled) this.recordSignature(path, stats, hash, previous);
    return { hash, text };
  }

  /** Shape, parser evidence, and File Facts of a file whose content a run already analyzed. */
  file(path: string, hash: string, entry: string): CachedFile | undefined {
    const stored = this.loaded?.files[path];
    if (
      stored?.hash !== hash ||
      stored.entry !== entry ||
      typeof stored.shape !== "number" ||
      (stored.gaps !== undefined && !isEvidenceGaps(stored.gaps))
    )
      return undefined;
    this.files[path] = {
      hash,
      entry,
      shape: stored.shape,
      ...(stored.gaps ? { gaps: stored.gaps } : {}),
      ...(stored.reasonlessDirectives ? { reasonlessDirectives: stored.reasonlessDirectives } : {}),
    };
    return {
      shape: stored.shape,
      gaps: stored.gaps ?? [],
      facts: () => {
        const facts = ownValue(this.loadedFactsSection(), path);
        if (facts?.fileHash !== hash) return undefined;
        if (!Array.isArray(facts.calls)) return undefined;
        const calls: FileFacts["calls"] = [];
        for (const call of facts.calls) {
          if (!isStoredCall(call)) return undefined;
          if (call.length === 1) calls.push({ name: call[0] });
          else {
            const [name, start, end, line, column] = call;
            calls.push({ name, range: { start, end, line, column } });
          }
        }
        this.facts[path] = facts;
        return { ...facts, calls };
      },
    };
  }

  recordFile(
    path: string,
    hash: string,
    entry: string,
    shape: number,
    gaps: readonly EvidenceGap[],
    facts: FileFacts,
  ): void {
    this.stats.filesParsed++;
    if (!this.enabled) return;
    this.files[path] = { hash, entry, shape, ...(gaps.length ? { gaps: [...gaps] } : {}) };
    const { fileId: _fileId, calls, ...rest } = facts;
    const stored: StoredFacts = {
      ...rest,
      calls: calls.map(({ name, range }) =>
        range ? [name, range.start, range.end, range.line, range.column] : [name],
      ),
    };
    // A retained store outlives the run, and File Facts can hold slices of source text or parser
    // buffers, so it keeps the stored form instead.
    this.facts[path] = residentStores
      ? // A JSON round trip of File Facts keeps their shape.
        (JSON.parse(JSON.stringify(stored)) as StoredFacts)
      : stored;
    this.dirty = true;
    this.factsDirty = true;
  }

  reasonlessDirectives(path: string, compute: () => ReasonlessDirective[]): ReasonlessDirective[] {
    const file = ownValue(this.files, path);
    if (file?.reasonlessDirectives !== undefined) return file.reasonlessDirectives;
    const directives = compute();
    if (file) {
      file.reasonlessDirectives = directives;
      this.dirty = true;
    }
    return directives;
  }

  /**
   * Diagnostics of a Rule for one file (`scope` is the file path) or for the run, when every
   * Rule input it read is unchanged.
   */
  ruleResult(scope: string | undefined, ruleKey: string): Diagnostic[] | undefined {
    const loaded = this.loaded;
    const index = this.loadedRuleKeys.get(ruleKey);
    if (!loaded || index === undefined) return undefined;
    let stored: StoredRuleResult | undefined;
    if (scope === undefined) stored = loaded.runs[index];
    else {
      const file = ownValue(loaded.files, scope);
      const current = ownValue(this.files, scope);
      if (!file || current?.hash !== file.hash || current.entry !== file.entry) return undefined;
      stored = file.r?.[index];
      if (!stored && file.rs !== undefined && this.loadedRuleSets[file.rs].has(index)) stored = {};
    }
    if (!stored) return undefined;
    for (const input of stored.i ?? []) if (!this.inputValid(input)) return undefined;
    this.stats.ruleResultsReused++;
    this.storeResult(scope, ruleKey, stored.d, this.loadedInputIds(stored.i));
    return (stored.d ?? []).map(reviveDiagnostic);
  }

  recordRuleResult(
    scope: string | undefined,
    ruleKey: string,
    diagnostics: readonly Diagnostic[],
    inputs: readonly string[],
  ): void {
    const stored = serializeDiagnostics(diagnostics);
    if (!stored) {
      this.stats.ruleResultsUncacheable++;
      return;
    }
    this.stats.ruleResultsComputed++;
    if (!this.enabled) return;
    this.storeResult(scope, ruleKey, stored, inputs);
    this.dirty = true;
  }

  /** Aborts cache writes when a reread observes different file content than discovery hashed. */
  invalidateRun(): void {
    this.poisoned = true;
  }

  /** Counts a Rule result Doctor computed but cannot replay; `scope` and `ruleKey` name it. */
  recordUncacheable(_scope?: string, _ruleKey?: string): void {
    this.stats.ruleResultsUncacheable++;
  }

  /** Whether the loaded store holds results of the Rule with this key from an earlier run. */
  hasRuleResults(ruleKey: string): boolean {
    return this.loadedRuleKeys.has(ruleKey);
  }

  graph(key: string): GraphSummary | undefined {
    const stored = this.loaded?.graph;
    if (stored?.key !== key) return undefined;
    for (const input of stored.i) if (!this.inputValid(input)) return undefined;
    this.graphEntry = {
      key,
      i: this.loadedInputIds(stored.i).map((id) => this.internInput(id)),
      summary: stored.summary,
    };
    this.stats.graphReused = true;
    return stored.summary;
  }

  recordGraph(key: string, summary: GraphSummary, inputs: readonly string[]): void {
    if (!this.enabled) return;
    this.graphEntry = { key, i: inputs.map((input) => this.internInput(input)), summary };
    const loaded = this.loaded?.graph;
    if (
      loaded?.key !== key ||
      JSON.stringify(loaded.summary) !== JSON.stringify(summary) ||
      JSON.stringify(this.loadedInputIds(loaded.i)) !== JSON.stringify(inputs) ||
      !loaded.i.every((input) => this.inputValid(input))
    )
      this.dirty = true;
  }

  /** Whether an earlier run of this build left a store to read. */
  hasStore(): boolean {
    return this.loaded !== undefined;
  }

  runStats(): Readonly<CacheRunStats> {
    return this.stats;
  }

  /**
   * Writes the store when the run changed it. Every run sees the whole source inventory, so the
   * store keeps only its files; a run of a Rule subset keeps the results of every Rule outside
   * `activeRuleKeys`.
   */
  persist(options: PersistOptions): void {
    this.stage(options)?.replace();
  }

  /**
   * Writes the store beside the current one now, while the run still has memory for it, and
   * leaves the wait for the disk to `replace`.
   */
  stage(options: PersistOptions): StagedStore | undefined {
    if (!this.enabled || this.poisoned) return undefined;
    const pending = pendingWrites;
    if (!pending) return this.stageNow(options);
    return {
      replace: () => void pending.push(() => this.stageNow(options)?.replace()),
      discard() {},
    };
  }

  private stageNow({ files, activeRuleKeys }: PersistOptions): StagedStore | undefined {
    this.stats.at = this.startedAt;
    this.stats.files = files;
    const loaded = this.loaded;
    if (loaded && activeRuleKeys) this.keepInactiveResults(loaded, activeRuleKeys);
    if (!loaded) this.dirty = true;
    else if (
      Object.keys(loaded.files).some((path) => !Object.hasOwn(this.files, path)) ||
      Object.keys(loaded.signatures).some((path) => !Object.hasOwn(this.signatures, path)) ||
      Object.keys(loaded.runs).length !== Object.keys(this.runs).length ||
      Boolean(loaded.graph) !== Boolean(this.graphEntry) ||
      Object.keys(loaded.walks ?? {}).some((key) => !Object.hasOwn(this.walks, key)) ||
      Object.keys(loaded.generated ?? {}).some((path) => !Object.hasOwn(this.generated, path))
    )
      this.dirty = true;
    return this.dirty ? this.write() : undefined;
  }

  /** Cache writes are best-effort and must not change Diagnostics. */
  private write(): StagedStore | undefined {
    let lock: { fd: number; path: string } | undefined;
    // Runs once the data is on disk, so other writers are locked out for the rename only.
    const shouldReplace = () => {
      lock = acquireStoreLock(this.root, this.dir);
      // Another Doctor process can write a newer store after this run loaded its own; never
      // replace it with this run's older snapshot.
      return !this.poisoned && fileSignature(this.storePath()) === this.loadedStoreSignature;
    };
    try {
      const { staged, retain } = this.stageStore(shouldReplace);
      return {
        replace() {
          try {
            const written = staged.replace();
            if (written) retain?.(written);
          } catch (error) {
            if (error instanceof UnrecognizedStoreLockError) console.warn(error.message);
          } finally {
            if (lock) releaseStoreLock(lock);
          }
        },
        discard: () => staged.discard(),
      };
    } catch {
      return undefined;
    }
  }

  /** `retain` holds the store's text, so a one-shot run, which may be short of memory, has none. */
  private stageStore(shouldReplace: () => boolean): {
    staged: StagedFile;
    retain?: (written: Stats) => void;
  } {
    const path = this.storePath();
    const index = JSON.stringify(this.buildIndex());
    const facts = this.factsSection();
    mkdirSync(this.dir, { recursive: true });
    removeAbandonedTemporaries(path);
    const staged = stageFileAtomic(path, storePieces(index, facts.pieces), {
      mode: 0o600,
      shouldReplace,
    });
    const { text, parsed } = facts;
    if (!residentStores || text === undefined) return { staged };
    return {
      staged,
      retain(written) {
        // A retained index is parsed back from what was written, so it shares nothing with this
        // run. The written inode's stats keep a store another writer renamed over it untrusted.
        const retained: unknown = JSON.parse(index);
        if (isStoreIndex(retained))
          retainStore(
            path,
            { index: retained, factsText: text, facts: parsed },
            signatureOf(written),
          );
      },
    };
  }

  private keepInactiveResults(loaded: StoreIndex, active: ReadonlySet<string>): void {
    const keep = (scope: string | undefined, index: number, result: StoredRuleResult) => {
      const key = loaded.ruleKeys.at(index);
      if (key === undefined || active.has(key)) return;
      // The store records every input's current value, so a result kept past a changed input would pass the next check.
      if (!(result.i ?? []).every((input) => this.inputValid(input))) return;
      const current = this.ruleKeys.get(key);
      if (current !== undefined) {
        if (scope === undefined ? this.runs[current] : this.files[scope]?.r?.[current]) return;
        if (scope !== undefined && this.emptyRules.get(scope)?.has(current)) return;
      }
      this.storeResult(scope, key, result.d, this.loadedInputIds(result.i));
    };
    for (const [path, file] of Object.entries(loaded.files)) {
      if (this.files[path]?.hash !== file.hash || this.files[path]?.entry !== file.entry) continue;
      for (const index of file.rs === undefined ? [] : this.loadedRuleSets[file.rs])
        keep(path, index, {});
      for (const [index, result] of Object.entries(file.r ?? {})) keep(path, Number(index), result);
    }
    for (const [index, result] of Object.entries(loaded.runs))
      keep(undefined, Number(index), result);
    if (!this.graphEntry && loaded.graph && loaded.graph.i.every((input) => this.inputValid(input)))
      this.graphEntry = {
        ...loaded.graph,
        i: this.loadedInputIds(loaded.graph.i).map((id) => this.internInput(id)),
      };
  }

  private storeResult(
    scope: string | undefined,
    ruleKey: string,
    diagnostics: StoredDiagnostic[] | undefined,
    inputs: readonly string[],
  ): void {
    const index = this.internRuleKey(ruleKey);
    const result: StoredRuleResult = {
      ...(diagnostics?.length ? { d: diagnostics } : {}),
      ...(inputs.length ? { i: inputs.map((input) => this.internInput(input)) } : {}),
    };
    if (scope === undefined) {
      this.runs[index] = result;
      return;
    }
    const file = ownValue(this.files, scope);
    if (!file) return;
    if (!result.d && !result.i) {
      let empty = this.emptyRules.get(scope);
      if (!empty) this.emptyRules.set(scope, (empty = new Set()));
      empty.add(index);
      return;
    }
    (file.r ??= {})[index] = result;
  }

  private buildIndex(): StoreIndex {
    const sets = new Map<string, number>();
    const ruleSets: number[][] = [];
    for (const [path, empty] of this.emptyRules) {
      const file = ownValue(this.files, path);
      if (!file) continue;
      const set = [...empty].sort((left, right) => left - right);
      const key = set.join(",");
      let index = sets.get(key);
      if (index === undefined) {
        index = ruleSets.length;
        ruleSets.push(set);
        sets.set(key, index);
      }
      file.rs = index;
    }
    return {
      version: CACHE_STORE_VERSION,
      engine: this.engine,
      writtenAt: Date.now(),
      ruleKeys: [...this.ruleKeys.keys()],
      ruleSets,
      inputs: [...this.inputs.keys()].map((id) => [id, this.inputValue(id)]),
      signatures: this.signatures,
      files: this.files,
      runs: this.runs,
      ...(this.graphEntry ? { graph: this.graphEntry } : {}),
      walks: this.walks,
      generated: this.generated,
      lastWrite: this.stats,
    };
  }

  /** `text` is set only when it is already built or a retained store will keep it. */
  private factsSection(): {
    pieces: Iterable<string>;
    text?: string;
    parsed?: Record<string, StoredFacts>;
  } {
    const paths = Object.keys(this.files);
    const loaded = this.loaded;
    if (
      !this.factsDirty &&
      this.loadedFactsText !== undefined &&
      loaded &&
      paths.length === Object.keys(loaded.files).length &&
      paths.every((path) => loaded.files[path]?.hash === this.files[path].hash)
    )
      return {
        pieces: [this.loadedFactsText],
        text: this.loadedFactsText,
        parsed: this.loadedFacts,
      };
    const facts: Record<string, StoredFacts> = {};
    for (const path of paths) {
      const stored = ownValue(this.facts, path) ?? ownValue(this.loadedFactsSection(), path);
      if (stored?.fileHash === this.files[path].hash) facts[path] = stored;
    }
    if (!residentStores) return { pieces: factsPieces(facts) };
    const text = serializeFacts(facts);
    return { pieces: [text], text, parsed: facts };
  }

  private loadedFactsSection(): Record<string, StoredFacts> {
    if (this.loadedFacts) return this.loadedFacts;
    try {
      const parsed: unknown = this.loadedFactsText ? JSON.parse(this.loadedFactsText) : {};
      // Doctor wrote this line, and an entry is used only when its fileHash matches the file.
      this.loadedFacts = isRecord(parsed) ? (parsed as Record<string, StoredFacts>) : {};
    } catch {
      this.loadedFacts = {};
    }
    if (this.resident) this.resident.facts = this.loadedFacts;
    return this.loadedFacts;
  }

  /** Input IDs of loaded indexes, which isStoreIndex checked are in range. */
  private loadedInputIds(indexes: readonly number[] | undefined): string[] {
    const inputs = this.loaded?.inputs ?? [];
    return (indexes ?? []).map((index) => inputs[index][0]);
  }

  private inputValid(index: number): boolean {
    let valid = this.validInputs.get(index);
    if (valid === undefined) {
      const entry = this.loaded?.inputs[index];
      valid = entry !== undefined && this.inputValue(entry[0]) === entry[1];
      this.validInputs.set(index, valid);
    }
    return valid;
  }

  private textHash(path: string, inputs: RuleInputs): string {
    let hash = this.hashCache.get(path);
    if (hash !== undefined) return hash;
    const stats = this.stat(path);
    const previous = this.loaded?.signatures[path];
    if (!inputs.hasText(path) && stats?.isFile() && previous && matches(previous, stats)) {
      hash = previous[5];
      this.signatures[path] = previous;
    } else {
      hash = textDigest(inputs.text(path));
      if (stats?.isFile() && hash !== "-" && this.enabled)
        this.recordSignature(path, stats, hash, previous);
    }
    this.hashCache.set(path, hash);
    return hash;
  }

  private recordSignature(path: string, stats: Stats, hash: string, previous?: Signature): void {
    const signature: Signature = [
      stats.size,
      stats.mtimeMs,
      stats.ctimeMs,
      stats.ino,
      this.startedAt,
      hash,
    ];
    this.signatures[path] = signature;
    // Refreshing only the recording time of a racy signature is not worth a store write.
    if (!previous || previous.some((value, index) => index !== 4 && value !== signature[index]))
      this.dirty = true;
    else this.signatures[path] = previous;
  }

  private stat(path: string): Stats | undefined {
    if (this.statCache.has(path)) return this.statCache.get(path);
    let stats: Stats | undefined;
    try {
      stats = statSync(path, { throwIfNoEntry: false });
    } catch {
      stats = undefined;
    }
    this.statCache.set(path, stats);
    return stats;
  }

  private internRuleKey(key: string): number {
    let index = this.ruleKeys.get(key);
    if (index === undefined) {
      index = this.ruleKeys.size;
      this.ruleKeys.set(key, index);
    }
    return index;
  }

  private internInput(id: string): number {
    let index = this.inputs.get(id);
    if (index === undefined) {
      index = this.inputs.size;
      this.inputs.set(id, index);
    }
    return index;
  }

  private storePath(): string {
    const path = resolve(this.dir, CACHE_STORE_FILE);
    assertCachePath(this.root, path);
    return path;
  }
}

const factsJson = new WeakMap<StoredFacts, string>();

/** `JSON.stringify(facts)`, reusing the text of File Facts a retained store already wrote. */
function serializeFacts(facts: Record<string, StoredFacts>): string {
  const entries: string[] = [];
  for (const [path, value] of Object.entries(facts)) {
    let json = factsJson.get(value);
    if (json === undefined) factsJson.set(value, (json = JSON.stringify(value)));
    entries.push(`${JSON.stringify(path)}:${json}`);
  }
  return `{${entries.join(",")}}`;
}

const FACTS_PIECE_LENGTH = 1 << 20;

/** The text `serializeFacts` gives, in pieces that are garbage once written. */
function* factsPieces(facts: Record<string, StoredFacts>): Generator<string> {
  let piece = "{";
  let separator = "";
  for (const [path, value] of Object.entries(facts)) {
    piece += `${separator}${JSON.stringify(path)}:${JSON.stringify(value)}`;
    separator = ",";
    if (piece.length < FACTS_PIECE_LENGTH) continue;
    yield piece;
    piece = "";
  }
  yield `${piece}}`;
}

function* storePieces(index: string, facts: Iterable<string>): Generator<string> {
  yield `${index}\n`;
  // readStore decodes the complete file into one string.
  let length = index.length + 1;
  for (const piece of facts) {
    length += piece.length;
    if (length > constants.MAX_STRING_LENGTH) throw new RangeError("Cache exceeds string limit");
    yield piece;
  }
}

interface LoadedStore {
  index: StoreIndex;
  factsText: string;
  facts?: Record<string, StoredFacts>;
}

const MAX_RESIDENT_STORES = 4;
let residentStores: Map<string, LoadedStore & { signature: string }> | undefined;
let pendingWrites: Array<() => void> | undefined;

/**
 * A long-lived Doctor process keeps parsed stores between Doctor Runs and writes them after the
 * run reported. A retained store is used only while the store file keeps the inode, size, and
 * times this process saw; any other writer renames a new file into place, so it is read again.
 */
export function retainCacheStores(): void {
  residentStores ??= new Map();
  deferStoreWrites();
}

/** Holds each store write until `flushStoreWrites`, so a run can report before it waits for disk. */
export function deferStoreWrites(): void {
  pendingWrites ??= [];
}

/** Writes every store a retained Doctor Run deferred, in run order. */
export function flushStoreWrites(): void {
  if (!pendingWrites?.length) return;
  const writes = pendingWrites.splice(0);
  for (const write of writes) {
    try {
      write();
    } catch {
      // Cache writes are best-effort and must not fail the next Doctor Run.
    }
  }
}

function readResidentStore(path: string): LoadedStore | undefined {
  if (!residentStores) return readStore(path);
  const signature = fileSignature(path);
  const resident = residentStores.get(path);
  if (resident && resident.signature === signature) return resident;
  residentStores.delete(path);
  const loaded = readStore(path);
  return loaded && signature ? retainStore(path, loaded, signature) : loaded;
}

function retainStore(path: string, store: LoadedStore, signature: string): LoadedStore {
  if (!residentStores) return store;
  residentStores.delete(path);
  const oldest = residentStores.keys().next().value;
  if (residentStores.size >= MAX_RESIDENT_STORES && oldest !== undefined)
    residentStores.delete(oldest);
  const resident = { ...store, signature };
  residentStores.set(path, resident);
  return resident;
}

function fileSignature(path: string): string | undefined {
  const stats = statSync(path, { throwIfNoEntry: false });
  return stats && signatureOf(stats);
}

function signatureOf(stats: Stats): string {
  return `${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
}

export function readCacheStatus(root: string, dir: string): CacheStatus {
  assertCacheDirectory(resolve(root), dir);
  const path = resolve(dir, CACHE_STORE_FILE);
  const status: CacheStatus = {
    path,
    exists: false,
    bytes: 0,
    compatible: false,
    files: 0,
    ruleResults: { file: 0, run: 0 },
    inputs: 0,
    graph: false,
  };
  try {
    status.bytes = statSync(path).size;
    status.exists = true;
  } catch {
    return status;
  }
  const index = readStoreIndex(path);
  if (!index) return status;
  let fileResults = 0;
  for (const file of Object.values(index.files)) {
    fileResults += Object.keys(file.r ?? {}).length;
    if (file.rs !== undefined) fileResults += index.ruleSets[file.rs]?.length ?? 0;
  }
  return {
    ...status,
    version: index.version,
    compatible: index.engine === engineIdentity(),
    writtenAt: new Date(index.writtenAt).toISOString(),
    files: Object.keys(index.files).length,
    ruleResults: { file: fileResults, run: Object.keys(index.runs).length },
    inputs: index.inputs.length,
    graph: Boolean(index.graph),
    ...(index.lastWrite ? { lastWrite: index.lastWrite } : {}),
  };
}

export function serializeDiagnostics(
  diagnostics: readonly Diagnostic[],
): StoredDiagnostic[] | undefined {
  const stored: StoredDiagnostic[] = [];
  for (const item of diagnostics) {
    const nostics = item.diagnostic;
    if (nostics.cause !== undefined) return undefined;
    stored.push({
      ...item,
      diagnostic: {
        code: nostics.code,
        why: nostics.why,
        ...(nostics.fix === undefined ? {} : { fix: nostics.fix }),
        ...(nostics.docs === undefined ? {} : { docs: nostics.docs }),
        ...(nostics.sources === undefined ? {} : { sources: nostics.sources }),
      },
    });
  }
  return stored;
}

export function reviveDiagnostic(stored: StoredDiagnostic): Diagnostic {
  const diagnostic = new NosticsDiagnostic(stored.diagnostic);
  diagnostic.stack = undefined;
  return { ...stored, diagnostic };
}

export function cleanCacheDirectory(root: string, dir: string): void {
  assertCacheDirectory(resolve(root), dir);
  let stats;
  try {
    stats = lstatSync(dir);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  if (stats.isSymbolicLink()) {
    try {
      assertCacheDirectory(realpathSync(root), realpathSync(dir));
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        rmSync(dir, { force: true });
        return;
      }
      throw error;
    }
  } else {
    assertCacheDirectory(realpathSync(root), realpathSync(dir));
    if (!stats.isDirectory()) {
      throw new Error("Doctor cache directory must be a directory.");
    }
  }
  rmSync(dir, { recursive: true, force: true });
}
