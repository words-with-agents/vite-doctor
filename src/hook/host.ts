import type { HookEvent, HookHost } from "hookreply";

/** Doctor answers Claude Code and Codex; hookreply reads more hosts. */
export const hookHosts: readonly HookHost[] = ["claude", "codex"];

/** Refuses the hosts Doctor does not answer. */
export function requireSupportedHost(event: HookEvent): HookEvent {
  if (!hookHosts.includes(event.host)) {
    throw new Error(`A ${event.host} hook event is not supported. Use claude or codex.`);
  }
  return event;
}
