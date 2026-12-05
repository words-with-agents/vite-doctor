import { isAbsolute, normalize } from "pathe";
import { invalidRuleOptions } from "../../../core/internal-diagnostic-handles.js";

export interface CanonicalHelper {
  name: string;
  /** Project-relative path of the file that defines it. */
  file: string;
  /** What the copies import it from, when that is not the package name or a relative path. */
  import?: string;
}

export interface CanonicalOptions {
  canonical: CanonicalHelper[];
}

/** The `canonical` option that TS0023 and TS0024 take: the helper a project keeps. */
export function readCanonicalOptions(ruleId: string, options: unknown): CanonicalOptions {
  if (options === undefined) return { canonical: [] };
  const invalid = invalidRuleOptions(ruleId);
  if (!options || typeof options !== "object" || Array.isArray(options))
    throw invalid("options must be an object with `canonical`");
  const { canonical = [], ...unknown } = options as Record<string, unknown>;
  const extra = Object.keys(unknown);
  if (extra.length) throw invalid(`unknown option ${extra.map((key) => `\`${key}\``).join(", ")}`);
  if (!Array.isArray(canonical)) throw invalid("`canonical` must be an array");
  return {
    canonical: canonical.map((entry: unknown, index) => {
      const where = `canonical[${index}]`;
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        throw invalid(`\`${where}\` must be an object with \`name\` and \`file\``);
      const { name, file, import: source, ...rest } = entry as Record<string, unknown>;
      const keys = Object.keys(rest);
      if (keys.length)
        throw invalid(
          `\`${where}\` has unknown option ${keys.map((key) => `\`${key}\``).join(", ")}`,
        );
      if (typeof name !== "string" || !name)
        throw invalid(`\`${where}.name\` must be a function name`);
      if (typeof file !== "string" || !file || isAbsolute(file) || /^[a-z]:/i.test(file))
        throw invalid(`\`${where}.file\` must be a path relative to the project root`);
      const path = normalize(file);
      if (path === "." || path === ".." || path.startsWith("../") || /^(?:\/|[a-z]:)/i.test(path))
        throw invalid(`\`${where}.file\` must be a path relative to the project root`);
      if (source !== undefined && (typeof source !== "string" || !source))
        throw invalid(`\`${where}.import\` must be a module specifier`);
      return { name, file: path, import: source };
    }),
  };
}
