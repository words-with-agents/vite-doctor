import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { basename, join } from "pathe";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

const dist = fileURLToPath(new URL("../../dist/", import.meta.url));
const cli = join(dist, "cli.mjs");
const fixture = fileURLToPath(new URL("../fixtures/apps/hook", import.meta.url));
const projects: string[] = [];
const timeout = 60_000;

beforeAll(() => {
  if (!existsSync(cli)) throw new Error("Build Doctor first: these tests run dist/cli.mjs.");
});
afterAll(() => {
  for (const root of projects) {
    spawnSync(process.execPath, [cli, "server", "stop", root], { encoding: "utf8" });
    rmSync(root, { recursive: true, force: true });
  }
});

/** A fresh copy of the fixture, committed, so `src/routes.ts` and `src/edit.ts` hold old errors. */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "vite-doctor-hook-"));
  projects.push(root);
  cpSync(fixture, root, { recursive: true });
  symlinkSync(
    fileURLToPath(new URL("../../node_modules", import.meta.url)),
    join(root, "node_modules"),
    "junction",
  );
  writeFileSync(join(root, ".gitignore"), "node_modules\n.vite-doctor\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=Doctor", "-c", "user.email=doctor@example.com", "commit", "-qm", "init");
  return root;
}

function hook(root: string, event: Record<string, unknown> | string, ...args: string[]) {
  const run = spawnSync(process.execPath, [cli, "hook", ...args], {
    cwd: root,
    input: typeof event === "string" ? event : JSON.stringify({ cwd: root, ...event }),
    encoding: "utf8",
    env: { ...process.env, VITE_DOCTOR_SERVER: "0", NO_COLOR: "1" },
  });
  if (run.error) throw run.error;
  return run;
}

function context(stdout: string): string {
  const reply = JSON.parse(stdout);
  expect(Object.keys(reply)).toEqual(["hookSpecificOutput"]);
  return reply.hookSpecificOutput.additionalContext;
}

const claudeEdit = (session: string, file: string) => ({
  session_id: session,
  hook_event_name: "PostToolUse",
  tool_name: "Edit",
  tool_input: { file_path: file, old_string: "a", new_string: "b" },
});
const codexPatch = (session: string, file: string) => ({
  session_id: session,
  turn_id: "turn-1",
  model: "gpt-5-codex",
  hook_event_name: "PostToolUse",
  tool_name: "apply_patch",
  tool_input: { command: `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch` },
});
const newError =
  'const folder = "./widgets/*.ts";\nexport const widgets = import.meta.glob(folder);\n';

test(
  "stays quiet when the edited file has only clean code or heuristic findings",
  () => {
    const root = project();
    for (const file of ["src/main.ts", "vite.config.ts"]) {
      const run = hook(root, claudeEdit("quiet", join(root, file)));
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      expect(run.stdout).toBe("");
    }
    const other = hook(root, { session_id: "quiet", hook_event_name: "UserPromptSubmit" });
    expect([other.status, other.stdout]).toEqual([0, ""]);
  },
  timeout,
);

test(
  "reads a hook event prefixed with a UTF-8 byte order mark",
  () => {
    const root = project();
    const event = { cwd: root, ...claudeEdit("bom", join(root, "src/edit.ts")) };
    const run = hook(root, `\uFEFF${JSON.stringify(event)}`);
    expect(run.stderr).toBe("");
    expect(context(run.stdout)).toContain("VITE0022");
  },
  timeout,
);

test(
  "PostToolUse reports proven findings in the edited file once per session",
  () => {
    const root = project();
    const first = hook(root, claudeEdit("session-a", join(root, "src/edit.ts")));
    expect(first.status).toBe(0);
    const text = context(first.stdout);
    expect(text).toContain("Doctor found 2 problems in the files you just edited:");
    expect(text).toContain("- src/edit.ts:2:39 VITE0022 (error): Vite requires literal");
    expect(text).toContain("- src/edit.ts:3:38 VITE0022 (error):");
    expect(text).toContain("Docs: https://vite-doctor.wordswithagents.com/diagnostics/VITE0022");
    expect(text).not.toContain("src/routes.ts");

    const again = hook(root, claudeEdit("session-a", join(root, "src/edit.ts")));
    expect([again.status, again.stdout, again.stderr]).toEqual([0, "", ""]);

    const otherSession = hook(root, claudeEdit("session-b", "src/edit.ts"));
    expect(context(otherSession.stdout)).toContain("VITE0022");
  },
  timeout,
);

