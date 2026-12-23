import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";

import { developmentNodeArguments } from "../../run/node.mjs";

import {
  assertRegularOrAbsent,
  inheritedEnvironment,
  labEnvironment,
  labNodePaths,
  labSshPaths,
  makeDirectory,
  publishLeaf,
  writeLeaf,
} from "./record.mjs";

/**
 * `pnpm dev:lab up --ssh`: a throwaway sshd of your own user on loopback with
 * keys and a known_hosts entry the lab owns, so `ssh lab-<n>` reaches lab
 * Node <n>'s bridge with strict host-key checking and never reads ~/.ssh,
 * /etc/ssh or your ssh configuration.
 */

/** @typedef {import("./record.mjs").Lab} Lab */
/** @typedef {import("./record.mjs").LabNode} LabNode */
/** @typedef {Readonly<Record<"authorizedKeys" | "bin" | "clientConfig" | "clientKey" | "directory" | "home" | "hostKey" | "knownHosts" | "log" | "pid" | "serverConfig", string>>} SshPaths */

/** The lab sshd's port in the worktree's block, after the offline gateway. */
export const sshPortOffset = 4;

/** The system OpenSSH, at the same paths on Linux and macOS, so the lab's own ssh wrapper is never one of them. */
export const openSsh = {
  keygen: "/usr/bin/ssh-keygen",
  ssh: "/usr/bin/ssh",
  sshd: "/usr/sbin/sshd",
};

const plainPath = /^(?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)+$/u;

/** The `ssh` alias of a lab Node. @param {LabNode} node */
export const labHost = (node) => `lab-${node.name}`;

/** The script the SSH bridge runs for a lab Node. @param {string} root @param {LabNode} node */
export const bridgeLauncherPath = (root, node) =>
  join(labNodePaths(root, node.name).directory, "bridge");

/** Throws unless the checkout path is absolute with plain segments, so every lab path goes into a configuration as is. @param {string} path */
export const assertPlainPath = (path) => {
  if (plainPath.test(path)) return path;
  throw new Error(
    `${path} is not a plain absolute path (letters, digits, ".", "_" and "-"); move the worktree to such a path to use --ssh.`,
  );
};

/** POSIX single-quoting: the value becomes one literal word. @param {string} value */
export const shellQuote = (value) =>
  `'${value.replaceAll("'", String.raw`'\''`)}'`;

/** The key type and body of a public key line ssh-keygen wrote, without its comment. @param {string} line */
const keyOf = (line) => line.trim().split(" ").slice(0, 2).join(" ");

/** The one known_hosts line for the lab sshd. @param {number} port @param {string} hostKey */
export const renderKnownHosts = (port, hostKey) =>
  `[127.0.0.1]:${String(port)} ${keyOf(hostKey)}\n`;

/** The client key, limited to loopback and to a command without forwarding or a terminal. @param {string} clientKey */
export const renderAuthorizedKeys = (clientKey) =>
  `restrict,from="127.0.0.1" ${keyOf(clientKey)} maia-lab\n`;

/** sshd's configuration: loopback, the lab's keys alone, no password, PAM or terminal, StrictModes on, and a session HOME inside the lab; the key's `restrict` turns every forwarding off. @param {Readonly<{ paths: SshPaths; port: number; user: string }>} options */
export const renderSshdConfig = ({ paths, port, user }) =>
  [
    `ListenAddress 127.0.0.1:${String(port)}`,
    `HostKey ${paths.hostKey}`,
    `PidFile ${paths.pid}`,
    `AuthorizedKeysFile ${paths.authorizedKeys}`,
    `AllowUsers ${user}`,
    "PasswordAuthentication no",
    "KbdInteractiveAuthentication no",
    "UsePAM no",
    "StrictModes yes",
    "PermitTTY no",
    `SetEnv HOME=${paths.home}`,
    "",
  ].join("\n");

/** The client configuration the lab's `ssh` passes with `-F` in place of ~/.ssh/config and /etc/ssh/ssh_config: `lab-<n>` is the lab sshd, and every host gets the lab's key and known_hosts alone. @param {Readonly<{ paths: SshPaths; port: number; user: string }>} options */
export const renderClientConfig = ({ paths, port, user }) =>
  [
    "Host lab-*",
    "  HostName 127.0.0.1",
    `  Port ${String(port)}`,
    "Host *",
    `  User ${user}`,
    `  IdentityFile ${paths.clientKey}`,
    "  IdentitiesOnly yes",
    "  IdentityAgent none",
    `  UserKnownHostsFile ${paths.knownHosts}`,
    "  GlobalKnownHostsFile none",
    "  StrictHostKeyChecking yes",
    "",
  ].join("\n");

/** `ssh` with the lab's configuration; first on a PATH, the CLI and the Node run it as ssh. Without the configuration as a regular file, a link refused, it refuses, so the system ssh never runs with your ~/.ssh. @param {string} config */
export const renderSshWrapper = (config) =>
  [
    "#!/bin/sh",
    `if [ ! -f ${shellQuote(config)} ] || [ -L ${shellQuote(config)} ]; then`,
    `  echo "The lab's ssh configuration is missing or a link; run pnpm dev:lab up --ssh. The system ssh was not run." >&2`,
    "  exit 255",
    "fi",
    `exec ${openSsh.ssh} -F ${shellQuote(config)} "$@"`,
    "",
  ].join("\n");

