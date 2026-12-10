import { defineRulePack } from "../../core/index.js";
import { agentAreas } from "./rules/agent-areas.js";
import { chokepoints } from "./rules/chokepoints.js";
import { boundaries } from "./rules/boundaries.js";
import { noConditionAfterDefault } from "./rules/no-condition-after-default.js";
import { noDuplicateSingleton } from "./rules/no-duplicate-singleton.js";
import { noMigratedImport } from "./rules/no-migrated-import.js";
import { noPhantomDependencies } from "./rules/no-phantom-dependencies.js";
import { noPinnedSingleton } from "./rules/no-pinned-singleton.js";
import { noRequiredOptionalPeer } from "./rules/no-required-optional-peer.js";
import { noShadowedDoctorScript } from "./rules/no-shadowed-doctor-script.js";
import { noStaleAgentDocs } from "./rules/no-stale-agent-docs.js";
import { noUnforwardedPeer } from "./rules/no-unforwarded-peer.js";
import { optionalPeerImportInTry } from "./rules/optional-peer-import-in-try.js";

export { agentAreas } from "./rules/agent-areas.js";
export { chokepoints } from "./rules/chokepoints.js";
export { boundaries } from "./rules/boundaries.js";
export { noConditionAfterDefault } from "./rules/no-condition-after-default.js";
export { noDuplicateSingleton } from "./rules/no-duplicate-singleton.js";
export { noMigratedImport } from "./rules/no-migrated-import.js";
export { noPhantomDependencies } from "./rules/no-phantom-dependencies.js";
export { noPinnedSingleton } from "./rules/no-pinned-singleton.js";
export { noRequiredOptionalPeer } from "./rules/no-required-optional-peer.js";
export { noShadowedDoctorScript } from "./rules/no-shadowed-doctor-script.js";
export { noStaleAgentDocs } from "./rules/no-stale-agent-docs.js";
export { noUnforwardedPeer } from "./rules/no-unforwarded-peer.js";
export { optionalPeerImportInTry } from "./rules/optional-peer-import-in-try.js";

const recommendedRules = [
  noPhantomDependencies,
  noRequiredOptionalPeer,
  optionalPeerImportInTry,
  noPinnedSingleton,
  noUnforwardedPeer,
  noDuplicateSingleton,
  noConditionAfterDefault,
  noShadowedDoctorScript,
];

const strictRules = [...recommendedRules, noStaleAgentDocs, noMigratedImport];

// Opt-in policy Rules: only a `rules` entry turns them on.
const optInRules = [agentAreas, chokepoints, boundaries];

export const packageRulePack = defineRulePack({
  name: "vite-doctor/package",
  version: "0.0.0",
  activation: false,
  rules: [...strictRules, ...optInRules],
  presets: {
    recommended: recommendedRules.map((rule) => rule.meta.id),
    strict: strictRules.map((rule) => rule.meta.id),
  },
});
