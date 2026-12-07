export function baseUtility(token: string): string {
  const parts = splitVariants(token);
  // splitVariants always returns at least one part, the utility after the last variant.
  return parts[parts.length - 1];
}

export function arbitraryUtility(token: string) {
  const parts = splitVariants(token);
  const base = parts.pop()!;
  const match =
    /^(!?)(-?)([a-z][\w-]*?)-\[([^\]]+)\](\/(?:[\w.%]+|\[[^\]]*\]|\([^)]*\)))?(!?)$/.exec(base);
  if (!match) return undefined;
  const [, leading, negative, utility, raw, modifier = "", trailing] = match;
  const hint = /^[a-z][a-z-]*:/.exec(raw)?.[0] ?? "";
  return {
    variants: parts.length ? `${parts.join(":")}:` : "",
    leading,
    negative,
    utility,
    hint: hint.slice(0, -1),
    value: raw.slice(hint.length),
    modifier,
    trailing,
  };
}

const colorPrefix =
  /^(ring-offset|border-[xytrblse]|inset-ring|inset-shadow|text-shadow|drop-shadow|bg|text|border|ring|shadow|divide|outline|decoration|accent|caret|fill|stroke|from|via|to|placeholder)-(.+)$/;

export function colorUtility(base: string, tokens: ReadonlySet<string>) {
  const match = colorPrefix.exec(base);
  const utility = match?.[1];
  const value = match?.[2];
  if (utility && value && tokens.has(value)) return { utility, value };
  // A token can itself start with a segment such as `offset-` or `s-`.
  const dash = utility?.indexOf("-") ?? -1;
  if (dash < 0 || !utility || !value || utility === "drop-shadow") return undefined;
  const suffix = `${utility.slice(dash + 1)}-${value}`;
  if (tokens.has(suffix)) return { utility: utility.slice(0, dash), value: suffix };
  return undefined;
}

/** The utility a class names, without variants, importance or an opacity modifier. */
export function plainUtility(className: string): string {
  return baseUtility(className)
    .replace(/^!|!$/g, "")
    .replace(/\/(?:[\w.%]+|\[[^[\]]*\]|\([^()]*\))$/, "");
}

export function splitVariants(token: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = "";
  for (let index = 0; index < token.length; index++) {
    const char = token[index];
    if (char === "\\") index++;
    else if (quote) {
      if (char === quote) quote = "";
    } else if (depth && (char === '"' || char === "'")) quote = char;
    else if (char === "[" || char === "(") depth++;
    else if (char === "]" || char === ")") depth--;
    else if (char === ":" && depth === 0) {
      parts.push(token.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(token.slice(start));
  return parts;
}
