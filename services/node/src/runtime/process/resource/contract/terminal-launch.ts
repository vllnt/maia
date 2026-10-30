import {
  MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES,
  MAX_TERMINAL_PROGRAM_ARGUMENTS,
} from "@maiaos/protocol";

/**
 * What a live Terminal may start: the one list, owned by the Node.
 *
 * - **Shells**, by absolute path. A Terminal runs the account's login shell
 *   (its passwd entry), which the list must hold; `SHELL` names it. A listed
 *   shell launches when the host has it and vouched it at startup.
 * - **Programs**, by name. A program runs in place of the shell through that
 *   login shell: `<shell> -l -i -c 'exec "$0" "$@"' <name> <argv…>`. The login
 *   profile and the interactive rc files run first, as when a person types
 *   the name, so they decide which file the name resolves to; then `exec`
 *   replaces the shell. Each argv item is one argument, never shell text.
 * - A shell alone starts as `<shell> -l`: a login shell reads its profile.
 * - `TERMINAL_PATH` is the system PATH the profile starts from. It holds
 *   `/usr/local/bin`, where programs a person installs live.
 *
 * The Node refuses anything else with `terminal_program_not_admitted`.
 * Extending the list through versioned `.maia` config is later work.
 */
export const TERMINAL_LOGIN_SHELLS: readonly string[] = [
  "/bin/bash",
  "/bin/zsh",
  "/usr/bin/bash",
  "/usr/bin/zsh",
];

export const TERMINAL_PROGRAMS: readonly string[] = ["claude", "codex"];

export const TERMINAL_PATH = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

const PROGRAM_SCRIPT = 'exec "$0" "$@"';

export type TerminalProgram = {
  readonly argv: readonly string[];
  readonly name: string;
};

export const admittedTerminalShell = (path: string): boolean =>
  TERMINAL_LOGIN_SHELLS.includes(path);

export const admittedTerminalProgram = (name: string): boolean =>
  TERMINAL_PROGRAMS.includes(name);

/** The login shell's arguments for a shell alone or a listed program. */
export const terminalShellArguments = (
  program?: TerminalProgram,
): readonly string[] =>
  program === undefined
    ? ["-l"]
    : ["-l", "-i", "-c", PROGRAM_SCRIPT, program.name, ...program.argv];

const validProgramArgument = (value: string): boolean =>
  !value.includes("\0") &&
  Buffer.byteLength(value, "utf8") <= MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES;

/** The arguments `terminalShellArguments` builds for a listed name, and no others. */
export const validTerminalShellArguments = (
  arguments_: readonly string[],
): boolean => {
  if (arguments_.length === 1) return arguments_[0] === "-l";
  const [login, interactive, command, script, name, ...argv] = arguments_;
  return (
    login === "-l" &&
    interactive === "-i" &&
    command === "-c" &&
    script === PROGRAM_SCRIPT &&
    name !== undefined &&
    admittedTerminalProgram(name) &&
    argv.length <= MAX_TERMINAL_PROGRAM_ARGUMENTS &&
    argv.every(validProgramArgument)
  );
};
