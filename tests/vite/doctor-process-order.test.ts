import { mkdtemp, rm } from "node:fs/promises";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  connectSocket,
  doctorProcessPaths,
  receiveMessage,
  requestDoctorProcess,
  sendMessage,
} from "../../src/doctor-process/protocol.ts";
import { serveDoctorProcess, type DoctorProcessServer } from "../../src/doctor-process/server.ts";

const project = vi.hoisted(() => ({
  content: "old",
  runs: [] as string[],
  held: new Map<string, Promise<void>>(),
}));

vi.mock("../../src/cli-main.ts", () => ({
  async main(args: string[]) {
    const name = args.join(" ");
    project.runs.push(name);
    if (name.includes("--")) project.content = "new";
    process.stdout.write(project.content);
    await project.held.get(name);
    return 0;
  },
}));

let root: string;
let server: DoctorProcessServer;
let sockets: Socket[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "vite-doctor-order-"));
  project.content = "old";
  project.runs = [];
  project.held.clear();
  sockets = [];
  const paths = doctorProcessPaths(root);
  server = (await serveDoctorProcess({ root, key: "test", paths, idleTimeoutMs: 60_000 }))!;
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  await server.stop();
  await rm(root, { recursive: true, force: true });
});

test.each([
  "--fix",
  "--unsafe-fix",
  "--baseline=b.json --update-baseline",
  "--baseline=b.json --prune-baseline",
])("a read that asks after a queued write reports what it wrote: %s", async (flags) => {
  const write = [".", ...flags.split(" ")];
  const releaseBlocker = hold("");
  const releaseRead = hold(".");
  const blocker = await send([]);
  await ran(1);
  const before = await send(["."]);
  const writing = await send(write);
  const after = await send(["."]);

  releaseBlocker();
  await ran(2);
  // The first group has started and must not have taken the later one with it.
  const joining = await send(["."]);
  releaseRead();

  expect(await Promise.all([blocker, before, writing, after, joining].map(read))).toEqual([
    "old",
    "old",
    "new",
    "new",
    "new",
  ]);
  expect(project.runs).toEqual(["", ".", write.join(" "), "."]);
});

test("a cancelled read before a write leaves the reads after it sharing one run", async () => {
  const releaseBlocker = hold("");
  const releaseWrite = hold(". --fix");
  await send([]);
  await ran(1);
  const cancelled = await send(["."]);
  await send([".", "--fix"]);
  const after = await send(["."]);
  cancelled.destroy();

  releaseBlocker();
  await ran(2);
  const joining = await send(["."]);
  releaseWrite();

  expect(await Promise.all([after, joining].map(read))).toEqual(["new", "new"]);
  expect(project.runs).toEqual(["", ". --fix", "."]);
});

function hold(name: string): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  project.held.set(name, promise);
  return resolve;
}

async function ran(count: number): Promise<void> {
  await vi.waitFor(() => expect(project.runs).toHaveLength(count));
}

/** Resolves once the server has queued the request, so requests queue in the order they are sent. */
async function send(args: string[]): Promise<Socket> {
  const { token, key, socket: path } = server.state;
  const socket = await connectSocket(path);
  sockets.push(socket);
  await sendMessage(socket, { kind: "run", token, key, root, cwd: root, args, env: {} });
  await requestDoctorProcess(server.state, { kind: "status", token });
  return socket;
}

async function read(socket: Socket): Promise<string> {
  const response = (await receiveMessage(socket)) as { output: [number, string][] };
  return response.output.map(([, chunk]) => Buffer.from(chunk, "base64").toString()).join("");
}