test(
  "PostToolUse reports a finding again when its severity rises, not when it falls",
  () => {
    const root = project();
    const severity = (level: string) =>
      writeFileSync(
        join(root, "doctor.config.json"),
        JSON.stringify({ rules: { "vite/imports/require-static-glob-pattern": level } }),
      );
    const edit = () => hook(root, claudeEdit("regraded", join(root, "src/edit.ts")));

    severity("warn");
    expect(context(edit().stdout)).toContain("- src/edit.ts:2:39 VITE0022 (warn)");
    severity("error");
    expect(context(edit().stdout)).toContain("- src/edit.ts:2:39 VITE0022 (error)");
    expect(edit().stdout).toBe("");
    severity("warn");
    expect(edit().stdout).toBe("");
  },
  timeout,
);

test(
  "file scope includes a selected manifest without widening Git line scope",
  () => {
    const root = project();
    writeFileSync(
      join(root, "doctor.config.json"),
      JSON.stringify({ extends: ["auto", "vite-doctor/package/recommended"] }),
    );
    const manifest = {
      name: "vite-doctor-hook-fixture",
      packageManager: "npm@11.0.0",
      scripts: { doctor: "vite-doctor" },
      devDependencies: { vite: "^7.0.0" },
    };
    const file = join(root, "package.json");
    const write = () => writeFileSync(file, JSON.stringify(manifest, null, 2));
    write();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("add", "package.json");
    git(
      "-c",
      "user.name=Doctor",
      "-c",
      "user.email=doctor@example.com",
      "commit",
      "-qm",
      "manifest",
    );
    manifest.name += "-renamed";
    write();

    const scoped = (...args: string[]) => {
      const run = spawnSync(process.execPath, [cli, ".", "--format", "json", ...args], {
        cwd: root,
        encoding: "utf8",
      });
      const { diagnostics, scope } = JSON.parse(run.stdout);
      return { codes: diagnostics.map(({ code }: { code: string }) => code), scope };
    };
    expect(scoped().codes).toContain("PKG0010");
    expect(scoped("--files", "package.json,./package.json,missing.json,src")).toEqual({
      codes: ["PKG0010"],
      scope: { mode: "affected", files: 1 },
    });
    expect(scoped("--files", "package.json", "--changed").codes).not.toContain("PKG0010");
    expect(context(hook(root, claudeEdit("manifest", file)).stdout)).toContain("PKG0010");
  },
  timeout,
);

test(
  "literal commas in edit paths are not list separators in cold or warm runs",
  () => {
    const root = project();
    writeFileSync(join(root, "src/edit.ts,clean.ts"), "export const clean = true;\n");
    for (const flags of [[], ["--server"]]) {
      const run = hook(root, codexPatch("comma", "src/edit.ts,clean.ts"), ...flags);
      expect([run.status, run.stdout, run.stderr]).toEqual([0, "", ""]);
    }
  },
  timeout,
);

test.skipIf(process.platform === "win32")(
  "PostToolUse fails open when session state points outside the project",
  () => {
    const root = project();
    const outside = mkdtempSync(join(tmpdir(), "vite-doctor-hook-cache-"));
    projects.push(outside);
    const cache = join(root, ".vite-doctor/cache");
    mkdirSync(cache, { recursive: true });
    symlinkSync(outside, join(cache, "hook-sessions"), "dir");
    const run = hook(root, claudeEdit("linked", "src/edit.ts"));
    expect([run.status, run.stdout]).toEqual([0, ""]);
    expect(run.stderr).toContain("Doctor cache directory must be inside the project root");
    expect(readdirSync(outside)).toEqual([]);
  },
  timeout,
);

