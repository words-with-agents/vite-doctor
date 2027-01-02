type Write = typeof process.stdout.write;

type ReportWrite = (chunk: string | Uint8Array, done?: () => void) => boolean;
let reportWrite: ReportWrite | undefined;
let epipeGuarded = false;

/**
 * Keeps stdout for Doctor's own output. While Doctor holds it, anything else written to stdout,
 * such as a config, a Vite plugin, or daisyUI's banner from @shadcn/lint's Tailwind worker, goes
 * to stderr, so a JSON or SARIF report stays parseable. Returns the release; nested holds share
 * the outer one.
 */
export function holdStdout(): () => void {
  if (!epipeGuarded) {
    epipeGuarded = true;
    process.stdout.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EPIPE") {
        if (process.stdout.listenerCount("error") === 1) process.exit(141);
        return;
      }
      if (process.stdout.listenerCount("error") === 1) throw error;
    });
  }
  if (reportWrite) return () => {};
  const own = Object.getOwnPropertyDescriptor(process.stdout, "write");
  reportWrite = process.stdout.write.bind(process.stdout);
  // One arrow cannot restate write's overloads; it forwards each of them to stderr unchanged.
  process.stdout.write = ((...args: Parameters<Write>) => process.stderr.write(...args)) as Write;
  return () => {
    if (own) Object.defineProperty(process.stdout, "write", own);
    else Reflect.deleteProperty(process.stdout, "write");
    reportWrite = undefined;
  };
}

export function writeStdout(...args: Parameters<ReportWrite>): void {
  if (reportWrite) reportWrite(...args);
  else process.stdout.write(...args);
}

/** Runs `run` and returns what it wrote through `writeStdout` instead of printing it. */
export async function captureStdout(
  run: () => Promise<number>,
): Promise<{ exitCode: number; stdout: string }> {
  const previous = reportWrite;
  const chunks: Buffer[] = [];
  reportWrite = (chunk, done) => {
    chunks.push(Buffer.from(chunk));
    done?.();
    return true;
  };
  try {
    return { exitCode: await run(), stdout: Buffer.concat(chunks).toString("utf8") };
  } finally {
    reportWrite = previous;
  }
}
