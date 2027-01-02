import { cac } from "cac";
import { doctorBugGuide } from "./agent-guide.js";
import { addMetadataCommands } from "./cli-commands.js";
import { addHookCommand, failHookOpen } from "./cli-hook.js";
import {
  addDoctorRunCommand,
  splitEvidenceSourceArgs,
  unknownOption,
  type EvidenceArgs,
} from "./cli-doctor-command.js";
import {
  reportCliError,
  requestedFormat,
  writeCliError,
  type CliSurfaceOptions,
} from "./cli-options.js";
import { holdStdout, writeStdout } from "./cli-stdout.js";
import { viteDoctorVersion } from "./version.js";
import { kebabCase } from "./core/internal/utils.js";

const removedCommands = new Set(["run", "ci", "scan", "check"]);

export async function main(
  args = process.argv.slice(2),
  cwd = process.cwd(),
  surface: CliSurfaceOptions = {},
): Promise<number> {
  const release = holdStdout();
  try {
    return await runCommand(args, cwd, surface);
  } finally {
    release();
  }
}

async function runCommand(
  args: string[],
  cwd: string,
  surface: CliSurfaceOptions,
): Promise<number> {
  if (args.includes("--version") || args.includes("-v")) {
    writeStdout(`${viteDoctorVersion}\n`);
    return 0;
  }

  const command = args.at(0);
  if (command !== undefined && removedCommands.has(command)) {
    const replacement =
      command === "scan" || command === "check"
        ? "vite-doctor [path]"
        : "your package manager scripts";
    writeCliError(`vite-doctor ${command} was removed. Use ${replacement}.`, requestedFormat(args));
    return 2;
  }

  let exitCode = 0;
  const setExitCode = (code: number) => (exitCode = code);
  const cli = cac("vite-doctor");
  let evidenceArgs: EvidenceArgs;
  addDoctorRunCommand(
    cli,
    args,
    cwd,
    surface,
    setExitCode,
    () => evidenceArgs,
    (runArgs) => main(runArgs, cwd, surface),
  );
  addMetadataCommands(cli, cwd, surface, setExitCode);
  addHookCommand(cli, cwd, setExitCode);
  cli.help((sections) => {
    if (requestedFormat(args) === "agent") {
      sections.push({ title: doctorBugGuide.title, body: doctorBugGuide.description });
    }
  });
  writeHelpToStdout(cli);

  try {
    const { builtin, reserved, source } = splitEvidenceSourceArgs(cli, args);
    evidenceArgs = { reserved, source };
    cli.parse(["node", "vite-doctor", ...builtin], { run: false });
    delete cli.options.doctorSourceArgument;
    const unknown = [...source.keys()].at(0);
    if (cli.matchedCommand && !cli.matchedCommand.isDefaultCommand && unknown !== undefined) {
      throw unknownOption(unknown);
    }
    validateSingleValueOptions(cli);
    restoreRawStringOptions(cli, builtin);
    const result = await cli.runMatchedCommand();
    if (typeof result === "number") exitCode = result;
    return exitCode;
  } catch (error) {
    if (command === "hook" || cli.matchedCommandName === "hook") return failHookOpen(error);
    return reportCliError(args, error);
  }
}

function wrapHelp(help: string): string {
  const width = 80;
  const out: string[] = [];
  for (const raw of help.split("\n")) {
    const line = raw.trimEnd();
    if (line.length <= width) {
      out.push(line);
      continue;
    }
    const match = /^( {2}\S+(?:\s+\S+)*? {2,})(.*)$/.exec(line);
    const indent = match ? " ".repeat(Math.min(match[1].length, 32)) : "";
    let current = match?.[1] ?? "";
    for (const word of (match ? match[2] : line).split(/\s+/)) {
      if (!word) continue;
      const separator = current && !current.endsWith(" ") ? " " : "";
      if (current && current.length + separator.length + word.length > width) {
        out.push(current.trimEnd());
        current = indent + word;
      } else {
        current += separator + word;
      }
    }
    if (current.trim()) out.push(current.trimEnd());
  }
  return out.join("\n");
}

/** cac prints help through console.info; route it through the held stdout instead. */
function writeHelpToStdout(cli: ReturnType<typeof cac>): void {
  const outputHelp = cli.outputHelp.bind(cli);
  cli.outputHelp = () => {
    const info = console.info;
    console.info = (help: string) => writeStdout(`${wrapHelp(help)}\n`);
    try {
      outputHelp();
    } finally {
      console.info = info;
    }
  };
}

function validateSingleValueOptions(cli: ReturnType<typeof cac>): void {
  for (const option of [...cli.globalCommand.options, ...(cli.matchedCommand?.options ?? [])]) {
    if (option.isBoolean || option.config.type) continue;
    if (!option.names.some((name) => Array.isArray(cli.options[name]))) continue;
    throw new Error(`Option --${kebabCase(option.name)} may only be provided once.`);
  }
}

/**
 * cac (mri) coerces numeric-looking and empty string values ("", "   ", "123") to numbers and
 * `--flag=` to `true`. Restore the raw argv strings for single-value string options so validation
 * sees the actual input (and all-digit refs like `--since 1234567` stay strings).
 */
function restoreRawStringOptions(cli: ReturnType<typeof cac>, builtin: string[]): void {
  const valueOptions = new Map<string, string>();
  for (const option of [...cli.globalCommand.options, ...(cli.matchedCommand?.options ?? [])]) {
    if (option.isBoolean || option.config.type) continue;
    for (const flag of option.rawName.split(/[,\s]+/)) {
      if (flag.startsWith("-")) valueOptions.set(flag, option.name);
    }
  }
  for (let index = 0; index < builtin.length; index++) {
    const arg = builtin[index];
    if (arg === "--") break;
    if (!arg.startsWith("-") || arg === "-") continue;
    const equals = arg.indexOf("=");
    const flag = equals === -1 ? arg : arg.slice(0, equals);
    const name = valueOptions.get(flag);
    if (!name || Array.isArray(cli.options[name])) continue;
    if (equals !== -1) {
      cli.options[name] = arg.slice(equals + 1);
      continue;
    }
    if (cli.options[name] === true) continue;
    const next = builtin.at(index + 1);
    if (next === undefined) continue;
    cli.options[name] = next;
    index++;
  }
}
