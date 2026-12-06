import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { launcherVariables, passedVariables } from "./launcher-environment.js";

describe("launcher variables", () => {
  it("are all a Node child gains when /bin/sh launches it with an empty environment", () => {
    const printed = execFileSync(
      "/bin/sh",
      [
        "-c",
        `exec '${process.execPath}' -e 'process.stdout.write(JSON.stringify(Object.keys(process.env)))'`,
      ],
      { encoding: "utf8", env: {} },
    );
    const gained: unknown = JSON.parse(printed);
    expect(Array.isArray(gained)).toBe(true);
    expect(
      (Array.isArray(gained) ? gained : []).filter(
        (name) => typeof name !== "string" || !launcherVariables.has(name),
      ),
    ).toEqual([]);
  });

  it("leave the names Maia passed, sorted, and drop the ones a call names", () => {
    expect(passedVariables(["PATH", "SHLVL", "HOME", "_"])).toEqual([
      "HOME",
      "PATH",
      "_",
    ]);
    expect(passedVariables(["PATH", "_"], ["_"])).toEqual(["PATH"]);
  });
});
