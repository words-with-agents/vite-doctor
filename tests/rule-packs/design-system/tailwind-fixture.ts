import type { DoctorRule } from "../../../src/core/index.ts";
import { runProjectFixture } from "../../../src/core/testkit.ts";

export const tailwind = { tailwindcss: "^4.0.0" };
export const theme =
  '@import "tailwindcss";\n@theme { --color-primary: #3b82f6; --color-muted: #f4f4f5; }\n';

export function runTailwindFixture(rules: DoctorRule[], files: Record<string, string>) {
  return runProjectFixture({ framework: "vue", dependencies: tailwind, rules, files });
}
