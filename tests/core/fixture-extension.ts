import { defineDoctorExtension, defineRulePack, type DoctorRule } from "../../src/extension.ts";

export function testPack(name: string, ...rules: DoctorRule[]) {
  return defineRulePack({
    name,
    version: "0.0.0",
    rules,
    presets: { recommended: rules.map((rule) => rule.meta.id) },
  });
}

export function fixtureExtension(name: string, ...rules: DoctorRule[]) {
  return defineDoctorExtension({ name, rulePacks: [testPack(name, ...rules)] });
}
