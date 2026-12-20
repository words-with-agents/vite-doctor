// Compiles a vue-router route path into the RegExp vue-router matches it with.
// Ported from vue-router's `tokenizePath` and `tokensToParser` (MIT, Eduardo San Martin Morote),
// keeping the default options (case-insensitive, non-strict, anchored). Only the RegExp is built.

type Token =
  | { type: "static"; value: string }
  | { type: "param"; value: string; regexp: string; repeatable: boolean; optional: boolean };

type TokenizerState = "static" | "param" | "paramRegExp" | "paramRegExpEnd" | "escape";

const BASE_PARAM_PATTERN = "[^/]+?";
const REGEX_CHARS_RE = /[.+*?^${}()[\]/\\|]/g;
const VALID_PARAM_RE = /[a-zA-Z0-9_]/;

function escapeRegExp(value: string): string {
  return value.replace(REGEX_CHARS_RE, "\\$&");
}

function isModifier(char: string): boolean {
  return char === "*" || char === "?" || char === "+";
}

function tokenizePath(path: string): Token[][] {
  if (!path) return [[]];
  if (path === "/") return [[{ type: "static", value: "" }]];
  if (!path.startsWith("/"))
    throw new Error(`Route paths should start with a "/": "${path}" should be "/${path}".`);

  let state: TokenizerState = "static";
  let previousState: TokenizerState = state;
  const tokens: Token[][] = [];
  let segment: Token[] = [];
  let buffer = "";
  let customRe = "";
  let char = "";

  function finalizeSegment() {
    tokens.push(segment);
    segment = [];
  }

  function consumeBuffer() {
    if (!buffer) return;
    const lastToken = segment.at(-1);
    if (lastToken?.type === "param" && lastToken.repeatable)
      throw new SyntaxError(`Invalid path "${path}"`);
    if (state === "static") {
      segment.push({ type: "static", value: buffer });
    } else {
      if (segment.length && (char === "*" || char === "+"))
        throw new SyntaxError(`Invalid path "${path}"`);
      segment.push({
        type: "param",
        value: buffer,
        regexp: customRe,
        repeatable: char === "*" || char === "+",
        optional: char === "*" || char === "?",
      });
    }
    buffer = "";
  }

  let i = 0;
  while (i < path.length) {
    char = path[i++] ?? "";
    switch (state) {
      case "static":
        if (char === "\\") {
          previousState = state;
          state = "escape";
        } else if (char === "/") {
          consumeBuffer();
          finalizeSegment();
        } else if (char === ":") {
          consumeBuffer();
          state = "param";
        } else {
          buffer += char;
        }
        break;
      case "escape":
        buffer += char;
        state = previousState;
        break;
      case "param":
        if (char === "(") {
          state = "paramRegExp";
        } else if (VALID_PARAM_RE.test(char)) {
          buffer += char;
        } else {
          consumeBuffer();
          state = "static";
          if (!isModifier(char)) i--;
        }
        break;
      case "paramRegExp":
        if (char === ")") {
          if (customRe.endsWith("\\")) customRe = customRe.slice(0, -1) + char;
          else state = "paramRegExpEnd";
        } else {
          customRe += char;
        }
        break;
      case "paramRegExpEnd":
        consumeBuffer();
        state = "static";
        if (!isModifier(char)) i--;
        customRe = "";
        break;
    }
  }
  if (state === "paramRegExp")
    throw new Error(`ERR (${state})/"${buffer}": Unfinished custom RegExp for param "${buffer}"`);
  consumeBuffer();
  finalizeSegment();
  return tokens;
}

export function routePathToRegExp(path: string): RegExp {
  const segments = tokenizePath(path);
  const hasBackreference = segments.some((segment) =>
    segment.some((token) => token.type === "param" && /\\[1-9k]/.test(token.regexp)),
  );
  let pattern = "^";
  for (const segment of segments) {
    for (const [tokenIndex, token] of segment.entries()) {
      if (token.type === "static") {
        if (!tokenIndex) pattern += "/";
        pattern += escapeRegExp(token.value);
        continue;
      }
      const { value, repeatable, optional, regexp } = token;
      const re = regexp || BASE_PARAM_PATTERN;
      if (re !== BASE_PARAM_PATTERN) {
        try {
          new RegExp(`(${re})`);
        } catch (error) {
          throw new Error(
            `Invalid custom RegExp for param "${value}" (${re}): ${(error as Error).message}`,
            { cause: error },
          );
        }
      }
      let subPattern =
        repeatable && re !== ".+" && re !== ".*" ? `((?:${re})(?:/(?:${re}))*)` : `(${re})`;
      const next = segment.at(tokenIndex + 1);
      const afterNext = segment.at(tokenIndex + 2);
      if (
        !hasBackreference &&
        !regexp &&
        !repeatable &&
        next?.type === "static" &&
        afterNext?.type === "param" &&
        !afterNext.regexp
      )
        subPattern = `([^/](?:(?!${escapeRegExp(next.value)})[^/])*)`;
      if (!tokenIndex)
        subPattern = optional && segment.length < 2 ? `(?:/${subPattern})` : `/${subPattern}`;
      if (optional) subPattern += "?";
      pattern += subPattern;
    }
  }
  return new RegExp(`${pattern}/?$`, "i");
}