test(
  "SessionStart, PostToolUse, and Stop recover from a corrupt session state file",
  () => {
    const root = project();
    const session = "corrupt-state";
    const startRun = hook(root, { session_id: session, hook_event_name: "SessionStart" });
    expect(startRun.status).toBe(0);
    const sessionsDir = join(root, ".vite-doctor/cache/hook-sessions");
    const stateFiles = readdirSync(sessionsDir);
    expect(stateFiles).toHaveLength(1);
    const stateFile = join(sessionsDir, stateFiles[0]!);

    // Truncated JSON breaks every hook event if readState returns undefined.
    writeFileSync(stateFile, "{truncated");
    const editAfterTruncated = hook(root, claudeEdit(session, join(root, "src/edit.ts")));
    expect(editAfterTruncated.status).toBe(0);
    expect(editAfterTruncated.stderr).toBe("");
    expect(context(editAfterTruncated.stdout)).toContain("VITE0022");

    // Non-object or missing `seen` JSON also recovers instead of throwing TypeError.
    writeFileSync(stateFile, "{}");
    const startAfterEmpty = hook(root, { session_id: session, hook_event_name: "SessionStart" });
    expect(startAfterEmpty.status).toBe(0);
    expect(startAfterEmpty.stderr).toBe("");
    expect(context(startAfterEmpty.stdout)).toContain("Rule Packs:");

    writeFileSync(stateFile, "null");
    writeFileSync(join(root, "src/widgets.ts"), newError);
    const stopAfterNull = hook(root, stop(session));
    expect(stopAfterNull.status).toBe(0);
    expect(stopAfterNull.stderr).toBe("");
    expect(JSON.parse(stopAfterNull.stdout).systemMessage).toContain("VITE0022");
  },
  timeout,
);

