import module from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import type {
  SurfaceReportInput,
  SurfaceWorkerMessage,
  SurfaceWorkerResolution,
} from "./plugin-run.js";

// Every save starts a new worker, and the host's compile cache does not reach it. This must run
// before the Doctor graph is imported so that the graph and its parsers hit the cache.
module.enableCompileCache();

if (!parentPort) throw new Error("plugin-worker runs only as a worker thread.");
const port = parentPort;
const pending = new Map<number, ReturnType<typeof Promise.withResolvers<string | undefined>>>();
let nextRequest = 0;
const send = (message: SurfaceWorkerMessage) => port.postMessage(message);
const detached = Promise.withResolvers<void>();
port.on("message", (reply: SurfaceWorkerResolution | "flush") => {
  if (reply === "flush") return detached.resolve();
  const waiting = pending.get(reply.request);
  pending.delete(reply.request);
  if ("error" in reply) waiting?.reject(new Error(reply.error));
  else waiting?.resolve(reply.id);
});

try {
  const { deferStoreWrites, flushStoreWrites } = await import("./core/internal/cache-store.js");
  const { runSurfaceDoctor } = await import("./plugin-run.js");
  deferStoreWrites();
  const outcome = await runSurfaceDoctor(
    // The plugin starts this worker with the Surface Report input; Node types workerData as any.
    workerData as SurfaceReportInput,
    [],
    (source, importer) => {
      const request = nextRequest++;
      const waiting = Promise.withResolvers<string | undefined>();
      pending.set(request, waiting);
      send({ request, source, importer });
      return waiting.promise;
    },
  );
  send({ outcome });
  // A queued save can still cancel us until the host detaches this worker.
  await detached.promise;
  flushStoreWrites();
} catch (error) {
  send({ error: error instanceof Error ? error.message : String(error) });
} finally {
  port.close();
}
