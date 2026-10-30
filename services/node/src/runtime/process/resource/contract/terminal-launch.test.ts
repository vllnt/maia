import { describe, expect, it } from "vitest";

import {
  admittedTerminalProgram,
  admittedTerminalShell,
  TERMINAL_LOGIN_SHELLS,
  terminalShellArguments,
  validTerminalShellArguments,
} from "./terminal-launch.js";

describe("Terminal shell and program list", () => {
  it("lists login shells by absolute path and programs by name", () => {
    expect(TERMINAL_LOGIN_SHELLS.every((path) => path.startsWith("/"))).toBe(
      true,
    );
    expect(admittedTerminalShell("/usr/bin/bash")).toBe(true);
    expect(admittedTerminalShell("bash")).toBe(false);
    expect(admittedTerminalShell("/bin/sh")).toBe(false);
    expect(admittedTerminalProgram("codex")).toBe(true);
    expect(admittedTerminalProgram("claude")).toBe(true);
    expect(admittedTerminalProgram("/usr/local/bin/codex")).toBe(false);
    expect(admittedTerminalProgram("bash")).toBe(false);
  });

  it("builds and accepts the same arguments for a shell or a program", () => {
    const shell = terminalShellArguments();
    const program = terminalShellArguments({
      argv: ["--model", "a b", "$HOME"],
      name: "codex",
    });
    expect(shell).toEqual(["-l"]);
    expect(program).toEqual([
      "-l",
      "-i",
      "-c",
      'exec "$0" "$@"',
      "codex",
      "--model",
      "a b",
      "$HOME",
    ]);
    expect(validTerminalShellArguments(shell)).toBe(true);
    expect(validTerminalShellArguments(program)).toBe(true);
    expect(validTerminalShellArguments([])).toBe(false);
    expect(validTerminalShellArguments(["-l", "-c", "id"])).toBe(false);
  });
});
