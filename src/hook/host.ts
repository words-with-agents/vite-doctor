import { parseHookEvent as parseEvent, type HookEvent, type HookHost } from "hookreply";

/** Doctor answers Claude Code and Codex; hookreply reads more hosts. */
export const hookHosts: readonly HookHost[] = ["claude", "codex"];

/** Parses a hook event and refuses the hosts Doctor does not answer. */
export function parseHookEvent(input: string): HookEvent {
  const event = parseEvent(input);
  if (!hookHosts.includes(event.host)) {
    throw new Error(`A ${event.host} hook event is not supported. Use claude or codex.`);
  }
  return event;
}
