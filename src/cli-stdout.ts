type Write = typeof process.stdout.write;

type ReportWrite = (chunk: string | Uint8Array, done?: () => void) => boolean;
let reportWrite: ReportWrite | undefined;

/**
 * Keeps stdout for Doctor's own output. While Doctor holds it, anything else written to stdout,
 * such as a config, a Vite plugin, or daisyUI's banner from @shadcn/lint's Tailwind worker, goes
 * to stderr, so a JSON or SARIF report stays parseable. Returns the release; nested holds share
 * the outer one.
 */
export function holdStdout(): () => void {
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

export function writeStdout(chunk: string | Uint8Array, done?: () => void): void {
  if (reportWrite) reportWrite(chunk, done);
  else process.stdout.write(chunk, done);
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
