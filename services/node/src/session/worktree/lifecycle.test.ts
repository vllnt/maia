import { describe, expect, it } from "vitest";

import { gitConfigCredential, repositoryConfigEntries } from "./lifecycle.js";

const entry = (key: string, value = "") => ({ key, value });

describe("a coding worker's Git read guard", () => {
  it("reads only the repository's own scopes from git config --show-scope --null", () => {
    const output = [
      "command",
      "credential.helper\n",
      "local",
      "remote.origin.url\nhttps://github.com/maia/app.git",
      "worktree",
      "core.sparsecheckout",
      "",
    ].join("\0");
    expect(repositoryConfigEntries(output)).toEqual([
      entry("remote.origin.url", "https://github.com/maia/app.git"),
      entry("core.sparsecheckout"),
    ]);
  });

  it("allows plain remotes, SSH user names and named credential helpers", () => {
    expect(
      gitConfigCredential([
        entry("remote.origin.url", "https://github.com/maia/app.git"),
        entry("remote.fork.url", "git@github.com:maia/app.git"),
        entry("remote.mirror.url", "ssh://git@example.com/app.git"),
        entry("url.ssh://git@github.com/.insteadof", "https://github.com/"),
        entry("credential.helper", "osxkeychain"),
        entry("credential.helper", ""),
        entry("user.signingkey", "ABCDEF"),
        entry("credential.https://example.com.username", "maia"),
      ]),
    ).toBeUndefined();
  });

  it("names each credential it finds, never its value", () => {
    const cases: readonly (readonly [string, string, string])[] = [
      [
        "remote.origin.url",
        "https://ghp_hunter2@github.com/maia/app.git",
        "a URL with a user name, password or secret query",
      ],
      [
        "remote.origin.pushurl",
        "ssh://git:hunter2@example.com/app.git",
        "a URL with a user name, password or secret query",
      ],
      [
        "url.https://ghp_token@github.com/.insteadof",
        "https://github.com/",
        "a URL with a user name, password or secret query",
      ],
      [
        "http.https://github.com/.extraheader",
        "AUTHORIZATION: basic c2VjcmV0",
        "an http.extraHeader setting",
      ],
      ["http.extraheader", "Bearer x", "an http.extraHeader setting"],
      [
        "remote.origin.url",
        "HTTPS://Token%40x@GitHub.com/maia/app.git",
        "a URL with a user name, password or secret query",
      ],
      [
        "remote.origin.url",
        "https://gitlab.com/maia/app.git?private_token=hunter2",
        "a URL with a user name, password or secret query",
      ],
      [
        "credential.https://github.com.helper",
        "!f() { echo password=hunter2; }; f",
        "a credential helper with arguments or a script",
      ],
      [
        "credential.helper",
        "/usr/local/bin/helper --token hunter2",
        "a credential helper with arguments or a script",
      ],
      ["sendemail.smtppass", "hunter2", "a setting named for a secret"],
      ["github.token", "hunter2", "a setting named for a secret"],
      ["deploy.pat", "hunter2", "a setting named for a secret"],
      [
        "remote.origin.url",
        "https://example.com/app.git?passwd=hunter2",
        "a URL with a user name, password or secret query",
      ],
    ];
    const found = cases.map(([key, value]) =>
      gitConfigCredential([entry(key, value)]),
    );
    expect(found).toEqual(cases.map((testCase) => testCase[2]));
    expect(found.join(" ")).not.toMatch(/hunter2|c2VjcmV0/u);
  });
});
