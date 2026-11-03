import { describe, expect, it } from "vitest";

import { hostAuthorityEnvironment } from "./environment.js";

const variables = (
  entries: readonly (readonly [string, string | undefined])[],
) => Object.fromEntries(entries);

describe("hostAuthorityEnvironment", () => {
  it("keeps the allow-listed variables and LC_* locales that are present", () => {
    const entries = [
      ["GH_TOKEN", "gh"],
      ["HOME", "/home/user"],
      ["LC_ALL", "C.UTF-8"],
      ["PATH", "/usr/bin"],
      ["SSH_AUTH_SOCK", "/run/agent"],
      ["USER", "user"],
    ] as const;
    expect(hostAuthorityEnvironment(variables(entries))).toEqual(
      variables(entries),
    );
  });

  it("drops every other variable, absent values and any MAIA_* variable", () => {
    const environment = hostAuthorityEnvironment(
      variables([
        ["ANTHROPIC_API_KEY", "key"],
        ["HOME", "/home/user"],
        ["MAIA_NODE_ORIGIN", "http://127.0.0.1:1"],
        ["MAIA_SESSION_CREDENTIAL", "secret"],
        ["MAIA_TOKEN", "bearer"],
        ["OPENAI_API_KEY", "key"],
        ["SHELL", undefined],
        ["maia_lowercase", "x"],
      ]),
      new Set(["MAIA_PORTS", "maia_lowercase"]),
    );
    expect(environment).toEqual(variables([["HOME", "/home/user"]]));
  });

  it("passes the launch-specific keys it is told about", () => {
    expect(
      hostAuthorityEnvironment(
        variables([
          ["CLAUDE_CODE_ENTRYPOINT", "sdk-ts"],
          ["NODE_OPTIONS", "--inspect"],
        ]),
        new Set(["CLAUDE_CODE_ENTRYPOINT"]),
      ),
    ).toEqual(variables([["CLAUDE_CODE_ENTRYPOINT", "sdk-ts"]]));
  });
});
