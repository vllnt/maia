import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { labSshPaths, planLab } from "./record.mjs";
import {
  assertPlainPath,
  bridgeLauncherPath,
  greetBridge,
  labHost,
  readGreeting,
  renderAuthorizedKeys,
  renderBridgeLauncher,
  renderClientConfig,
  renderKnownHosts,
  renderSshdConfig,
  renderSshWrapper,
} from "./ssh.mjs";

const root = "/work/tree";
const paths = labSshPaths(root);
const key =
  "AAAAC3NzaC1lZDI1NTE5AAAAIF0dW9vb2Rvb2Rvb2Rvb2Rvb2Rvb2Rvb2Rvb2Rvb2Q";

void test("sshd listens on loopback with the lab's keys alone and no password, PAM or terminal", () => {
  const lines = renderSshdConfig({ paths, port: 25_304, user: "user" }).split(
    "\n",
  );
  [
    "ListenAddress 127.0.0.1:25304",
    `HostKey ${paths.hostKey}`,
    `AuthorizedKeysFile ${paths.authorizedKeys}`,
    `PidFile ${paths.pid}`,
    "AllowUsers user",
    "StrictModes yes",
    "UsePAM no",
    "PasswordAuthentication no",
    "KbdInteractiveAuthentication no",
    "PermitTTY no",
    `SetEnv HOME=${paths.home}`,
  ].forEach((line) => {
    assert.ok(lines.includes(line), line);
  });
  assert.deepEqual(
    lines.filter((line) => line.startsWith("ListenAddress")),
    ["ListenAddress 127.0.0.1:25304"],
  );
});

void test("the client trusts the lab's known_hosts alone, strictly, with the lab's key alone", () => {
  const text = renderClientConfig({ paths, port: 25_304, user: "user" });
  [
    "Host lab-*",
    "  HostName 127.0.0.1",
    "  Port 25304",
    "Host *",
    `  IdentityFile ${paths.clientKey}`,
    "  IdentitiesOnly yes",
    "  IdentityAgent none",
    `  UserKnownHostsFile ${paths.knownHosts}`,
    "  GlobalKnownHostsFile none",
    "  StrictHostKeyChecking yes",
  ].forEach((line) => {
    assert.ok(text.split("\n").includes(line), line);
  });
});

void test("known_hosts and authorized_keys carry the ed25519 key without its comment", () => {
  assert.equal(
    renderKnownHosts(25_304, `ssh-ed25519 ${key} user@host\n`),
    `[127.0.0.1]:25304 ssh-ed25519 ${key}\n`,
  );
  assert.equal(
    renderAuthorizedKeys(`ssh-ed25519 ${key} user@host`),
    `restrict,from="127.0.0.1" ssh-ed25519 ${key} maia-lab\n`,
  );
});

void test("the checkout path must be a plain absolute path", () => {
  assert.equal(assertPlainPath("/a/b-c/.d_e.f"), "/a/b-c/.d_e.f");
  [
    "relative/path",
    "/with space/x",
    "/a/../b",
    "/a/./b",
    "/a//b",
    "/a$b",
  ].forEach((path) => {
    assert.throws(() => assertPlainPath(path), /plain absolute path/u);
  });
});

void test("the bridge greeting passes when lab Node 1 answers ready as its own profile", () => {
  const [node] = planLab({
    count: 1,
    root,
    tmpdir: "/tmp",
  }).nodes;
  assert.ok(node !== undefined);
  const ready = (/** @type {string} */ profile) =>
    JSON.stringify({
      protocol: "maia.node.stdio/v1",
      status: { lifecycle: "ready", profile },
      type: "ready",
      version: "0.0.0",
    });
  assert.deepEqual(readGreeting(ready(node.profile), node), {
    line: `lab-1: ready, Node ready, profile ${node.profile}`,
    ok: true,
  });
  [
    ready(node.profile.replace("dev-lab-1-", "dev-lab-2-")),
    JSON.stringify({ type: "unavailable" }),
    "",
    "not json",
  ].forEach((line) => {
    assert.equal(readGreeting(line, node).ok, false, line);
  });
});

void test("a bridge greeting without the lab's ssh fails with the reason and never crashes", async () => {
  const absent = "/nonexistent/maia-lab-root";
  const [node] = planLab({
    count: 1,
    root: absent,
    tmpdir: "/tmp",
  }).nodes;
  assert.ok(node !== undefined);
  const { line, ok } = await greetBridge(absent, node);
  assert.equal(ok, false);
  assert.match(line, /^lab-1: ssh failed: .*ENOENT; see /u);
});

void test("lab Node 1 is ssh host lab-1 with its launcher in its own folder", () => {
  const [node] = planLab({
    count: 1,
    root,
    tmpdir: "/tmp",
  }).nodes;
  assert.ok(node !== undefined);
  assert.equal(labHost(node), "lab-1");
  assert.equal(
    bridgeLauncherPath(root, node),
    `${root}/.cache/dev/lab/1/bridge`,
  );
});

void test("the bridge launcher runs maia-node bridge with the lab environment and nothing else", () => {
  const script = renderBridgeLauncher({
    bundle: "/b/maia-node.mjs",
    environment: {
      ["HOME"]: "/h",
      ["PATH"]: "/usr/bin",
      ["TERM"]: undefined,
      ["USER"]: "o'k",
    },
    node: "/n/node",
    profile: "dev-lab-1-abcdef",
  });
  assert.equal(
    script.split("\n")[1],
    String.raw`exec /usr/bin/env -i 'HOME=/h' 'PATH=/usr/bin' 'USER=o'\''k' '/n/node' '/b/maia-node.mjs' 'bridge' '--profile' 'dev-lab-1-abcdef'`,
  );
  const shell = spawnSync("sh", ["-n", "-c", script]);
  assert.equal(shell.status, 0);
});

void test("the ssh wrapper runs the system ssh with the lab configuration and every argument", () => {
  const script = renderSshWrapper("/lab/ssh_config");
  assert.equal(
    script.trimEnd().split("\n").at(-1),
    `exec /usr/bin/ssh -F '/lab/ssh_config' "$@"`,
  );
  assert.equal(spawnSync("sh", ["-n", "-c", script]).status, 0);
});
