import { maxModuleMocks } from "./max-module-mocks.js";
import { noOwnModuleMock } from "./no-own-module-mock.js";

export { maxModuleMocks } from "./max-module-mocks.js";
export { noOwnModuleMock } from "./no-own-module-mock.js";

// Opt-in policy Rules: only a `rules` entry turns them on, so `--strict` stays a set of findings
// to fix rather than a house style to adopt.
export const vitestRules = [noOwnModuleMock, maxModuleMocks];
