import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  bootstrapArguments,
  isPlainAbsolutePath,
  PROFILE_PATTERN,
  remoteCommandWords,
  shellQuote,
  SSH_HOST_PATTERN,
} from "./quote.js";

const HOSTILE = `it's "$HOME" \`id\` $(id) ; rm -rf / \n\t\\ end`;

const runShell = (shell: string, script: string, input = "") =>
  spawnSync(shell, ["-c", script], {
    encoding: "utf8",
    env: { ["HOME"]: "/nonexistent", ["PATH"]: "/usr/bin:/bin" },
    input,
  });

describe("shell words", () => {
  it("quotes any value into one literal word", () => {
    const result = runShell("/bin/sh", `printf %s ${shellQuote(HOSTILE)}`);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(HOSTILE);
  });

  it("accepts plain absolute paths and refuses traversal and odd characters", () => {
    expect(isPlainAbsolutePath("/home/ubuntu/.maia/versions/0.1.0-abc")).toBe(
      true,
    );
    expect(isPlainAbsolutePath("/home/ubuntu/../etc")).toBe(false);
    expect(isPlainAbsolutePath("/home//ubuntu")).toBe(false);
    expect(isPlainAbsolutePath("/home/ubuntu/a b")).toBe(false);
    expect(isPlainAbsolutePath("relative/path")).toBe(false);
    expect(isPlainAbsolutePath("/home/$USER")).toBe(false);
  });

  it("never lets a host or profile become an option or a path", () => {
    expect(SSH_HOST_PATTERN.test("vps-master")).toBe(true);
    expect(SSH_HOST_PATTERN.test("ubuntu@192.0.2.10")).toBe(true);
    expect(SSH_HOST_PATTERN.test("-oProxyCommand=sh")).toBe(false);
    expect(SSH_HOST_PATTERN.test("host;id")).toBe(false);
    expect(PROFILE_PATTERN.test("dev-s10")).toBe(true);
    expect(PROFILE_PATTERN.test("../x")).toBe(false);
  });
});

describe("remote bootstrap", () => {
  const script = [
    "set -eu",
    `printf '%s|' ${shellQuote(HOSTILE)}`,
    "cat",
    "printf '|%s' \"$0\"",
  ].join("\n");

  it("runs the script with the caller's standard input under sh", () => {
    const result = spawnSync("/bin/sh", [...bootstrapArguments(script)], {
      encoding: "utf8",
      env: { ["PATH"]: "/usr/bin:/bin:/usr/sbin:/sbin" },
      input: "payload",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${HOSTILE}|payload|maia-remote`);
  });

  it.each(
    ["/bin/sh", "/bin/bash", "/bin/zsh"].filter((shell) => existsSync(shell)),
  )("survives the remote login shell %s as one fixed command line", (shell) => {
    const commandLine = remoteCommandWords(script).join(" ");
    expect(commandLine).not.toContain("rm -rf");
    const result = runShell(shell, commandLine, "payload");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${HOSTILE}|payload|maia-remote`);
  });
});
