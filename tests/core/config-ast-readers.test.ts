import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { lineColumnAt } from "../../src/core/internal/line-index.ts";
import { namesDoctorKeyInMalformedSource } from "../../src/core/internal/malformed-config-scan.ts";
import {
  readNuxtExtendsValues,
  registersDoctorModuleInConfig,
} from "../../src/core/internal/project.ts";
import { readViteConfigDoctor } from "../../src/core/internal/vite-config-doctor.ts";
import type { RuleContext } from "../../src/core/primitives.ts";
import { manifestPropertyRange } from "../../src/rule-packs/package/manifests.ts";

describe("readNuxtExtendsValues", () => {
  test.each([
    ["export default defineNuxtConfig({ extends: '../base' })", ["../base"]],
    ["export default defineNuxtConfig({ extends: [`a`, 'b', \"c\", x, ...y,] })", ["a", "b", "c"]],
    ['export default { "extends": "a" }', ["a"]],
    ["export default { /* extends: 'no' */ extends: 'yes', // extends: 'no'\n }", ["yes"]],
    ["export default { ['extends']: 'a', extends }", []],
    ["export default { extends: `a${b}` }", []],
    ["export default { app: { extends: 'nested' } } as const", ["nested"]],
  ])("%s", (config, expected) => {
    expect(readNuxtExtendsValues(config)).toEqual(expected);
  });
});

describe("registersDoctorModuleInConfig", () => {
  const module = "'vite-doctor/nuxt'";
  test.each([
    [`export default defineNuxtConfig({ modules: [${module}] })`, true],
    [`export default defineNuxtConfig({ modules: ['a', \`vite-doctor/nuxt\`,], })`, true],
    [`export default defineNuxtConfig({ "modules": [${module}] })`, true],
    [`export default ({ modules: [${module}] } as const)`, true],
    [`export default <Config>{ modules: [${module}] }`, true],
    [`export default { modules: [${module}] } satisfies Config`, true],
    [`const modules = [${module}]\nexport default { modules }`, true],
    [`const base = [${module}]\nexport default { modules: [...base] }`, true],
    [`const config = { modules: [${module}] }\nexport default defineNuxtConfig(config)`, true],
    [`export default defineNuxtConfig(() => ({ modules: [${module}] }))`, true],
    [`export default defineNuxtConfig(function () { return { modules: [${module}] } })`, true],
    [`module.exports = { modules: [${module}] }`, true],
    [`export = { modules: [${module}] }`, true],
    [`export default { modules: [, 'a'] }`, false],
    [`export default { modules: ['vite-doctor/nuxt'.length] }`, false],
    [`export default { ['modules']: [${module}] }`, false],
    [`export default { modules() { return [${module}] } }`, false],
    [`const a = b\nconst b = a\nexport default { modules: a }`, false],
    [`export default { modules: x }\n{ const x = [${module}] }`, false],
    [`export default { app: { modules: [${module}] } }`, false],
    [`export default { modules: [${module}] ?? 1`, false],
    [`export function load() {}`, false],
    [null, false],
  ])("%s", (config, expected) => {
    expect(registersDoctorModuleInConfig(config)).toBe(expected);
  });

  test("block scoped bindings shadow the outer ones", () => {
    const config = `const list = []\nexport default defineNuxtConfig(() => {\n  const list = [${module}]\n  return { modules: list }\n})`;
    expect(registersDoctorModuleInConfig(config)).toBe(true);
    expect(
      registersDoctorModuleInConfig(
        `const list = [${module}]\nexport default defineNuxtConfig(() => {\n  { const list = [] }\n  return { modules: list }\n})`,
      ),
    ).toBe(true);
  });
});

