export interface InventoryFinding {
  corpus: string;
  code: string;
  rule: string;
  severity?: string;
  confidence?: string;
  file?: string;
  line?: number;
  message?: string;
}
export interface CodeRow {
  code: string;
  rule: string;
  findings: number;
  corpora: number;
}
export function tallyCodes(
  findings: Pick<InventoryFinding, "corpus" | "code" | "rule">[],
): CodeRow[];
export function codeTable(rows: CodeRow[]): string;
export function inventoryFindings(corpus: string, diagnostic: unknown): InventoryFinding[];
