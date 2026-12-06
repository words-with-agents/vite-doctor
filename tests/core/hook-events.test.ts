import { describe, expect, test } from "vite-plus/test";
import {
  blockReply,
  contextReply,
  hookConfig,
  parseHookEvent,
  type HookEvent,
} from "../../src/hook/host.ts";

const claude = {
  session_id: "abc123",
  transcript_path: "/home/user/.claude/projects/app/abc123.jsonl",
  cwd: "/home/user/app",
  permission_mode: "default",
};
const codex = {
  session_id: "0199-codex",
  turn_id: "turn-1",
  cwd: "/home/user/app",
  model: "gpt-5-codex",
  transcript_path: null,
};
const event = (payload: Record<string, unknown>) => parseHookEvent(JSON.stringify(payload));

describe("Claude Code events", () => {
  test.each(["Write", "Edit", "MultiEdit"])("PostToolUse after %s names the file", (tool) => {
    expect(
      event({
        ...claude,
        hook_event_name: "PostToolUse",
        tool_name: tool,
        tool_input: { file_path: "/home/user/app/src/main.ts" },
        tool_response: { success: true },
      }),
    ).toEqual({
      name: "PostToolUse",
      kind: "edit",
      sessionId: "abc123",
      cwd: "/home/user/app",
      files: ["/home/user/app/src/main.ts"],
      stopHookActive: false,
    });
  });

  test("PostToolUse after a tool that writes no file is not an edit", () => {
    expect(
      event({
        ...claude,
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        tool_input: { command: "echo hi > src/main.ts" },
      }),
    ).toMatchObject({ kind: "other", files: [] });
  });

  test.each(["Stop", "SubagentStop"])("%s carries stop_hook_active", (name) => {
    expect(event({ ...claude, hook_event_name: name, stop_hook_active: true })).toMatchObject({
      name,
      kind: "stop",
      stopHookActive: true,
    });
    expect(event({ ...claude, hook_event_name: name, stop_hook_active: false })).toMatchObject({
      kind: "stop",
      stopHookActive: false,
    });
  });

  test("SessionStart", () => {
    expect(event({ ...claude, hook_event_name: "SessionStart", source: "startup" })).toMatchObject({
      name: "SessionStart",
      kind: "session-start",
    });
  });

  test("other events pass through", () => {
    expect(event({ ...claude, hook_event_name: "UserPromptSubmit", prompt: "hi" })).toMatchObject({
      name: "UserPromptSubmit",
      kind: "other",
    });
  });
});

describe("Codex events", () => {
  test("PostToolUse after apply_patch names the added, updated, and moved files", () => {
    const patch = [
      "*** Begin Patch",
      "*** Add File: src/new.ts",
      "+export const a = 1;",
      "*** Update File: src/old.ts",
      "*** Move to: src/renamed.ts",
      "@@",
      "-a",
      "+b",
      "*** Delete File: src/gone.ts",
      "*** Update File: src/new.ts",
      "*** End Patch",
    ].join("\n");
    expect(
      event({
        ...codex,
        hook_event_name: "PostToolUse",
        tool_name: "apply_patch",
        tool_use_id: "call_1",
        tool_input: { command: patch },
      }),
    ).toEqual({
      name: "PostToolUse",
      kind: "edit",
      sessionId: "0199-codex",
      cwd: "/home/user/app",
      files: ["src/new.ts", "src/old.ts", "src/renamed.ts"],
      stopHookActive: false,
    });
  });

  test("a patch that only deletes is not an edit", () => {
    expect(
      event({
        ...codex,
        hook_event_name: "PostToolUse",
        tool_name: "apply_patch",
        tool_input: { command: "*** Begin Patch\n*** Delete File: a.ts\n*** End Patch" },
      }),
    ).toMatchObject({ kind: "other" });
  });

  test("Stop and SessionStart", () => {
    expect(
      event({
        ...codex,
        hook_event_name: "Stop",
        stop_hook_active: false,
        last_assistant_message: "Done.",
      }),
    ).toMatchObject({ kind: "stop", stopHookActive: false });
    expect(event({ ...codex, hook_event_name: "SessionStart", source: "resume" })).toMatchObject({
      kind: "session-start",
    });
  });
});

test("rejects input that is not a JSON object", () => {
  expect(() => parseHookEvent("[]")).toThrow("A hook event must be a JSON object.");
  expect(() => parseHookEvent("not json")).toThrow();
});

describe("replies", () => {
  const edit: HookEvent = {
    name: "PostToolUse",
    kind: "edit",
    sessionId: "s",
    files: ["a.ts"],
    stopHookActive: false,
  };

  test("context goes to the agent through hookSpecificOutput and exit 0", () => {
    expect(contextReply(edit, "Doctor found 1 problem")).toEqual({
      stdout:
        '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"Doctor found 1 problem"}}\n',
      exitCode: 0,
    });
    expect(
      contextReply({ ...edit, name: "SessionStart", kind: "session-start" }, "inventory"),
    ).toEqual({
      stdout:
        '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"inventory"}}\n',
      exitCode: 0,
    });
  });

  test("a block is a JSON decision with exit 0, so the reason reaches the agent", () => {
    expect(blockReply("Fix VITE0022 first.")).toEqual({
      stdout: '{"decision":"block","reason":"Fix VITE0022 first."}\n',
      exitCode: 0,
    });
  });
});

describe("hookConfig", () => {
  const command = {
    command: "vite-doctor hook",
    commandWindows: "vite-doctor.cmd hook",
    timeout: 60,
  };
  const hook = { hooks: [{ type: "command", command: "vite-doctor hook", timeout: 60 }] };

  test("claude", () => {
    expect(JSON.parse(hookConfig("claude", command))).toEqual({
      hooks: {
        SessionStart: [hook],
        PostToolUse: [{ matcher: "Write|Edit|MultiEdit", ...hook }],
        Stop: [hook],
        SubagentStop: [hook],
      },
    });
  });

  test("codex", () => {
    const codexHook = { hooks: [{ ...hook.hooks[0], commandWindows: command.commandWindows }] };
    expect(JSON.parse(hookConfig("codex", command))).toEqual({
      hooks: {
        SessionStart: [codexHook],
        PostToolUse: [{ matcher: "^apply_patch$", ...codexHook }],
        Stop: [codexHook],
      },
    });
  });
});