describe("readViteConfigDoctor on a file that does not parse", () => {
  const directory = mkdtempSync(join(tmpdir(), "vite-config-doctor-"));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));
  const read = (name: string, source: string) => {
    const file = join(directory, name);
    writeFileSync(file, source);
    return readViteConfigDoctor(file);
  };

  test("ignores a broken config that names no doctor key", () => {
    expect(read("a.ts", 'import { doctor } from "vite-doctor/vite";\nexport default {')).toBe(
      undefined,
    );
    expect(read("b.ts", "export default { plugins: [doctor()], x: = }")).toBe(undefined);
  });

  test.each([
    "export default { plugins: [enabled ? doctor : null], x: = }",
    String.raw`export default { name: "\u{110000}" }`,
  ])("ignores unrelated syntax errors in %s", (source) => {
    expect(read("unrelated.ts", source)).toBeUndefined();
  });

  test.each([
    String.raw`export default { name: "\u{110000}", doctor: {} }`,
    "export default { doctor: { a: 1 }, x: = }",
    "export default { 'doctor': {}",
    "export default { [`doctor`]: {} ",
    "export default ({ ['doctor' as const]: {} }) =",
    "const { doctor } = config; = =",
    "const { doctor: d } = config; =",
    "config.doctor = 1; =",
    "config?.doctor = 1; =",
    "config['doctor'] = 1; =",
    "defineDoctorConfig({}) =",
    String.raw`export default { "\u0064octor": {`,
    'export default { [<const>"doctor"]: {',
    "class A { doctor() {} } =",
    "export default { doctor() {} } =",
  ])("reports %s", (source) => {
    expect(() => read("c.ts", source)).toThrow(/could not parse the file/);
  });

  test("reports the first parser error position", () => {
    expect(() => read("d.ts", "const a = 1;\nexport default { doctor: {}, b: = }")).toThrow(
      /line 2, column \d+/,
    );
  });
});

describe("namesDoctorKeyInMalformedSource", () => {
  test.each([
    ["// doctor: 1\nconst a = ;", false],
    ["/* doctor */ const a = ;", false],
    ["const a = 'doctor' + ;", false],
    ["const a = `doctor ${b}` + ;", false],
    ["import { doctor, a as defineDoctor } from 'x'; =", false],
    ["export { doctor } from 'x'; =", false],
    ["import type { doctor } from 'x'; =", false],
    ["const a = /doctor:/ + ;", false],
    ["const a = `${ { doctor: 1 } }` + ;", true],
    ["a = b / doctor / c; =", false],
    ["const a = { b: `${x}`, doctor: 1 } =", true],
  ])("%s", (source, expected) => {
    expect(namesDoctorKeyInMalformedSource(source)).toBe(expected);
  });
});

describe("manifestPropertyRange", () => {
  function range(text: string, path: (string | number)[]) {
    const cache = new Map<string, unknown>();
    const ctx = {
      cache: {
        get: (key: string) => cache.get(key),
        set: (key: string, value: unknown) => cache.set(key, value),
      },
      helpers: {
        rangeFromOffsets: (_file: string, source: string, start: number, end: number) => ({
          start,
          end,
          ...lineColumnAt(source, start),
        }),
      },
    } as unknown as RuleContext;
    return manifestPropertyRange(ctx, "package.json", text, path);
  }
  const slice = (text: string, path: (string | number)[]) => {
    const found = range(text, path);
    return found && text.slice(found.start, found.end);
  };

  test("returns the property text of a nested key", () => {
    const text = '{\n  "name": "a",\n  "dependencies": {\n    "vue": "^3.5.0"\n  }\n}\n';
    expect(slice(text, ["dependencies", "vue"])).toBe('"vue": "^3.5.0"');
    expect(range(text, ["dependencies", "vue"])).toMatchObject({ line: 4, column: 5 });
    expect(slice(text, ["dependencies"])).toBe('"dependencies": {\n    "vue": "^3.5.0"\n  }');
  });

  test("handles CRLF, comments, trailing commas and escaped keys", () => {
    const text =
      '{\r\n  // note\r\n  "a\\"b": 1, /* x */\r\n  "list": ["x", {"k": "é\\n"},],\r\n}\r\n';
    expect(slice(text, ['a"b'])).toBe('"a\\"b": 1');
    expect(range(text, ["list"])).toMatchObject({ line: 4, column: 3 });
    expect(slice(text, ["list", 0])).toBe('"x"');
    expect(slice(text, ["list", 1])).toBe('{"k": "é\\n"}');
    expect(slice(text, ["list", -1])).toBe('{"k": "é\\n"}');
    expect(slice(text, ["list", 1, "k"])).toBe('"k": "é\\n"');
  });

  test("uses the last duplicate key and misses what is absent", () => {
    const text = '{"a": 1, "a": 2}';
    expect(slice(text, ["a"])).toBe('"a": 2');
    expect(range(text, ["b"])).toBeUndefined();
    expect(range(text, ["a", "b"])).toBeUndefined();
    expect(range(text, ["a", 0])).toBeUndefined();
    expect(range('{"a": []}', ["a", 0])).toBeUndefined();
    expect(range("[1]", ["x"])).toBeUndefined();
    expect(range("", ["x"])).toBeUndefined();
  });

  test("a line comment on the last line does not hide the closing text", () => {
    expect(slice('{"a": 1} // end', ["a"])).toBe('"a": 1');
  });
});
