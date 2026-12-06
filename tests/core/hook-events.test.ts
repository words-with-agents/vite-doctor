import { describe, expect, test } from "vite-plus/test";
import {
  blockReply,
  contextReply,
  hookConfig,
  parseHookEvent,
  warnReply,
  type HookEvent,
} from "../../src/hook/host.ts";

const claude = {
  session_id: "abc123",
  transcript_path: "/home/user/.claude/projects/-home-user-app/abc123.jsonl",
  cwd: "/home/user/app",
  prompt_id: "2dd1c1c7-cfdd-40d0-bb14-0159baf06cb1",
  permission_mode: "acceptEdits",
  effort: { level: "medium" },
};
const codex = {
  session_id: "0199-codex",
  turn_id: "turn-1",
  transcript_path: null,
  cwd: "/home/user/app",
  model: "gpt-5-codex",
  permission_mode: "bypassPermissions",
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

  test("Stop carries stop_hook_active", () => {
    expect(event({ ...claude, hook_event_name: "Stop", stop_hook_active: true })).toMatchObject({
      name: "Stop",
      kind: "stop",
      stopHookActive: true,
    });
    expect(event({ ...claude, hook_event_name: "Stop", stop_hook_active: false })).toMatchObject({
      kind: "stop",
      stopHookActive: false,
    });
  });

  test("SubagentStop is not a stop the hook answers", () => {
    expect(
      event({ ...claude, hook_event_name: "SubagentStop", stop_hook_active: false }),
    ).toMatchObject({ kind: "other" });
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

  test("a warning is a systemMessage with exit 0 and no decision", () => {
    expect(warnReply("Doctor found 1 error")).toEqual({
      stdout: '{"systemMessage":"Doctor found 1 error"}\n',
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

// Payloads captured from live runs of Claude Code 2.1.336 (`claude -p`) and Codex CLI 0.173.0
// (`codex exec`) with a hook that saved stdin. Only the project path and the user name differ.
describe("captured payloads", () => {
  const claudeSession = {
    session_id: "9ac485be-db44-4c49-8b5d-d70ad170c437",
    transcript_path:
      "/home/user/.claude/projects/-home-user-app/9ac485be-db44-4c49-8b5d-d70ad170c437.jsonl",
    cwd: "/home/user/app",
  };
  const claudeTurn = {
    ...claudeSession,
    prompt_id: "2dd1c1c7-cfdd-40d0-bb14-0159baf06cb1",
    permission_mode: "acceptEdits",
    effort: { level: "medium" },
  };
  const codexSession = {
    session_id: "01a24c53-05e5-7640-9afb-3fb22bc10f9b",
    transcript_path: null,
    cwd: "/home/user/app",
  };
  const codexTurn = {
    session_id: codexSession.session_id,
    turn_id: "01a24c53-066b-7f72-8b90-71e837093f3a",
    transcript_path: null,
    cwd: "/home/user/app",
  };
  const parsed = (fields: Partial<HookEvent>) => ({
    cwd: "/home/user/app",
    files: [],
    stopHookActive: false,
    ...fields,
  });

  test.each([
    [
      "Claude Code SessionStart",
      { ...claudeSession, hook_event_name: "SessionStart", source: "startup" },
      parsed({ name: "SessionStart", kind: "session-start", sessionId: claudeSession.session_id }),
    ],
    [
      "Claude Code PostToolUse after Edit",
      {
        ...claudeTurn,
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: {
          file_path: "/home/user/app/src/main.ts",
          old_string: "export const a = 1;",
          new_string: "export const a = 2;",
          replace_all: false,
        },
        tool_response: {
          filePath: "/home/user/app/src/main.ts",
          oldString: "export const a = 1;",
          newString: "export const a = 2;",
          originalFile: "export const a = 1;\n",
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ["-export const a = 1;", "+export const a = 2;"],
            },
          ],
          userModified: false,
          replaceAll: false,
        },
        tool_use_id: "toolu_0174F7aPe5BuDswNhjtMMLCh",
        duration_ms: 2477,
      },
      parsed({
        name: "PostToolUse",
        kind: "edit",
        sessionId: claudeSession.session_id,
        files: ["/home/user/app/src/main.ts"],
      }),
    ],
    [
      "Claude Code PostToolUse after Write",
      {
        ...claudeTurn,
        hook_event_name: "PostToolUse",
        tool_name: "Write",
        tool_input: { file_path: "/home/user/app/src/extra.ts", content: "export const b = 3;\n" },
        tool_response: {
          type: "create",
          filePath: "/home/user/app/src/extra.ts",
          content: "export const b = 3;\n",
          structuredPatch: [],
          originalFile: null,
          userModified: false,
        },
        tool_use_id: "toolu_013KW6cyz947Wvg3FCs8QEbe",
        duration_ms: 249,
      },
      parsed({
        name: "PostToolUse",
        kind: "edit",
        sessionId: claudeSession.session_id,
        files: ["/home/user/app/src/extra.ts"],
      }),
    ],
    [
      "Claude Code Stop",
      {
        ...claudeTurn,
        hook_event_name: "Stop",
        stop_hook_active: false,
        last_assistant_message: "done.",
        background_tasks: [],
        session_crons: [],
      },
      parsed({ name: "Stop", kind: "stop", sessionId: claudeSession.session_id }),
    ],
    [
      "Codex SessionStart",
      {
        ...codexSession,
        hook_event_name: "SessionStart",
        model: "gpt-6.2-sol",
        permission_mode: "bypassPermissions",
        source: "startup",
      },
      parsed({ name: "SessionStart", kind: "session-start", sessionId: codexSession.session_id }),
    ],
    [
      "Codex PostToolUse after apply_patch, which names files by absolute path",
      {
        ...codexTurn,
        hook_event_name: "PostToolUse",
        model: "gpt-6.2-sol",
        permission_mode: "bypassPermissions",
        tool_name: "apply_patch",
        tool_input: {
          command:
            "*** Begin Patch\n*** Update File: /home/user/app/src/main.ts\n@@\n-export const a = 1;\n+export const a = 2;\n*** Add File: /home/user/app/src/extra.ts\n+export const b = 3;\n*** End Patch",
        },
        tool_response:
          "Exit code: 0\nWall time: 0.1 seconds\nOutput:\nSuccess. Updated the following files:\nA /home/user/app/src/extra.ts\nM /home/user/app/src/main.ts\n",
        tool_use_id: "exec-91b417f4-7618-4f89-aaa6-79eb7d031a80",
      },
      parsed({
        name: "PostToolUse",
        kind: "edit",
        sessionId: codexSession.session_id,
        files: ["/home/user/app/src/main.ts", "/home/user/app/src/extra.ts"],
      }),
    ],
    [
      "Codex Stop",
      {
        ...codexTurn,
        hook_event_name: "Stop",
        model: "gpt-6.2-sol",
        permission_mode: "bypassPermissions",
        stop_hook_active: false,
        last_assistant_message: "done",
      },
      parsed({ name: "Stop", kind: "stop", sessionId: codexSession.session_id }),
    ],
  ])("%s", (_, payload, expected) => {
    expect(event(payload)).toEqual(expected);
  });
});
