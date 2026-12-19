export { noAnyTypeAliases } from "./no-any-type-aliases.js";
export { noAwaitedGuardWithoutLoop } from "./no-awaited-guard-without-loop.js";
export { noSwallowedCleanup } from "./no-swallowed-cleanup.js";
export { noArrayFilterMap } from "./no-array-filter-map.js";
export { noKnownValueWidening } from "./no-known-value-widening.js";
export { noWidenThenAssert } from "./no-widen-then-assert.js";
export { noReduceAccumulatorCopy } from "./no-reduce-accumulator-copy.js";
export { noCallerChosenResultType } from "./no-caller-chosen-result-type.js";
export { noChainedTypeAssertions } from "./no-chained-type-assertions.js";
export { maxLines } from "./max-lines.js";
export { noClonedFunctions } from "./no-cloned-functions.js";
export { noDivergentGuards } from "./no-divergent-guards.js";
export { noComments } from "./no-comments.js";
export { noCrossRealmBuiltinInstanceof } from "./no-cross-realm-builtin-instanceof.js";
export { noCrossRealmPrototypeIdentity } from "./no-cross-realm-prototype-identity.js";
export { noCrossRealmWebInstanceof } from "./no-cross-realm-web-instanceof.js";
export { noFallbackAfterProof } from "./no-fallback-after-proof.js";
export { noIdentityHelperAssertion } from "./no-identity-helper-assertion.js";
export { noInheritedKeyLookup } from "./no-inherited-key-lookup.js";
export { traceExportedCallers } from "./exported-callers.js";
export { noCallerProvenGuard } from "./no-caller-proven-guard.js";
export { noDeadParameterDefault, noUnpassedParameter } from "./no-dead-parameter-default.js";
export { noRestatedUnion } from "./no-restated-union.js";
export { noObjectParameters } from "./no-object-parameters.js";
export { noProbeOnOwnedValue } from "./no-probe-on-owned-value.js";
export { noDuplicateRecognizers } from "./no-duplicate-recognizers.js";
export { noRealmProbeOnJson } from "./no-realm-probe-on-json.js";
export { noNeverUnderSafety } from "./no-never-under-safety.js";
export { noRepeatedSafetyReason } from "./no-repeated-safety-reason.js";
export { noTryThatCannotThrow } from "./no-try-that-cannot-throw.js";
export { noUnknownTypeAliases } from "./no-unknown-type-aliases.js";
export {
  noUnvalidatedDeserialization,
  noUnvalidatedFileDeserialization,
} from "./no-unvalidated-deserialization.js";
export { noWideConstantCatch } from "./no-wide-constant-catch.js";
export { requireCatchReason } from "./require-catch-reason.js";
export { requireSafetyCommentForTypeAssertion } from "./require-safety-comment-for-type-assertion.js";
export { safetyWitnessRunsFirst } from "./safety-witness-runs-first.js";

import { defineRulePack } from "../../../core/index.js";
import { noAwaitedGuardWithoutLoop } from "./no-awaited-guard-without-loop.js";
import { noSwallowedCleanup } from "./no-swallowed-cleanup.js";
import { noCallerChosenResultType } from "./no-caller-chosen-result-type.js";
import { noChainedTypeAssertions } from "./no-chained-type-assertions.js";
import { maxLines } from "./max-lines.js";
import { noClonedFunctions } from "./no-cloned-functions.js";
import { noDivergentGuards } from "./no-divergent-guards.js";
import { noComments } from "./no-comments.js";
import { noCrossRealmBuiltinInstanceof } from "./no-cross-realm-builtin-instanceof.js";
import { noCrossRealmPrototypeIdentity } from "./no-cross-realm-prototype-identity.js";
import { noCrossRealmWebInstanceof } from "./no-cross-realm-web-instanceof.js";
import { noFallbackAfterProof } from "./no-fallback-after-proof.js";
import { noIdentityHelperAssertion } from "./no-identity-helper-assertion.js";
import { noInheritedKeyLookup } from "./no-inherited-key-lookup.js";
import { traceExportedCallers } from "./exported-callers.js";
import { noCallerProvenGuard } from "./no-caller-proven-guard.js";
import { noDeadParameterDefault, noUnpassedParameter } from "./no-dead-parameter-default.js";
import { noRestatedUnion } from "./no-restated-union.js";
import { noObjectParameters } from "./no-object-parameters.js";
import { noProbeOnOwnedValue } from "./no-probe-on-owned-value.js";
import { noDuplicateRecognizers } from "./no-duplicate-recognizers.js";
import { noRealmProbeOnJson } from "./no-realm-probe-on-json.js";
import { noNeverUnderSafety } from "./no-never-under-safety.js";
import { noRepeatedSafetyReason } from "./no-repeated-safety-reason.js";
import { noTryThatCannotThrow } from "./no-try-that-cannot-throw.js";
import { noUnknownTypeAliases } from "./no-unknown-type-aliases.js";
import {
  noUnvalidatedDeserialization,
  noUnvalidatedFileDeserialization,
} from "./no-unvalidated-deserialization.js";
import { noWideConstantCatch } from "./no-wide-constant-catch.js";
import { requireCatchReason } from "./require-catch-reason.js";
import { requireSafetyCommentForTypeAssertion } from "./require-safety-comment-for-type-assertion.js";
import { safetyWitnessRunsFirst } from "./safety-witness-runs-first.js";

import { noAnyTypeAliases } from "./no-any-type-aliases.js";
import { noArrayFilterMap } from "./no-array-filter-map.js";
import { noKnownValueWidening } from "./no-known-value-widening.js";
import { noWidenThenAssert } from "./no-widen-then-assert.js";
import { noReduceAccumulatorCopy } from "./no-reduce-accumulator-copy.js";

const strictRules = [
  noAwaitedGuardWithoutLoop,
  noSwallowedCleanup,
  noArrayFilterMap,
  noKnownValueWidening,
  noWidenThenAssert,
  noReduceAccumulatorCopy,
  noCallerChosenResultType,
  noUnvalidatedDeserialization,
  noUnvalidatedFileDeserialization,
  noCrossRealmWebInstanceof,
  noCrossRealmBuiltinInstanceof,
  noCrossRealmPrototypeIdentity,
  noFallbackAfterProof,
  noIdentityHelperAssertion,
  noInheritedKeyLookup,
  noNeverUnderSafety,
  noObjectParameters,
  noRestatedUnion,
  noUnknownTypeAliases,
  noAnyTypeAliases,
  noDeadParameterDefault,
  noUnpassedParameter,
  noCallerProvenGuard,
  noProbeOnOwnedValue,
  noRealmProbeOnJson,
  traceExportedCallers,
  noTryThatCannotThrow,
  requireSafetyCommentForTypeAssertion,
  safetyWitnessRunsFirst,
];

const optInRules = [
  noChainedTypeAssertions,
  noComments,
  maxLines,
  noRepeatedSafetyReason,
  noClonedFunctions,
  noDivergentGuards,
  noDuplicateRecognizers,
  noWideConstantCatch,
  requireCatchReason,
];

const typescriptRulePack = defineRulePack({
  name: "vite-doctor/typescript",
  version: "0.0.0",
  activation: {
    languages: ["typescript"],
  },
  rules: [...strictRules, ...optInRules],
  presets: {
    recommended: [],
    strict: strictRules.map((rule) => rule.meta.id),
  },
});

export default typescriptRulePack;
