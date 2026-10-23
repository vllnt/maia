import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";

import {
  bootstrapArguments,
  bridgeScript,
  describeSshFailure,
  isPlainAbsolutePath,
  NO_SSH_STDERR,
  readSshStderr,
  remoteCommandWords,
  shellQuote,
  sshCommandArguments,
} from "./ssh.js";

const HOSTILE = `it's "$HOME" \`id\` $(id) ; rm -rf / \n\t\\ end`;

const runShell = (shell: string, script: string, input = "") =>
  spawnSync(shell, ["-c", script], {
    encoding: "utf8",
    env: { ["HOME"]: "/nonexistent", ["PATH"]: "/usr/bin:/bin" },
    input,
  });

const script = [
  "set -eu",
  `printf '%s|' ${shellQuote(HOSTILE)}`,
  "cat",
  "printf '|%s' \"$0\"",
].join("\n");

void test("a quoted value stays one literal word", () => {
  const result = runShell("/bin/sh", `printf %s ${shellQuote(HOSTILE)}`);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, HOSTILE);
});

void test("plain absolute paths pass and traversal or odd characters do not", () => {
  assert.equal(
    isPlainAbsolutePath("/home/ubuntu/.maia/versions/0.1.0-a"),
    true,
  );
  assert.deepEqual(
    [
      "/home/ubuntu/../etc",
      "/home//ubuntu",
      "/home/ubuntu/a b",
      "relative/path",
      "/home/$USER",
    ].filter((path) => isPlainAbsolutePath(path)),
    [],
  );
});

void test("the bootstrap runs the script with the caller's standard input", () => {
  const result = spawnSync("/bin/sh", [...bootstrapArguments(script)], {
    encoding: "utf8",
    env: { ["PATH"]: "/usr/bin:/bin:/usr/sbin:/sbin" },
    input: "payload",
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, `${HOSTILE}|payload|maia-remote`);
});

void test("each login shell sees one fixed command line", () => {
  const commandLine = remoteCommandWords(script).join(" ");
  assert.ok(!commandLine.includes("rm -rf"));
  assert.deepEqual(
    ["/bin/sh", "/bin/bash", "/bin/zsh"]
      .filter((shell) => existsSync(shell))
      .map((shell) => runShell(shell, commandLine, "payload"))
      .filter(
        (result) =>
          result.status !== 0 ||
          result.stdout !== `${HOSTILE}|payload|maia-remote`,
      ),
    [],
  );
});

void test("ssh arguments put the host after -- and the script behind the bootstrap", () => {
  const words = sshCommandArguments({
    host: "ubuntu@vps-master",
    script: bridgeScript("/home/ubuntu/.maia/profiles/default/bridge"),
  });
  const separator = words.indexOf("--");
  assert.deepEqual(words.slice(separator, separator + 5), [
    "--",
    "ubuntu@vps-master",
    "sh",
    "-c",
    shellQuote('eval "$(printf %s "$1" | base64 -d)"'),
  ]);
  assert.ok(words.slice(0, separator).includes("-T"));
  assert.ok(words.includes("ControlPath=none"));
  assert.ok(words.includes("ForwardAgent=no"));
  assert.ok(words.includes("SendEnv=-*"));
  assert.ok(
    sshCommandArguments({
      host: "vps",
      script: "true",
      terminal: true,
    }).includes("-t"),
  );
});

void test("ssh never accepts a host key on its own, whatever the user's configuration says", () => {
  const words = sshCommandArguments({ host: "vps", script: "true" });
  const separator = words.indexOf("--");
  const option = words.indexOf("StrictHostKeyChecking=yes");
  assert.ok(option > 0 && option < separator);
  assert.equal(words[option - 1], "-o");
  assert.deepEqual(
    words.filter((word) => /StrictHostKeyChecking/iu.test(word)),
    ["StrictHostKeyChecking=yes"],
  );
});

const SECRET = "token=sk-live-SECRET123 /home/maia/.ssh/id_ed25519_private";

void test("a known ssh failure becomes one fixed message, whatever else the line says", () => {
  const cases: readonly (readonly [string, string])[] = [
    [
      "No ED25519 host key is known for vps and you have requested strict checking.\nHost key verification failed.\n",
      "host_key",
    ],
    ["@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\n", "host_key"],
    ["ubuntu@vps: Permission denied (publickey).\n", "auth"],
    ["ssh: connect to host vps port 22: Connection refused\n", "refused"],
    ["ssh: connect to host vps port 22: Operation timed out\n", "timeout"],
    [
      "ssh: Could not resolve hostname vps: Name or service not known\n",
      "unreachable",
    ],
    ["ssh: connect to host vps port 22: No route to host\n", "unreachable"],
  ];
  assert.deepEqual(
    cases.map(([stderr]) => describeSshFailure(`${SECRET} ${stderr}`).kind),
    cases.map(([, kind]) => kind),
  );
  const messages = cases.map(
    ([stderr]) => describeSshFailure(`${SECRET} ${stderr}`).message,
  );
  assert.equal(
    messages.some((message) =>
      /SECRET123|\/home\/maia|token=|vps/u.test(message),
    ),
    false,
  );
  assert.equal(new Set(messages).size, 5);
});

void test("an ssh failure that is not known shows nothing ssh printed", () => {
  const unknown = describeSshFailure(
    `debug1: ${SECRET}\nkex_exchange_identification: ${SECRET}\n`,
  );
  assert.equal(unknown.kind, "unknown");
  assert.equal(
    /SECRET123|\/home\/maia|token=|kex/u.test(unknown.message),
    false,
  );
});

const readAll = (chunks: readonly string[]) =>
  chunks.reduce((reader, chunk) => readSshStderr(reader, chunk), NO_SSH_STDERR);

void test("a failure marker that two chunks split is still found", () => {
  assert.equal(
    readAll(["Host key verif", "ication failed.\n"]).failure?.kind,
    "host_key",
  );
});

void test("the most specific failure stays, whatever output comes before or after it", () => {
  const noise = "x".repeat(5000);
  const refused = "ssh: connect to host vps port 22: Connection refused\n";
  const hostKey = "Host key verification failed.\n";
  assert.deepEqual(
    [
      [refused, hostKey, noise],
      [hostKey, noise, refused],
      [noise, hostKey, noise],
    ].map((chunks) => readAll(chunks).failure?.kind),
    ["host_key", "host_key", "host_key"],
  );
});

void test("whitespace is no failure, and output ssh did not name is an unknown one", () => {
  assert.equal(readAll(["\n", "  "]).failure, undefined);
  assert.equal(readAll(["debug1: connecting\n"]).failure?.kind, "unknown");
});

void test("ssh arguments refuse an option-like host and a launcher that is not plain", () => {
  assert.throws(
    () => sshCommandArguments({ host: "-oProxyCommand=sh", script: "true" }),
    TypeError,
  );
  assert.throws(
    () => sshCommandArguments({ host: "a b", script: "true" }),
    TypeError,
  );
  assert.throws(() => bridgeScript("/home/u/../bridge"), TypeError);
  assert.throws(() => bridgeScript("relative/bridge"), TypeError);
  assert.equal(
    bridgeScript("/home/u/.maia/profiles/p/bridge"),
    "exec '/home/u/.maia/profiles/p/bridge'",
  );
});
