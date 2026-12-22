import { describe, expect, it } from "vitest";

import { failedExitCode } from "./tools.js";

describe("the exit code of a failed command", () => {
  it.each([
    ["Exit code 0", 0],
    ["Exit code 1\nboom", 1],
    ["Exit code 255", 255],
    ["Exit code 2\r\nboom", 2],
    ["Exit code 256", undefined],
    ["Exit code 1000", undefined],
    ["Exit code 007", undefined],
    ["Exit code -1", undefined],
    ["Exit code 2abc", undefined],
    ["boom\nExit code 2", undefined],
  ])("reads %j as %s", (output, expected) => {
    expect(failedExitCode(output)).toEqual(
      expected === undefined ? {} : { exitCode: expected },
    );
  });
});
