import { describe, expect, it } from "vitest";

import type { ProcessLaunchAuthorization } from "../contract/index.js";

import {
  helperEnvironment,
  PROCESS_HOST_FILESYSTEM_VARIABLE,
  PROCESS_HOST_READ_DENIALS_VARIABLE,
} from "./posix-bootstrap.js";

const denials = ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"];
const claude = { owner: { kind: "claude-code-session" as const } };
const codexAuthorization = {
  codex: {} as NonNullable<ProcessLaunchAuthorization["codex"]>,
};
const codex = {
  authorization: codexAuthorization,
  owner: { kind: "codex-session" as const },
};

describe("helper environment", () => {
  it("hands a Linux helper its read denials, one path per line, and nothing else", () => {
    expect(PROCESS_HOST_READ_DENIALS_VARIABLE).toBe(
      "MAIA_PROCESS_HOST_DENY_READ",
    );
    (["linux-arm64", "linux-x64"] as const).forEach((targetTriple) => {
      expect(
        helperEnvironment(
          { targetTriple },
          { ...claude, readDenials: denials },
        ),
      ).toEqual(
        Object.fromEntries([
          [PROCESS_HOST_READ_DENIALS_VARIABLE, denials.join("\n")],
        ]),
      );
    });
  });

  it("tells a Linux helper that the approved Codex binary's tree runs its own filesystem sandbox", () => {
    expect(PROCESS_HOST_FILESYSTEM_VARIABLE).toBe(
      "MAIA_PROCESS_HOST_FILESYSTEM",
    );
    (["linux-arm64", "linux-x64"] as const).forEach((targetTriple) => {
      expect(helperEnvironment({ targetTriple }, codex)).toEqual(
        Object.fromEntries([
          [PROCESS_HOST_FILESYSTEM_VARIABLE, "vendor-sandbox"],
        ]),
      );
    });
    expect(
      helperEnvironment(
        { targetTriple: "linux-x64" },
        { authorization: codexAuthorization, owner: { kind: "codex-probe" } },
      ),
    ).toEqual({});
    expect(
      helperEnvironment(
        { targetTriple: "linux-x64" },
        { owner: { kind: "codex-session" } },
      ),
    ).toEqual({});
  });

  it("keeps every helper's environment empty without denials or off Linux", () => {
    expect(helperEnvironment({ targetTriple: "linux-x64" }, claude)).toEqual(
      {},
    );
    expect(
      helperEnvironment(
        { targetTriple: "linux-x64" },
        { ...claude, readDenials: [] },
      ),
    ).toEqual({});
    expect(
      helperEnvironment(
        { targetTriple: "darwin-arm64" },
        { ...claude, readDenials: denials },
      ),
    ).toEqual({});
    expect(helperEnvironment({ targetTriple: "darwin-arm64" }, codex)).toEqual(
      {},
    );
  });
});