/** Writes the lab's ssh wrapper, which every lab process finds on PATH before any other ssh; `up` writes it before it launches a Node, with or without `--ssh`. @param {string} root */
export const writeSshWrapper = (root) => {
  const { bin, clientConfig } = labSshPaths(root);
  assertRegularOrAbsent(clientConfig);
  writeScript(root, join(bin, "ssh"), renderSshWrapper(clientConfig));
};

/** A lab Node's bridge launcher: `maia-node bridge` with the Node's environment and nothing from the SSH session. @param {Readonly<{ bundle: string; environment: Readonly<NodeJS.ProcessEnv>; node: string; profile: string }>} options */
export const renderBridgeLauncher = ({ bundle, environment, node, profile }) =>
  `#!/bin/sh\n${[
    "exec /usr/bin/env -i",
    ...Object.entries(environment).flatMap(([key, value]) =>
      value === undefined ? [] : [shellQuote(`${key}=${value}`)],
    ),
    ...[node, bundle, "bridge", "--profile", profile].map(shellQuote),
  ].join(" ")}\n`;

/** Fresh ed25519 key pairs without a passphrase, each time the sshd starts. @param {SshPaths} paths */
const makeKeys = (paths) => {
  [paths.hostKey, paths.clientKey].forEach((path) => {
    rmSync(path, { force: true });
    rmSync(`${path}.pub`, { force: true });
    const { status } = spawnSync(
      openSsh.keygen,
      ["-q", "-t", "ed25519", "-N", "", "-C", "maia-lab", "-f", path],
      { env: inheritedEnvironment(process.env), stdio: "ignore" },
    );
    if (status !== 0) throw new Error(`ssh-keygen could not make ${path}.`);
  });
};

/** A lab script, mode 0700, published whole in a folder no other user can change. @param {string} root @param {string} path @param {string} text */
export const writeScript = (root, path, text) => {
  makeDirectory(root, dirname(path));
  publishLeaf(path, text, 0o700);
};

/** @param {string} key */
const publicKey = (key) => readFileSync(`${key}.pub`, "utf8");

/** Each lab Node's bridge launcher. @param {Lab} lab @param {string} root */
const writeBridgeLaunchers = (lab, root) => {
  lab.nodes.forEach((node) => {
    const [bundle = ""] = developmentNodeArguments(root, node);
    const environment = labEnvironment(node, lab);
    const options = {
      bundle,
      environment,
      node: process.execPath,
      profile: node.profile,
    };
    writeScript(
      root,
      bridgeLauncherPath(root, node),
      renderBridgeLauncher(options),
    );
  });
};

/** Writes fresh keys, both configurations and each Node's bridge launcher, and creates sshd's log at 0600 without following a link, since sshd's `-E` would; returns sshd's arguments. The ssh wrapper is already in place. @param {Readonly<{ lab: Lab; port: number; root: string }>} options */
export const prepareSsh = ({ lab, port, root }) => {
  const paths = labSshPaths(root);
  [paths.directory, paths.home].forEach((path) => {
    makeDirectory(root, path);
  });
  writeLeaf(paths.log, "", true);
  makeKeys(paths);
  const { username: user } = userInfo();
  [
    [paths.authorizedKeys, renderAuthorizedKeys(publicKey(paths.clientKey))],
    [paths.knownHosts, renderKnownHosts(port, publicKey(paths.hostKey))],
    [paths.serverConfig, renderSshdConfig({ paths, port, user })],
    [paths.clientConfig, renderClientConfig({ paths, port, user })],
  ].forEach(([path = "", text = ""]) => {
    publishLeaf(path, text, 0o600);
  });
  writeBridgeLaunchers(lab, root);
  return ["-f", paths.serverConfig, "-E", paths.log];
};

/** Reads the bridge's first frame: `ready` with the status of the Node it reached. @param {string} line @param {LabNode} node */
export const readGreeting = (line, node) => {
  const host = labHost(node);
  try {
    const frame = new Object(JSON.parse(line));
    const status = new Object(Reflect.get(frame, "status"));
    const type = String(Reflect.get(frame, "type"));
    const lifecycle = String(Reflect.get(status, "lifecycle"));
    const profile = String(Reflect.get(status, "profile"));
    const ok = type === "ready" && profile === node.profile;
    return {
      line: `${host}: ${type}, Node ${lifecycle}, profile ${profile}${ok ? "" : `; expected ready from ${node.profile}`}`,
      ok,
    };
  } catch {
    return { line: `${host}: the bridge sent no frame`, ok: false };
  }
};

/** Opens lab Node <n>'s bridge over SSH through the lab's ssh, as the CLI's `--node` does, reads its greeting and closes it. @param {string} root @param {LabNode} node @returns {Promise<{ line: string; ok: boolean }>} */
export const greetBridge = (root, node) =>
  new Promise((resolve) => {
    const { bin, log } = labSshPaths(root);
    const host = labHost(node);
    const launcher = bridgeLauncherPath(root, node);
    /** @param {string} end */
    const fail = (end) => {
      resolve({ line: `${host}: ssh ${end}; see ${log}`, ok: false });
    };
    const ssh = join(bin, "ssh");
    const child = spawn(ssh, ["-T", "-oBatchMode=yes", host, launcher], {
      env: inheritedEnvironment(process.env),
      stdio: ["pipe", "pipe", "inherit"],
      timeout: 30_000,
    });
    [child, child.stdin].forEach((emitter) =>
      emitter.on("error", (error) => {
        fail(`failed: ${error.message}`);
      }),
    );
    createInterface({ input: child.stdout }).once("line", (line) => {
      resolve(readGreeting(line, node));
      child.stdin.end();
    });
    child.once("close", (code, signal) => {
      fail(`ended with ${String(code ?? signal)}`);
    });
  });
