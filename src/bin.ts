#!/usr/bin/env node
import { readFileSync } from "node:fs";
import module from "node:module";
import { runCli } from "./cli-run.js";
import { holdProcessStdout, writeStdout } from "./cli-stdout.js";

// Must run before cli-main is imported so the Doctor graph and its parsers hit the cache.
// Node skips it when NODE_DISABLE_COMPILE_CACHE is set.
module.enableCompileCache();
// The process ends after the run: output that arrives late, such as a worker thread's, still
// belongs on stderr.
holdProcessStdout();
if (process.argv.length === 3 && ["--help", "-h"].includes(process.argv[2])) {
  const { selectDoctorPresentation } = await import("./core/internal/agent-runtime.js");
  const format = selectDoctorPresentation().format;
  writeStdout(readFileSync(new URL(`./help-${format}.txt`, import.meta.url), "utf8"));
} else {
  process.exitCode = await runCli();
}
