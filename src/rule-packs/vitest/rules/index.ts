import { maxModuleMocks } from "./max-module-mocks.js";
import { noAssertionlessTest } from "./no-assertionless-test.js";
import { noOwnModuleMock } from "./no-own-module-mock.js";
import { noSelfFulfillingExpect } from "./no-self-fulfilling-expect.js";

export { maxModuleMocks } from "./max-module-mocks.js";
export { noAssertionlessTest } from "./no-assertionless-test.js";
export { noOwnModuleMock } from "./no-own-module-mock.js";
export { noSelfFulfillingExpect } from "./no-self-fulfilling-expect.js";

// The mock Rules are opt-in policy Rules: only a `rules` entry turns them on, so `--strict` stays a
// set of findings to fix rather than a house style to adopt.
const vitestMockRules = [noOwnModuleMock, maxModuleMocks];
export const vitestTestRules = [noAssertionlessTest, noSelfFulfillingExpect];
export const vitestRules = [...vitestMockRules, ...vitestTestRules];