test(
  "PostToolUse after a Codex apply_patch reports the patched file",
  () => {
    const root = project();
    writeFileSync(join(root, "src/widgets.ts"), newError);
    const run = hook(root, codexPatch("codex-a", "src/widgets.ts"));
    expect(run.status).toBe(0);
    const reply = JSON.parse(run.stdout);
    expect(reply.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(reply.hookSpecificOutput.additionalContext).toContain(
      "- src/widgets.ts:2:41 VITE0022 (error)",
    );
  },
  timeout,
);

const stop = (session: string) => ({
  session_id: session,
  hook_event_name: "Stop",
  stop_hook_active: false,
});

test(
  "Stop blocks on a proven error the session added, for Claude Code and Codex",
  () => {
    const root = project();
    for (const session of ["s", "c"])
      hook(root, { session_id: session, hook_event_name: "SessionStart" });
    writeFileSync(join(root, "src/widgets.ts"), newError);
    for (const event of [stop("s"), { ...stop("c"), turn_id: "t" }]) {
      const run = hook(root, event);
      expect(run.status).toBe(0);
      const reply = JSON.parse(run.stdout);
      expect(reply.decision).toBe("block");
      expect(reply.reason).toContain(
        "Doctor proved 1 error that was not there when this session started.",
      );
      expect(reply.reason).toContain("- src/widgets.ts:2:41 VITE0022 (error)");
      expect(reply.reason).not.toContain("src/routes.ts");
    }
    const active = hook(root, { ...stop("s"), stop_hook_active: true });
    expect([active.status, active.stdout]).toEqual([0, ""]);
  },
  timeout,
);

test(
  "a resumed session reads the cache but does not wait to create one",
  () => {
    const root = project();
    const start = { session_id: "resumed", hook_event_name: "SessionStart" };
    const first = hook(root, start);
    const store = join(root, ".vite-doctor/cache/store.json");
    expect(existsSync(store)).toBe(true);
    rmSync(store);

    expect(context(hook(root, start).stdout)).toBe(context(first.stdout));
    expect(readdirSync(join(root, ".vite-doctor/cache"))).toEqual(["hook-sessions"]);
  },
  timeout,
);

test(
  "Stop checks work the session committed",
  () => {
    const root = project();
    hook(root, { session_id: "committed", hook_event_name: "SessionStart" });
    writeFileSync(join(root, "src/widgets.ts"), newError);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("add", "-A");
    git(
      "-c",
      "user.name=Doctor",
      "-c",
      "user.email=doctor@example.com",
      "commit",
      "-qm",
      "widgets",
    );
    const reply = JSON.parse(hook(root, stop("committed")).stdout);
    expect(reply.decision).toBe("block");
    expect(reply.reason).toContain("src/widgets.ts:2:41 VITE0022");
  },
  timeout,
);

test(
  "Stop does not blame the session for errors that were there when it started",
  () => {
    const root = project();
    writeFileSync(join(root, "src/preexisting.ts"), newError);
    hook(root, { session_id: "dirty", hook_event_name: "SessionStart" });
    hook(root, { session_id: "dirty", hook_event_name: "SessionStart", source: "compact" });
    writeFileSync(join(root, "src/preexisting.ts"), `// touched\n${newError}`);
    const run = hook(root, stop("dirty"));
    expect([run.status, run.stdout, run.stderr]).toEqual([0, "", ""]);
  },
  timeout,
);

test(
  "Stop blocks on an error the session brought back by restoring a file to HEAD",
  () => {
    const root = project();
    writeFileSync(join(root, "src/routes.ts"), "export const routes = {};\n");
    hook(root, { session_id: "restored", hook_event_name: "SessionStart" });
    execFileSync("git", ["checkout", "--", "src/routes.ts"], { cwd: root, stdio: "ignore" });
    const reply = JSON.parse(hook(root, stop("restored")).stdout);
    expect(reply.decision).toBe("block");
    expect(reply.reason).toContain("src/routes.ts");
  },
  timeout,
);

test(
  "Stop without a SessionStart record warns instead of blocking",
  () => {
    const root = project();
    writeFileSync(join(root, "src/widgets.ts"), newError);
    const run = hook(root, stop("unrecorded"));
    expect(run.status).toBe(0);
    const reply = JSON.parse(run.stdout);
    expect(reply).not.toHaveProperty("decision");
    expect(reply.systemMessage).toContain("Without a SessionStart record");
    expect(reply.systemMessage).toContain("- src/widgets.ts:2:41 VITE0022 (error)");
  },
  timeout,
);

test(
  "Stop stays silent on errors on unchanged lines",
  () => {
    const root = project();
    writeFileSync(join(root, "src/main.ts"), "export const answer = 43;\n");
    const run = hook(root, stop("s"));
    expect([run.status, run.stdout, run.stderr]).toEqual([0, "", ""]);
  },
  timeout,
);

test(
  "Stop passes errors the baseline records",
  () => {
    const root = project();
    hook(root, { session_id: "s", hook_event_name: "SessionStart" });
    writeFileSync(join(root, "src/widgets.ts"), newError);
    const update = spawnSync(
      process.execPath,
      [cli, ".", "--baseline", "doctor-baseline.json", "--update-baseline", "--format", "json"],
      { cwd: root, encoding: "utf8", env: { ...process.env, VITE_DOCTOR_SERVER: "0" } },
    );
    expect(JSON.parse(update.stdout).summary.error).toBe(4);
    expect(hook(root, stop("s"), "--baseline", "doctor-baseline.json").stdout).toBe("");
    expect(JSON.parse(hook(root, stop("s")).stdout).decision).toBe("block");
  },
  timeout,
);

test(
  "SessionStart adds the Project Inventory summary",
  () => {
    const root = project();
    for (const event of [
      { session_id: "s", hook_event_name: "SessionStart", source: "startup" },
      { session_id: "c", hook_event_name: "SessionStart", source: "startup", model: "gpt-5" },
    ]) {
      const run = hook(root, event);
      expect(run.status).toBe(0);
      const reply = JSON.parse(run.stdout);
      expect(reply.hookSpecificOutput.hookEventName).toBe("SessionStart");
      const text: string = reply.hookSpecificOutput.additionalContext;
      expect(text).toMatch(/^Project Inventory of /);
      expect(text).toContain("Rule Packs: vite-doctor/vite, vite-doctor/typescript");
    }
  },
  timeout,
);

test(
  "fails open when Doctor fails or the event is unreadable",
  () => {
    const root = project();
    writeFileSync(join(root, "doctor.config.json"), "{ not json");
    for (const event of [
      claudeEdit("broken", join(root, "src/edit.ts")),
      { session_id: "s", hook_event_name: "Stop", stop_hook_active: false },
    ]) {
      const run = hook(root, event);
      expect(run.status).toBe(0);
      expect(run.stdout).toBe("");
      expect(run.stderr).toMatch(
        /^vite-doctor hook: Could not load Doctor config at .*doctor\.config\.json: .*; the agent continues without Doctor\.\n$/,
      );
    }
    const garbage = hook(root, "not json");
    expect([garbage.status, garbage.stdout]).toEqual([0, ""]);
    expect(garbage.stderr).toMatch(
      /^vite-doctor hook: .*; the agent continues without Doctor\.\n$/,
    );
  },
  timeout,
);

test(
  "goes through the warm Doctor process with --server",
  () => {
    const root = project();
    const first = hook(root, claudeEdit("server", join(root, "src/edit.ts")), "--server");
    expect(first.status).toBe(0);
    expect(context(first.stdout)).toContain("VITE0022");
    const status = spawnSync(process.execPath, [cli, "server", "status", "--format", "json"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(JSON.parse(status.stdout)).toMatchObject({ running: true, activity: { runs: 1 } });
    const again = hook(root, claudeEdit("server", join(root, "src/edit.ts")), "--server");
    expect([again.status, again.stdout]).toEqual([0, ""]);
  },
  timeout,
);

test(
  "the hook client does not load the Doctor engine",
  () => {
    const root = project();
    const scratch = mkdtempSync(join(tmpdir(), "vite-doctor-hook-modules-"));
    projects.push(scratch);
    const loaded = join(scratch, "loaded.json");
    const record = join(scratch, "record.mjs");
    writeFileSync(
      record,
      `import { registerHooks } from "node:module";
import { writeFileSync } from "node:fs";
const urls = [];
registerHooks({ load(url, context, next) { urls.push(url); return next(url, context); } });
process.on("exit", () => writeFileSync(${JSON.stringify(loaded)}, JSON.stringify(urls)));
`,
    );
    const event = JSON.stringify({
      cwd: root,
      ...claudeEdit("modules", join(root, "src/edit.ts")),
    });
    const run = spawnSync(process.execPath, ["--import", record, join(dist, "bin.mjs"), "hook"], {
      cwd: root,
      input: event,
      encoding: "utf8",
      env: {
        ...process.env,
        VITE_DOCTOR_SERVER: "1",
        NODE_DISABLE_COMPILE_CACHE: "1",
        NO_COLOR: "1",
      },
    });
    expect(context(run.stdout)).toContain("VITE0022");

    const urls: string[] = JSON.parse(readFileSync(loaded, "utf8"));
    const names = urls.filter((url) => url.startsWith("file:")).map((url) => fileURLToPath(url));
    // The engine sits in the large shared chunks. The fixture has a vite config, so the parser is expected.
    const engine = readdirSync(dist).filter((file) => /^(facts|core)-.*\.mjs$/.test(file));
    expect(engine).not.toHaveLength(0);
    expect(names.filter((file) => engine.includes(basename(file)))).toEqual([]);
    expect(names.filter((file) => /[\\/]picomatch[\\/]/.test(file))).toEqual([]);
  },
  timeout,
);

test("--print-config prints the hooks block for each host", () => {
  const claude = hook(process.cwd(), "", "--print-config", "claude");
  expect(claude.status).toBe(0);
  expect(JSON.parse(claude.stdout).hooks.PostToolUse).toEqual([
    {
      matcher: "Write|Edit|MultiEdit",
      hooks: [
        {
          type: "command",
          command: '"$CLAUDE_PROJECT_DIR"/node_modules/.bin/vite-doctor hook',
          timeout: 60,
        },
      ],
    },
  ]);
  const codex = hook(process.cwd(), "", "--print-config", "codex");
  const { hooks } = JSON.parse(codex.stdout);
  expect(Object.keys(hooks)).toEqual(["SessionStart", "PostToolUse", "Stop"]);
  for (const event of ["SessionStart", "PostToolUse", "Stop"]) {
    expect(hooks[event][0].hooks[0].commandWindows).toMatch(
      /^Set-Location -LiteralPath '.+' -ErrorAction Stop; & '\.\\node_modules\\\.bin\\vite-doctor\.cmd' hook$/,
    );
  }
  expect(Object.keys(JSON.parse(claude.stdout).hooks)).toEqual([
    "SessionStart",
    "PostToolUse",
    "Stop",
  ]);
});

test("usage errors fail open, because exit 2 from a Stop hook blocks the agent", () => {
  for (const args of [
    ["--timeout", "0"],
    ["--basline", "doctor-baseline.json"],
    ["--print-config", "cursor"],
  ]) {
    const run = hook(process.cwd(), { session_id: "s", hook_event_name: "Stop" }, ...args);
    expect([run.status, run.stdout]).toEqual([0, ""]);
    expect(run.stderr).toMatch(/^vite-doctor hook: .+; the agent continues without Doctor\.\n$/);
  }
});

test.skipIf(process.platform === "win32")(
  "generated Codex config runs from a nested session directory",
  () => {
    const root = project();
    rmSync(join(root, "node_modules"));
    mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
    writeFileSync(
      join(root, "node_modules/.bin/vite-doctor"),
      `#!/bin/sh\nexec '${process.execPath}' '${cli}' "$@"\n`,
      { mode: 0o755 },
    );
    const config = hook(root, "", "--print-config", "codex");
    const command: string = JSON.parse(config.stdout).hooks.SessionStart[0].hooks[0].command;
    const cwd = join(root, "src");
    const run = spawnSync("sh", ["-c", command], {
      cwd,
      input: JSON.stringify({ cwd, session_id: "nested", hook_event_name: "SessionStart" }),
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    expect(context(run.stdout)).toContain("Rule Packs: vite-doctor/vite, vite-doctor/typescript");
  },
  timeout,
);
