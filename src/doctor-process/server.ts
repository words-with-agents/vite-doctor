import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lstatSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { processIsAlive } from "../core/internal/cache-directory.js";
import { errorCode, isRecord, isStringRecord, isStringArray } from "../core/internal/utils.js";
import { viteDoctorVersion } from "../version.js";
import { captureRun, DoctorEngine } from "./engine.js";
import {
  connectSocket,
  doctorProcessRoot,
  encodeMessage,
  ensurePrivateDirectory,
  protocolVersion,
  receiveMessage,
  removeDoctorProcessState,
  sendEncoded,
  writeDoctorProcessState,
  writesProjectFiles,
  type DoctorProcessPaths,
  type DoctorProcessRequest,
  type DoctorProcessResponse,
  type DoctorProcessState,
} from "./protocol.js";

/**
 * A Doctor Run blocks the event loop, so a client gets this long to read its report before the next
 * run starts. Clients read into memory, which takes milliseconds unless they are suspended.
 */
const DELIVERY_GRACE_MS = 1000;
/** Past this much unread output, the next run waits for the client instead of buffering more. */
const MAX_UNREAD_BYTES = 16 * 1024 * 1024;

export interface DoctorProcessServerOptions {
  root: string;
  key: string;
  paths: DoctorProcessPaths;
  idleTimeoutMs: number;
}

export interface DoctorProcessServer {
  state: DoctorProcessState;
  /** Resolves once the process stopped serving and removed its socket and state. */
  closed: Promise<void>;
  stop(): Promise<void>;
}

/** Reads the options a client passes to a Doctor process it starts. */
export function parseServerOptions(text = ""): DoctorProcessServerOptions {
  const options: unknown = JSON.parse(text);
  if (!isRecord(options)) throw new Error("Invalid Doctor process options.");
  const { root, key, paths, idleTimeoutMs } = options;
  if (
    typeof root !== "string" ||
    typeof key !== "string" ||
    typeof idleTimeoutMs !== "number" ||
    !(idleTimeoutMs > 0) ||
    !isDoctorProcessPaths(paths)
  ) {
    throw new Error("Invalid Doctor process options.");
  }
  return { root, key, paths, idleTimeoutMs };
}

/**
 * Serves Doctor Runs for one project root over a local socket. Returns undefined when another
 * Doctor process already serves this root.
 */
export async function serveDoctorProcess(
  options: DoctorProcessServerOptions,
): Promise<DoctorProcessServer | undefined> {
  const { paths } = options;
  if (!ensurePrivateDirectory(paths.directory)) {
    throw new Error(`Doctor process directory ${paths.directory} is not private to this user.`);
  }
  const engine = new DoctorEngine();
  const token = randomBytes(24).toString("hex");
  const sockets = new Set<Socket>();
  /** The clients of each run that has not started, by what decides its report. */
  const waiting = new Map<string, Socket[]>();
  let unreadBytes = 0;
  let stopping: Promise<void> | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => (resolveClosed = resolve));

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    void handle(socket);
  });
  if (!(await listen(server, paths.socket))) return undefined;
  const socketIdentity = socketFileIdentity(paths.socket);

  const state: DoctorProcessState = {
    protocol: protocolVersion(),
    pid: process.pid,
    root: options.root,
    key: options.key,
    version: viteDoctorVersion,
    node: process.version,
    socket: paths.socket,
    log: paths.log,
    token,
    startedAt: new Date().toISOString(),
    idleTimeoutMs: options.idleTimeoutMs,
  };
  writeDoctorProcessState(paths, state);
  armIdleTimer();

  async function handle(socket: Socket): Promise<void> {
    let message: unknown;
    try {
      message = await receiveMessage(socket);
    } catch {
      socket.destroy();
      return;
    }
    if (!isRecord(message) || !sameToken(message.token, token)) {
      socket.destroy();
      return;
    }
    const reply = (response: DoctorProcessResponse) => deliver([socket], response);
    if (message.kind === "status") {
      const memory = process.memoryUsage();
      await reply({
        kind: "status",
        activity: {
          pid: process.pid,
          runs: engine.runs,
          queued: engine.queued,
          lastRunAt: engine.lastRunAt?.toISOString(),
          rssBytes: memory.rss,
          heapUsedBytes: memory.heapUsed,
        },
      });
      return;
    }
    if (message.kind === "stop") {
      await reply({ kind: "stopping" });
      void stop();
      return;
    }
    // Enforced here as well as in the client: the Doctor process never runs an invocation that
    // loads executable config or host Doctor Extensions, whoever connects.
    const request = runRequest(message);
    if (!request || doctorProcessRoot(request.args, request.cwd) !== request.root) {
      await reply({
        kind: "error",
        message: "The Doctor process does not serve this request.",
      });
      return;
    }
    if (stopping || request.key !== options.key || request.root !== options.root) {
      await reply({ kind: "mismatch" });
      if (request.key !== options.key) void stop();
      return;
    }
    // A run reads the project once it starts, so its report is current for every client that asked
    // before then. A client that asks later gets another run, since files may have changed.
    const shared = writesProjectFiles(request.args) ? undefined : sharedRunKey(request);
    // A client that asks after a queued write must read what it wrote, not join a run ahead of it.
    if (shared === undefined) waiting.clear();
    const joined = shared === undefined ? undefined : waiting.get(shared);
    if (joined) {
      joined.push(socket);
      return;
    }
    const clients = [socket];
    if (shared !== undefined) waiting.set(shared, clients);
    clearTimeout(idleTimer);
    await engine
      .enqueue(
        async () => {
          const { main } = await import("../cli-main.js");
          const result = await captureRun(request.env, () =>
            main(request.args, request.cwd, { affectedFiles: request.affectedFiles }),
          );
          await deliver(clients, { kind: "output", ...result });
        },
        () => {
          // After a write, the key may belong to a later run that clients can still join.
          if (shared !== undefined && waiting.get(shared) === clients) waiting.delete(shared);
          return clients.some((client) => client.writable);
        },
      )
      .catch(async (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        await deliver(clients, { kind: "error", message });
      });
    armIdleTimer();
  }

  /**
   * Resolves once the clients have read `response` or left, or after a grace period, so a client that
   * stopped reading does not hold up the runs queued behind its own. The rest still goes out as it
   * reads. The clients share one encoded copy, whatever its size.
   */
  async function deliver(clients: Socket[], response: DoctorProcessResponse): Promise<void> {
    const message = encodeMessage(response);
    unreadBytes += message.length;
    const delivered = Promise.allSettled(
      clients.map((client) => sendEncoded(client, message).finally(() => client.end())),
    ).finally(() => {
      unreadBytes -= message.length;
    });
    if (unreadBytes > MAX_UNREAD_BYTES) {
      await delivered;
      return;
    }
    await Promise.race([delivered, sleep(DELIVERY_GRACE_MS, undefined, { ref: false })]);
  }

  function armIdleTimer(): void {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (engine.queued === 0 && unreadBytes === 0) void stop();
      else armIdleTimer();
    }, options.idleTimeoutMs);
    idleTimer.unref();
  }

  function stop(): Promise<void> {
    stopping ??= (async () => {
      clearTimeout(idleTimer);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await engine.idle();
      for (const socket of sockets) socket.destroy();
      removeDoctorProcessState(paths, token);
      // A replacement may already listen on the same path once this server stopped accepting.
      if (socketIdentity && socketFileIdentity(paths.socket) === socketIdentity)
        rmSync(paths.socket, { force: true });
      resolveClosed();
    })();
    return stopping;
  }

  return { state, closed, stop };
}

