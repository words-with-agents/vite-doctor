type Token = { kind: "id" | "str" | "punct"; text: string };

const REGEX_PRECEDERS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);
const MEMBER_MODIFIERS = new Set([
  "async",
  "get",
  "set",
  "static",
  "public",
  "private",
  "protected",
  "readonly",
  "override",
  "declare",
  "abstract",
]);

/**
 * Splits source that no parser accepts into identifiers, string literals and punctuation, with
 * comments and regular expressions dropped. A parser throws the whole tree away on a syntax error,
 * so this is the only way to read what a broken file still names.
 */
function decodeEscapes(raw: string): string {
  return raw.replace(
    /\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2})|([^]))/gi,
    (match: string, braced?: string, unicode?: string, hex?: string, other?: string) => {
      const code = braced ?? unicode ?? hex;
      if (code === undefined) return other ?? "";
      const point = Number.parseInt(code, 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : match;
    },
  );
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  // Brace depths that return to a template literal's text when they close.
  const templates: number[] = [];
  let depth = 0;
  let index = 0;
  const previous = () => tokens.at(-1);
  const readTemplate = () => {
    let text = "";
    while (index < source.length) {
      const char = source[index++];
      if (char === "\\") text += char + (source[index++] ?? "");
      else if (char === "`") return tokens.push({ kind: "str", text: decodeEscapes(text) });
      else if (char === "$" && source[index] === "{") {
        index++;
        templates.push(depth++);
        tokens.push({ kind: "punct", text: "${" });
        return;
      } else text += char;
    }
  };
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (/\s/.test(char)) index++;
    else if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index++;
    } else if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end === -1 ? source.length : end + 2;
    } else if (char === '"' || char === "'") {
      let text = "";
      index++;
      while (index < source.length && source[index] !== char && source[index] !== "\n") {
        if (source[index] === "\\") text += source[index++];
        text += source[index++] ?? "";
      }
      index++;
      tokens.push({ kind: "str", text: decodeEscapes(text) });
    } else if (char === "`") {
      index++;
      readTemplate();
    } else if (/[\w$]/.test(char) || char > "\x7f") {
      const start = index;
      while (index < source.length && (/[\w$]/.test(source[index]) || source[index] > "\x7f")) {
        index++;
      }
      tokens.push({ kind: "id", text: source.slice(start, index) });
    } else if (char === "/") {
      const before = previous();
      const divides =
        before !== undefined &&
        (before.kind === "str" ||
          (before.kind === "id" && !REGEX_PRECEDERS.has(before.text)) ||
          [")", "]", "}"].includes(before.text));
      if (divides) {
        index++;
        tokens.push({ kind: "punct", text: "/" });
      } else {
        index++;
        for (let inClass = false; index < source.length && source[index] !== "\n"; index++) {
          if (source[index] === "\\") index++;
          else if (source[index] === "[") inClass = true;
          else if (source[index] === "]") inClass = false;
          else if (source[index] === "/" && !inClass) break;
        }
        index++;
        tokens.push({ kind: "id", text: "/regex/" });
      }
    } else if (char === "?" && next === "." && !/\d/.test(source[index + 2] ?? "")) {
      index += 2;
      tokens.push({ kind: "punct", text: "?." });
    } else {
      index++;
      if (char === "{") depth++;
      if (char === "}") {
        depth--;
        if (templates.at(-1) === depth) {
          templates.pop();
          tokens.push({ kind: "punct", text: "}`" });
          readTemplate();
          continue;
        }
      }
      tokens.push({ kind: "punct", text: char });
    }
  }
  return tokens;
}

function tokenAt(tokens: Token[], index: number): Token | undefined {
  return index < 0 ? undefined : tokens.at(index);
}

/** Whether the `{` at `open` lists the names of an import or export, where `{ doctor }` is no key. */
function opensSpecifierList(tokens: Token[], open: number): boolean {
  const before = tokenAt(tokens, open - 1)?.text;
  if (before === "import" || before === "export") return true;
  if (before === "type")
    return ["import", "export"].includes(tokenAt(tokens, open - 2)?.text ?? "");
  return before === "," && tokenAt(tokens, open - 3)?.text === "import";
}

/** The index after the `)` that closes the `(` at `open`. */
function closingParen(tokens: Token[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index++) {
    if (tokens[index].text === "(") depth++;
    if (tokens[index].text === ")" && --depth === 0) return index + 1;
  }
  return tokens.length;
}

/**
 * Whether a file that does not parse still names a `doctor` key or `defineDoctorConfig`: as a
 * property key, shorthand property, method, binding name or member access, or as the string key
 * `["doctor"]`. Importing the `doctor` plugin or calling it names no key.
 */
export function namesDoctorKeyInMalformedSource(source: string): boolean {
  const tokens = tokenize(source);
  // `true` for a brace that holds object, class or pattern members.
  const braces: boolean[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.text === "{" && token.kind === "punct") {
      braces.push(!opensSpecifierList(tokens, index));
      continue;
    }
    if (token.text === "}" && token.kind === "punct") {
      braces.pop();
      continue;
    }
    if (token.kind === "id" && token.text === "defineDoctorConfig") return true;
    if (token.text !== "doctor" || token.kind === "punct") continue;
    const before = tokenAt(tokens, index - 1);
    const after = tokenAt(tokens, index + 1);
    if (token.kind === "id" && (before?.text === "." || before?.text === "?.")) return true;
    if (
      token.kind === "str" &&
      (before?.text === "[" || before?.text === ">") &&
      [")", "]", "!", "as", "satisfies"].includes(after?.text ?? "")
    )
      return true;
    if (!braces.at(-1)) continue;
    if (after?.text === ":" && before?.text !== "?") return true;
    const startsMember =
      before?.kind === "punct"
        ? ["{", ",", ";", "}", "*"].includes(before.text)
        : MEMBER_MODIFIERS.has(before?.text ?? "");
    if (!startsMember || token.kind !== "id") continue;
    if ([",", "}", "="].includes(after?.text ?? "")) return true;
    if (after?.text === "(") {
      const closing = tokenAt(tokens, closingParen(tokens, index + 1))?.text;
      if (closing === "{" || closing === ":") return true;
    }
  }
  return false;
}
