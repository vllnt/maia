// Provenance: a reviewed port of an earlier private harness configuration
// extensions/pi-safety/destructive-guard.ts (sudo, env, command and exec
// unwrapping) at commit b90808fbd2e51301ab8351367c69c5166c44ead7, rewritten
// without loops for the Maia lint rules (D-069).
import { basename, resolve } from "node:path";

import { codePoints, expandHome } from "./shell-tokens.js";

const ASSIGNMENT = /^[A-Za-z_]\w*=/u;
const SUDO_VALUE_OPTIONS = new Set([
  "--chdir",
  "--chroot",
  "--close-from",
  "--command-timeout",
  "--group",
  "--host",
  "--prompt",
  "--role",
  "--type",
  "--user",
  "-C",
  "-D",
  "-R",
  "-T",
  "-g",
  "-h",
  "-p",
  "-r",
  "-t",
  "-u",
]);
const SUDO_SHORT_VALUE_OPTIONS = new Set("CDRTghprtu");
const ENV_VALUE_OPTIONS = new Set([
  "--argv0",
  "--chdir",
  "--file",
  "--ignore-signal",
  "--split-string",
  "--unset",
  "-C",
  "-S",
  "-a",
  "-f",
  "-u",
]);
const ENV_SHORT_VALUE_OPTIONS = new Set("CSafu");

/** The home directory and user the inspected command runs as. */
export type CommandUser = {
  readonly homeDirectory: string;
  readonly uid?: number;
};

/** A position in a segment and the working directory in effect there. */
type Cursor = { readonly cwd: string; readonly index: number };

/** The executable a segment runs, after its wrappers. */
export type LocatedCommand = Cursor & {
  readonly kind: "command";
  readonly name: string;
};

/** A command string that `env -S` hands to a new parse. */
export type SplitCommand = {
  readonly command: string;
  readonly cwd: string;
  readonly kind: "split";
};

type SudoState = Cursor & {
  readonly explicitChdir: boolean;
  readonly login: boolean;
  readonly user?: string;
};

type Segment = {
  readonly tokens: readonly string[];
  readonly user: CommandUser;
};

/** Resolves a `cd`, `-C` or `-D` target against the current directory. */
export const changedDirectory = (
  cwd: string,
  target: string,
  homeDirectory: string,
): string => resolve(cwd, expandHome(target, homeDirectory));

const shortCluster = (token: string, valueOptions: ReadonlySet<string>) => {
  const characters = codePoints(token);
  const valueAt = characters.findIndex(
    (character, index) => index > 0 && valueOptions.has(character),
  );
  const end = valueAt < 0 ? characters.length : valueAt;
  return {
    attached: characters
      .slice(end + 1)
      .join("")
      .replace(/^=/u, ""),
    flags: characters.slice(1, end).join(""),
    option: valueAt < 0 ? undefined : characters[valueAt],
  };
};

const sudoChdir = (state: SudoState, target: string, segment: Segment) => ({
  ...state,
  cwd: changedDirectory(state.cwd, target, segment.user.homeDirectory),
  explicitChdir: true,
});

const sudoCluster = (
  state: SudoState,
  token: string,
  segment: Segment,
): SudoState => {
  const cluster = shortCluster(token, SUDO_SHORT_VALUE_OPTIONS);
  const login = state.login || cluster.flags.includes("i");
  if (cluster.option === undefined) {
    return { ...state, index: state.index + 1, login };
  }
  const value = cluster.attached || segment.tokens[state.index + 1];
  const index = state.index + (cluster.attached.length > 0 ? 1 : 2);
  const next = { ...state, index, login };
  if (cluster.option === "D" && value !== undefined) {
    return sudoChdir(next, value, segment);
  }
  return cluster.option === "u" ? { ...next, user: value } : next;
};

const sudoValue = (
  state: SudoState,
  token: string,
  segment: Segment,
): SudoState | undefined => {
  const target = segment.tokens[state.index + 1];
  if (token === "-D" || token === "--chdir") {
    const next = { ...state, index: state.index + 2 };
    return target === undefined ? next : sudoChdir(next, target, segment);
  }
  if (token.startsWith("--chdir=")) {
    const next = { ...state, index: state.index + 1 };
    return sudoChdir(next, token.slice("--chdir=".length), segment);
  }
  if (token.startsWith("-D") && token.length > 2) {
    const next = { ...state, index: state.index + 1 };
    return sudoChdir(next, token.slice(2).replace(/^=/u, ""), segment);
  }
  if (token === "-u" || token === "--user") {
    return { ...state, index: state.index + 2, user: target };
  }
  return token.startsWith("--user=")
    ? { ...state, index: state.index + 1, user: token.slice(7) }
    : undefined;
};

const sudoOption = (
  state: SudoState,
  token: string,
  segment: Segment,
): SudoState => {
  if (token === "-i" || token === "--login") {
    return { ...state, index: state.index + 1, login: true };
  }
  const valued = sudoValue(state, token, segment);
  if (valued !== undefined) return valued;
  if (token.startsWith("-") && !token.startsWith("--")) {
    return sudoCluster(state, token, segment);
  }
  const skip = SUDO_VALUE_OPTIONS.has(token) ? 2 : 1;
  return { ...state, index: state.index + skip };
};

const sudoOptions = (state: SudoState, segment: Segment): SudoState => {
  const token = segment.tokens[state.index];
  if (token === "--") return { ...state, index: state.index + 1 };
  if (token?.startsWith("-") !== true || token === "-") return state;
  return sudoOptions(sudoOption(state, token, segment), segment);
};

