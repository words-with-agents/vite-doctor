export { noAnyTypeAliases } from "./no-any-type-aliases.js";
export { noArrayFilterMap } from "./no-array-filter-map.js";
export { noKnownValueWidening } from "./no-known-value-widening.js";
export { noWidenThenAssert } from "./no-widen-then-assert.js";
export { noReduceAccumulatorCopy } from "./no-reduce-accumulator-copy.js";
export { noCallerChosenResultType } from "./no-caller-chosen-result-type.js";
export { noChainedTypeAssertions } from "./no-chained-type-assertions.js";
export { maxLines } from "./max-lines.js";
export { noComments } from "./no-comments.js";
export { noCrossRealmBuiltinInstanceof } from "./no-cross-realm-builtin-instanceof.js";
export { noCrossRealmPrototypeIdentity } from "./no-cross-realm-prototype-identity.js";
export { noCrossRealmWebInstanceof } from "./no-cross-realm-web-instanceof.js";
export { noFallbackAfterProof } from "./no-fallback-after-proof.js";
export { noIdentityHelperAssertion } from "./no-identity-helper-assertion.js";
export { noInheritedKeyLookup } from "./no-inherited-key-lookup.js";
export { noRestatedUnion } from "./no-restated-union.js";
export { noObjectParameters } from "./no-object-parameters.js";
export { noTryThatCannotThrow } from "./no-try-that-cannot-throw.js";
export { noUnknownTypeAliases } from "./no-unknown-type-aliases.js";
export { noUnvalidatedDeserialization } from "./no-unvalidated-deserialization.js";
export { noWideConstantCatch } from "./no-wide-constant-catch.js";
export { requireCatchReason } from "./require-catch-reason.js";
export { requireSafetyCommentForTypeAssertion } from "./require-safety-comment-for-type-assertion.js";

import { defineRulePack } from "../../../core/index.js";
import { noCallerChosenResultType } from "./no-caller-chosen-result-type.js";
import { noChainedTypeAssertions } from "./no-chained-type-assertions.js";
import { maxLines } from "./max-lines.js";
import { noComments } from "./no-comments.js";
import { noCrossRealmBuiltinInstanceof } from "./no-cross-realm-builtin-instanceof.js";
import { noCrossRealmPrototypeIdentity } from "./no-cross-realm-prototype-identity.js";
import { noCrossRealmWebInstanceof } from "./no-cross-realm-web-instanceof.js";
import { noFallbackAfterProof } from "./no-fallback-after-proof.js";
import { noIdentityHelperAssertion } from "./no-identity-helper-assertion.js";
import { noInheritedKeyLookup } from "./no-inherited-key-lookup.js";
import { noRestatedUnion } from "./no-restated-union.js";
import { noObjectParameters } from "./no-object-parameters.js";
import { noTryThatCannotThrow } from "./no-try-that-cannot-throw.js";
import { noUnknownTypeAliases } from "./no-unknown-type-aliases.js";
import { noUnvalidatedDeserialization } from "./no-unvalidated-deserialization.js";
import { noWideConstantCatch } from "./no-wide-constant-catch.js";
import { requireCatchReason } from "./require-catch-reason.js";
import { requireSafetyCommentForTypeAssertion } from "./require-safety-comment-for-type-assertion.js";

import { noAnyTypeAliases } from "./no-any-type-aliases.js";
import { noArrayFilterMap } from "./no-array-filter-map.js";
import { noKnownValueWidening } from "./no-known-value-widening.js";
import { noWidenThenAssert } from "./no-widen-then-assert.js";
import { noReduceAccumulatorCopy } from "./no-reduce-accumulator-copy.js";

const recommendedRules = [noUnvalidatedDeserialization];

const strictRules = [
  noArrayFilterMap,
  noKnownValueWidening,
  noWidenThenAssert,
  noReduceAccumulatorCopy,
  noCallerChosenResultType,
  noChainedTypeAssertions,
  ...recommendedRules,
  noCrossRealmWebInstanceof,
  noCrossRealmBuiltinInstanceof,
  noCrossRealmPrototypeIdentity,
  noFallbackAfterProof,
  noIdentityHelperAssertion,
  noInheritedKeyLookup,
  noObjectParameters,
  noRestatedUnion,
  noUnknownTypeAliases,
  noAnyTypeAliases,
  noTryThatCannotThrow,
  requireSafetyCommentForTypeAssertion,
];

// Opt-in policy Rules: only a `rules` entry turns them on, so `--strict` stays a set of findings
// to fix rather than a house style to adopt.
const optInRules = [noComments, maxLines, noWideConstantCatch, requireCatchReason];

const typescriptRulePack = defineRulePack({
  name: "vite-doctor/typescript",
  version: "0.0.0",
  activation: {
    languages: ["typescript"],
  },
  rules: [...strictRules, ...optInRules],
  presets: {
    recommended: recommendedRules.map((rule) => rule.meta.id),
    strict: strictRules.map((rule) => rule.meta.id),
  },
});

export default typescriptRulePack;
