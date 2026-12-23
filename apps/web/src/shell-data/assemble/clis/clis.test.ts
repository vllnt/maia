import { describe, expect, it } from "vitest";

import { cliChangeOf, existingOf } from "./clis";

describe("settingsDataOf", () => {
  it("offers to install a missing CLI and to update one the Node proposes a newer release for", () => {
    const binary = {
      found: true,
      onNodePath: true,
      path: "/usr/bin/codex",
      version: "0.170.0",
    } as const;
    const base = {
      auth: "vendor-login",
      binary,
      executableApproved: true,
      executor: "codex-cli",
    } as const;
    expect(cliChangeOf()).toBeUndefined();
    expect(cliChangeOf({ ...base, binary: { found: false } })).toBe("install");
    expect(cliChangeOf(base)).toBeUndefined();
    expect(
      cliChangeOf({
        ...base,
        upkeep: {
          policy: "notify",
          proposal: {
            command: "maia connection update codex-cli",
            kind: "update-available",
          },
        },
      }),
    ).toBe("update");
    expect(
      cliChangeOf({
        ...base,
        upkeep: {
          policy: "notify",
          proposal: {
            command: "maia integration plan codex",
            kind: "approve-installed",
          },
        },
      }),
    ).toBeUndefined();
  });

  it("reads the installed CLI and the person's own login as the Node found them", () => {
    const binary = {
      found: true,
      onNodePath: true,
      path: "/usr/bin/codex",
    } as const;
    const base = {
      auth: "vendor-login",
      binary,
      executableApproved: true,
      executor: "codex-cli",
    } as const;
    expect(existingOf()).toBeUndefined();
    expect(existingOf({ ...base, binary: { found: false } })).toBeUndefined();
    expect(
      existingOf({
        ...base,
        accountKind: "chatgpt",
        connection: {
          connectionId: "connection_codex",
          name: "codex",
          state: "enabled",
        },
      }),
    ).toEqual({
      account: "codex",
      kind: "chatgpt",
      login: "signed-in",
      path: "/usr/bin/codex",
    });
    expect(
      existingOf({
        ...base,
        auth: "custom-endpoint",
        endpoint: { credential: "env-key", host: "gateway.example.com" },
      }),
    ).toEqual({
      host: "gateway.example.com",
      login: "custom-endpoint",
      path: "/usr/bin/codex",
    });
    expect(existingOf({ ...base, auth: "unknown" })?.login).toBe("unknown");
  });
});
