import type { Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  connectSocket,
  doctorProcessPaths,
  receiveMessage,
  requestDoctorProcess,
  sendMessage,
  type DoctorProcessRequest,
} from "../../src/doctor-process/protocol.ts";
import { serveDoctorProcess, type DoctorProcessServer } from "../../src/doctor-process/server.ts";

const report = vi.hoisted(() => ({
  text: "",
  runs: 0,
  held: undefined as Promise<void> | undefined,
}));

vi.mock("../../src/cli-main.ts", () => ({
  async main() {
    report.runs++;
    await report.held;
    process.stdout.write(report.text);
    return 0;
  },
}));

const IDLE_MS = 100;
let root: string;
let server: DoctorProcessServer;
let stalled: Socket;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "vite-doctor-slow-reader-"));
  report.runs = 0;
  report.held = undefined;
  const paths = doctorProcessPaths(root);
  server = (await serveDoctorProcess({ root, key: "test", paths, idleTimeoutMs: IDLE_MS }))!;
  stalled = await connectSocket(server.state.socket);
});

afterEach(async () => {
  stalled.destroy();
  await server.stop();
  await rm(root, { recursive: true, force: true });
});

test("a client that stops reading does not hold up the next run and still gets its report", async () => {
  report.text = "x".repeat(2 * 1024 * 1024);
  await sendMessage(stalled, runRequest());

  expect(await requestDoctorProcess(server.state, runRequest({ CLIENT: "next" }))).toEqual(
    expectedResponse(),
  );

  // The process outlives its idle timeout while a report is unread.
  await sleep(IDLE_MS * 3);
  expect(await requestDoctorProcess(server.state, statusRequest())).toMatchObject({
    activity: { runs: 2, queued: 0 },
  });
  expect(await receiveMessage(stalled)).toEqual(expectedResponse());
  stalled.destroy();
  await server.closed;
});

test("stopping waits for a client that has not read its report", async () => {
  report.text = "x".repeat(2 * 1024 * 1024);
  await sendMessage(stalled, runRequest());
  await requestDoctorProcess(server.state, runRequest({ CLIENT: "next" }));

  const closed = vi.fn();
  const stopping = server.stop().then(closed);
  await sleep(100);
  expect(closed).not.toHaveBeenCalled();

  expect(await receiveMessage(stalled)).toEqual(expectedResponse());
  stalled.destroy();
  await stopping;
});

test("runs wait for the client once too much output is unread", async () => {
  report.text = "x".repeat(16 * 1024 * 1024);
  await sendMessage(stalled, runRequest());
  await vi.waitFor(() => expect(report.runs).toBe(1));
  const next = requestDoctorProcess(server.state, runRequest({ CLIENT: "next" }));

  await sleep(1500);
  expect(report.runs).toBe(1);

  stalled.destroy();
  expect(await next).toMatchObject({ kind: "output", exitCode: 0 });
  expect(report.runs).toBe(2);
});

test("a client that stops reading does not hold up the others that share its run", async () => {
  report.text = "x".repeat(7 * 1024 * 1024);
  const release = Promise.withResolvers<void>();
  report.held = release.promise;
  const first = requestDoctorProcess(server.state, runRequest({ CLIENT: "first" }));
  await vi.waitFor(() => expect(report.runs).toBe(1));
  await sendMessage(stalled, runRequest());
  const gone = await connectSocket(server.state.socket);
  await sendMessage(gone, runRequest());
  const sharing = requestDoctorProcess(server.state, runRequest());
  // Answered only after the server has read the requests above.
  await requestDoctorProcess(server.state, statusRequest());
  gone.destroy();
  release.resolve();

  expect(await first).toEqual(expectedResponse());
  expect(await sharing).toEqual(expectedResponse());
  const next = requestDoctorProcess(server.state, runRequest({ CLIENT: "next" }));
  await vi.waitFor(() => expect(report.runs).toBe(3), { timeout: 5000 });
  expect(await next).toEqual(expectedResponse());
  expect(await receiveMessage(stalled)).toEqual(expectedResponse());
  expect(report.runs).toBe(3);
});

/** Requests with another `env` never share a run. */
function runRequest(env: Record<string, string> = {}): DoctorProcessRequest {
  const { token, key } = server.state;
  return { kind: "run", token, key, root, cwd: root, args: ["."], env };
}

function statusRequest(): DoctorProcessRequest {
  return { kind: "status", token: server.state.token };
}

function expectedResponse() {
  const output = [[1, Buffer.from(report.text).toString("base64")]];
  return { kind: "output", exitCode: 0, output };
}
