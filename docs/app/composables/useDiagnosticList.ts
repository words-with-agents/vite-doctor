import type { Pack } from "../utils/guides";

// Keep the filter and return target out of canonical Diagnostic Reference URLs.
export function useDiagnosticList() {
  return useState<{ pack?: Pack; filter: string; selected?: string }>("diagnostic-list", () => ({
    filter: "",
  }));
}
