import { describe, expect, it, vi } from "vite-plus/test";
import { writeCliError } from "../../src/cli-options.ts";
import { main } from "../../src/cli-main.ts";

describe("CLI text error next step and 80-column help", () => {
  it("appends a --help hint on text invocation errors without one", () => {
    let stderr = "";
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string) => {
      stderr += String(chunk);
      return true;
    }) as typeof process.stderr.write);
    try {
      writeCliError("Unknown option `--helpp`", "text", { kind: "invocation" });
      expect(stderr).toContain("Unknown option `--helpp`");
      expect(stderr).toContain("vite-doctor --help");
      stderr = "";
      writeCliError("Try --help.", "text");
      expect(stderr).toBe("Try --help.\n");
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps --help lines within 80 columns", async () => {
    let stdout = "";
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write);
    try {
      const code = await main(["--help"]);
      expect(code).toBe(0);
      for (const line of stdout.split("\n")) {
        expect(line.length).toBeLessThanOrEqual(80);
      }
    } finally {
      spy.mockRestore();
    }
  });
});
