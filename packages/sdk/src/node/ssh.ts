import { Buffer } from "node:buffer";

import { REMOTE_NODE_SSH_HOST_PATTERN } from "@maiaos/protocol";

/**
 * How a client reaches a remote Node's host: `ssh` with the user's own
 * configuration and keys, on a connection of its own (never a shared
 * ControlMaster), forwarding no agent, port, X11 display, credential or
 * environment variable.
 * This module builds the arguments; the caller spawns the process.
 */
export const SSH_OPTIONS = [
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=15",
  "-o",
  "ServerAliveInterval=15",
  "-o",
  "ServerAliveCountMax=4",
  "-o",
  "ForwardAgent=no",
  "-o",
  "ForwardX11=no",
  "-o",
  "ClearAllForwardings=yes",
  "-o",
  "GSSAPIDelegateCredentials=no",
  "-o",
  "PermitLocalCommand=no",
  "-o",
  "Tunnel=no",
  "-o",
  "ControlMaster=no",
  "-o",
  "ControlPath=none",
  "-o",
  "SendEnv=-*",
] as const;

/** One path segment Maia creates or names on a host. */
export const PATH_SEGMENT_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/u;

const ABSOLUTE_PATH_PATTERN = /^\/[A-Za-z0-9._/-]{1,512}$/u;

/** True for an absolute path whose segments are plain names (no `.`, `..` or `//`). */
export const isPlainAbsolutePath = (path: string): boolean =>
  ABSOLUTE_PATH_PATTERN.test(path) &&
  path
    .slice(1)
    .split("/")
    .every((segment) => PATH_SEGMENT_PATTERN.test(segment));

/** POSIX single-quoting: the value becomes one literal word. */
export const shellQuote = (value: string): string =>
  `'${value.replaceAll("'", String.raw`'\''`)}'`;

/**
 * The fixed remote command. Whatever the login shell (sh, bash, zsh, fish or
 * csh), it receives one single-quoted word and a base64 word, and cannot
 * reinterpret the script; `sh` decodes the script and runs it with the
 * caller's standard input.
 */
export const REMOTE_BOOTSTRAP = 'eval "$(printf %s "$1" | base64 -d)"';

const encodeScript = (script: string): string =>
  Buffer.from(script, "utf8").toString("base64");

/** The size of the base64 argument that carries `script`. */
export const encodedScriptBytes = (script: string): number =>
  Math.ceil(Buffer.byteLength(script, "utf8") / 3) * 4;

/** Arguments that make a local `sh` run `script` through the bootstrap. */
export const bootstrapArguments = (script: string): readonly string[] => [
  "-c",
  REMOTE_BOOTSTRAP,
  "maia-remote",
  encodeScript(script),
];

/**
 * The words ssh joins into the remote command line: the login shell sees one
 * single-quoted bootstrap and a base64 word, whatever the script contains.
 */
export const remoteCommandWords = (script: string): readonly string[] => [
  "sh",
  "-c",
  shellQuote(REMOTE_BOOTSTRAP),
  "maia-remote",
  encodeScript(script),
];

/**
 * `ssh <options> -- <host> sh -c '<bootstrap>' maia-remote <base64 script>`.
 * The host must match a strict pattern and follows `--`, so it can never
 * become an ssh option. `terminal` allocates a remote terminal (`-t`) for an
 * interactive sign-in; otherwise none (`-T`).
 */
export const sshCommandArguments = (input: {
  readonly compress?: boolean;
  readonly host: string;
  readonly script: string;
  readonly terminal?: boolean;
}): readonly string[] => {
  if (!REMOTE_NODE_SSH_HOST_PATTERN.test(input.host)) {
    throw new TypeError("The SSH host is invalid.");
  }
  return [
    ...SSH_OPTIONS,
    input.terminal === true ? "-t" : "-T",
    ...(input.compress === true ? ["-o", "Compression=yes"] : []),
    "--",
    input.host,
    ...remoteCommandWords(input.script),
  ];
};

/** The remote end of the SSH stdio bridge: the profile's launcher, nothing else. */
export const bridgeScript = (launcherPath: string): string => {
  if (!isPlainAbsolutePath(launcherPath)) {
    throw new TypeError("The launcher path is not a plain absolute path.");
  }
  return `exec ${shellQuote(launcherPath)}`;
};