/** Listens on `path`, replacing a socket file that no live Doctor process answers on. */
async function listen(server: Server, path: string): Promise<boolean> {
  try {
    await listenOnce(server, path);
    return true;
  } catch (error) {
    if (errorCode(error) !== "EADDRINUSE") throw error;
  }
  // Two starting processes that both find the file stale would each remove it, and the second
  // would unlink the socket the first just bound. Only the claim holder checks and replaces it.
  const claim = process.platform === "win32" ? undefined : await claimSocket(path);
  try {
    try {
      (await connectSocket(path)).destroy();
      return false;
    } catch {
      // Nothing answers on the socket, so it is a stale file left by a process that exited.
    }
    if (claim) rmSync(path, { force: true });
    try {
      await listenOnce(server, path);
      return true;
    } catch (error) {
      if (errorCode(error) === "EADDRINUSE") return false;
      throw error;
    }
  } finally {
    if (claim) rmSync(claim, { force: true });
  }
}

/** Waits until this process holds the only live claim on replacing the socket file at `path`. */
async function claimSocket(path: string): Promise<string> {
  const directory = dirname(path);
  const prefix = `${basename(path)}.claim-`;
  for (let attempt = 0; attempt < 200; attempt++) {
    const name = `${prefix}${process.pid}-${randomUUID()}`;
    const claim = join(directory, name);
    // Publish the claim before looking for others, so two processes cannot both see none.
    writeFileSync(claim, "", { flag: "wx", mode: 0o600 });
    let contended = false;
    for (const entry of readdirSync(directory)) {
      if (entry === name || !entry.startsWith(prefix)) continue;
      if (processIsAlive(Number.parseInt(entry.slice(prefix.length), 10))) contended = true;
      else rmSync(join(directory, entry), { force: true });
    }
    if (!contended) return claim;
    rmSync(claim, { force: true });
    await sleep(5 + Math.random() * 20);
  }
  throw new Error("Timed out waiting for another Doctor process to finish starting.");
}

function socketFileIdentity(path: string): string | undefined {
  if (process.platform === "win32") return undefined;
  const stats = lstatSync(path, { throwIfNoEntry: false });
  return stats && `${stats.dev}:${stats.ino}`;
}

function listenOnce(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function sameToken(value: unknown, token: string): boolean {
  if (typeof value !== "string" || value.length !== token.length) return false;
  return timingSafeEqual(Buffer.from(value), Buffer.from(token));
}

function runRequest(
  message: Record<string, unknown>,
): Extract<DoctorProcessRequest, { kind: "run" }> | undefined {
  const { kind, token, key, root, cwd, args, affectedFiles, env } = message;
  if (
    kind !== "run" ||
    typeof token !== "string" ||
    typeof key !== "string" ||
    typeof root !== "string" ||
    typeof cwd !== "string" ||
    !isStringArray(args) ||
    (affectedFiles !== undefined && !isStringArray(affectedFiles)) ||
    !isStringRecord(env)
  )
    return undefined;
  return { kind, token, key, root, cwd, args, affectedFiles, env };
}

/** Two requests with the same key get the same report from one run. */
function sharedRunKey(request: Extract<DoctorProcessRequest, { kind: "run" }>): string {
  const env = Object.keys(request.env)
    .sort()
    .map((key) => [key, request.env[key]]);
  return JSON.stringify([request.cwd, request.args, request.affectedFiles, env]);
}

function isDoctorProcessPaths(value: unknown): value is DoctorProcessPaths {
  return (
    isRecord(value) &&
    typeof value.directory === "string" &&
    typeof value.socket === "string" &&
    typeof value.state === "string" &&
    typeof value.log === "string"
  );
}
