// Reads agent hook events and writes replies in each host's format. It knows nothing about
// Doctor and imports nothing, so it can move to a standalone package unchanged.

export type HookHost = "claude" | "codex";

export const hookHosts: readonly HookHost[] = ["claude", "codex"];

export interface HookEvent {
  /** `hook_event_name` as the host sent it, echoed back in `hookSpecificOutput`. */
  name: string;
  kind: "edit" | "stop" | "session-start" | "other";
  sessionId: string;
  /** The session's working directory, which relative `files` resolve against. */
  cwd?: string;
  /** Files the tool wrote, as the host named them. Only `edit` events have any. */
  files: string[];
  /** Set when a Stop hook already blocked this stop once; blocking again would loop. */
  stopHookActive: boolean;
}

export interface HookReply {
  stdout: string;
  exitCode: number;
}

const claudeEditTools = new Set(["Write", "Edit", "MultiEdit"]);

/** Parses the JSON event a Claude Code or Codex hook receives on stdin. */
export function parseHookEvent(input: string): HookEvent {
  const payload: unknown = JSON.parse(input);
  if (!isRecord(payload)) throw new Error("A hook event must be a JSON object.");
  const name = stringField(payload, "hook_event_name") ?? "";
  const event: HookEvent = {
    name,
    kind: "other",
    sessionId: stringField(payload, "session_id") ?? "",
    cwd: stringField(payload, "cwd"),
    files: [],
    stopHookActive: payload.stop_hook_active === true,
  };
  if (name === "SessionStart") return { ...event, kind: "session-start" };
  // SubagentStop is not a stop: blocking a read-only subagent on the parent's errors would trap it.
  if (name === "Stop") return { ...event, kind: "stop" };
  if (name !== "PostToolUse") return event;
  const tool = stringField(payload, "tool_name");
  const toolInput = isRecord(payload.tool_input) ? payload.tool_input : {};
  if (tool && claudeEditTools.has(tool)) {
    const file = stringField(toolInput, "file_path");
    return file ? { ...event, kind: "edit", files: [file] } : event;
  }
  if (tool === "apply_patch") {
    const files = patchedFiles(stringField(toolInput, "command") ?? "");
    return files.length ? { ...event, kind: "edit", files } : event;
  }
  return event;
}

/**
 * Files a Codex `apply_patch` envelope adds, updates, or moves to. Deleted files have nothing left
 * to read.
 */
function patchedFiles(patch: string): string[] {
  const files = new Set<string>();
  for (const line of patch.split(/\r?\n/)) {
    const match = /^\*\*\* (?:Add File|Update File|Move to): (.+)$/.exec(line);
    if (match) files.add(match[1].trim());
  }
  return [...files];
}

/** Adds `text` to the agent's context without blocking. Claude Code and Codex read the same JSON. */
export function contextReply(event: HookEvent, text: string): HookReply {
  return reply({ hookSpecificOutput: { hookEventName: event.name, additionalContext: text } });
}

/** Keeps the agent working instead of stopping, with `reason` as its next instruction. */
export function blockReply(reason: string): HookReply {
  return reply({ decision: "block", reason });
}

/** Shows `text` to the person running the agent without blocking it. */
export function warnReply(text: string): HookReply {
  return reply({ systemMessage: text });
}

function reply(output: unknown): HookReply {
  return { stdout: `${JSON.stringify(output)}\n`, exitCode: 0 };
}

export interface HookCommand {
  command: string;
  commandWindows?: string;
  /** Seconds the host waits before it gives up on the command. */
  timeout: number;
}

/**
 * The hooks block to paste into `.claude/settings.json` or `.codex/hooks.json`. Codex reports every
 * file edit as `apply_patch`.
 */
export function hookConfig(
  host: HookHost,
  { command, commandWindows, timeout }: HookCommand,
): string {
  const hook = {
    hooks: [{ type: "command", command, ...(host === "codex" ? { commandWindows } : {}), timeout }],
  };
  const hooks = {
    SessionStart: [hook],
    PostToolUse: [
      { matcher: host === "claude" ? "Write|Edit|MultiEdit" : "^apply_patch$", ...hook },
    ],
    Stop: [hook],
  };
  return `${JSON.stringify({ hooks }, null, 2)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}