const loginDirectory = (state: SudoState, user: CommandUser): string => {
  if (!state.login || state.explicitChdir) return state.cwd;
  if (state.user === undefined || state.user === "root" || state.user === "#0")
    return "/root";
  const ownName = state.user === basename(user.homeDirectory);
  const ownUid =
    user.uid !== undefined && state.user === `#${String(user.uid)}`;
  return ownName || ownUid ? user.homeDirectory : state.cwd;
};

const unwrapSudo = (cursor: Cursor, segment: Segment): Cursor => {
  const state = sudoOptions(
    { ...cursor, explicitChdir: false, login: false },
    segment,
  );
  return { cwd: loginDirectory(state, segment.user), index: state.index };
};

const environmentSplit = (cwd: string, command: string): SplitCommand => ({
  command,
  cwd,
  kind: "split",
});

const environmentCluster = (
  cursor: Cursor,
  token: string,
  segment: Segment,
): Cursor | SplitCommand => {
  const cluster = shortCluster(token, ENV_SHORT_VALUE_OPTIONS);
  if (cluster.option === undefined)
    return { ...cursor, index: cursor.index + 1 };
  const value = cluster.attached || segment.tokens[cursor.index + 1];
  const index = cursor.index + (cluster.attached.length > 0 ? 1 : 2);
  if (cluster.option === "S" && value !== undefined) {
    return environmentSplit(cursor.cwd, value);
  }
  if (cluster.option !== "C" || value === undefined)
    return { ...cursor, index };
  const home = segment.user.homeDirectory;
  return { cwd: changedDirectory(cursor.cwd, value, home), index };
};

const environmentLongOption = (
  cursor: Cursor,
  token: string,
  segment: Segment,
): Cursor | SplitCommand | undefined => {
  const home = segment.user.homeDirectory;
  if (token === "--chdir") {
    const target = segment.tokens[cursor.index + 1];
    const cwd =
      target === undefined
        ? cursor.cwd
        : changedDirectory(cursor.cwd, target, home);
    return { cwd, index: cursor.index + 2 };
  }
  if (token.startsWith("--chdir=")) {
    const cwd = changedDirectory(cursor.cwd, token.slice(8), home);
    return { cwd, index: cursor.index + 1 };
  }
  if (token === "--split-string") {
    const command = segment.tokens[cursor.index + 1];
    if (command === undefined)
      return { ...cursor, index: segment.tokens.length };
    return environmentSplit(cursor.cwd, command);
  }
  return token.startsWith("--split-string=")
    ? environmentSplit(cursor.cwd, token.slice("--split-string=".length))
    : undefined;
};

const environmentOption = (
  cursor: Cursor,
  token: string,
  segment: Segment,
): Cursor | SplitCommand => {
  if (ASSIGNMENT.test(token)) return { ...cursor, index: cursor.index + 1 };
  const long = environmentLongOption(cursor, token, segment);
  if (long !== undefined) return long;
  if (token === "-S" && segment.tokens[cursor.index + 1] === undefined) {
    return { ...cursor, index: segment.tokens.length };
  }
  if (!token.startsWith("--"))
    return environmentCluster(cursor, token, segment);
  const skip = ENV_VALUE_OPTIONS.has(token) ? 2 : 1;
  return { ...cursor, index: cursor.index + skip };
};

const unwrapEnvironment = (
  cursor: Cursor,
  segment: Segment,
): Cursor | SplitCommand => {
  const token = segment.tokens[cursor.index];
  if (token === undefined) return cursor;
  if (token === "--") return { ...cursor, index: cursor.index + 1 };
  // A lone `-` means `-i` to env; skip it like any other option.
  if (!token.startsWith("-") && !ASSIGNMENT.test(token)) return cursor;
  const next = environmentOption(cursor, token, segment);
  return "kind" in next ? next : unwrapEnvironment(next, segment);
};

const skipOptions = (
  tokens: readonly string[],
  index: number,
  valueOptions: ReadonlySet<string>,
): number => {
  const token = tokens[index];
  if (token === "--") return index + 1;
  if (token?.startsWith("-") !== true || token === "-") return index;
  const skip = valueOptions.has(token) ? 2 : 1;
  return skipOptions(tokens, index + skip, valueOptions);
};

const skipAssignments = (tokens: readonly string[], index: number): number =>
  ASSIGNMENT.test(tokens[index] ?? "")
    ? skipAssignments(tokens, index + 1)
    : index;

const unwrap = (
  name: string,
  cursor: Cursor,
  segment: Segment,
): Cursor | SplitCommand | undefined => {
  if (name === "sudo") return unwrapSudo(cursor, segment);
  if (name === "env") return unwrapEnvironment(cursor, segment);
  if (name === "command") {
    return {
      ...cursor,
      index: skipOptions(segment.tokens, cursor.index, new Set()),
    };
  }
  if (name !== "exec") return undefined;
  const index = skipOptions(segment.tokens, cursor.index, new Set(["-a"]));
  return { ...cursor, index };
};

const locateFrom = (
  cursor: Cursor,
  segment: Segment,
): LocatedCommand | SplitCommand | undefined => {
  const index = skipAssignments(segment.tokens, cursor.index);
  const token = segment.tokens[index];
  if (token === undefined) return undefined;
  const name = basename(token);
  const next = unwrap(name, { cwd: cursor.cwd, index: index + 1 }, segment);
  if (next === undefined)
    return { cwd: cursor.cwd, index, kind: "command", name };
  return "kind" in next ? next : locateFrom(next, segment);
};

/**
 * Finds the executable one segment runs after leading assignments and the
 * `sudo`, `env`, `command` and `exec` wrappers, with the working directory
 * their `--chdir` and login options select.
 */
export const locateCommand = (
  tokens: readonly string[],
  cwd: string,
  user: CommandUser,
): LocatedCommand | SplitCommand | undefined =>
  locateFrom({ cwd, index: 0 }, { tokens, user });
