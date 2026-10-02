import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";

import {
  bootstrapArguments,
  bridgeScript,
  isPlainAbsolutePath,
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
