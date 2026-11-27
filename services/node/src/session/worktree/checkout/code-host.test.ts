import { describe, expect, it } from "vitest";

import {
  detectCodeHost,
  parseRemoteUrl,
  parseRemoteUrls,
} from "./code-host.js";

const TOKEN = "ghp_wtaUnitSecret0123456789";

describe("a remote URL's host and repository", () => {
  it.each([
    ["git@github.com:acme/app.git", "github.com", "acme/app"],
    ["git@github.com:acme/app", "github.com", "acme/app"],
    ["github.com:acme/app.git", "github.com", "acme/app"],
    ["ssh://git@github.com/acme/app.git", "github.com", "acme/app"],
    [
      "ssh://git@code.example.com:2222/team/app.git",
      "code.example.com",
      "team/app",
    ],
    ["https://github.com/acme/app.git", "github.com", "acme/app"],
    ["https://github.com/acme/app/", "github.com", "acme/app"],
    ["https://GitHub.com:8443/acme/app", "github.com", "acme/app"],
    [
      `https://x-access-token:${TOKEN}@github.com/acme/app.git`,
      "github.com",
      "acme/app",
    ],
    [`https://${TOKEN}@github.com/acme/app.git`, "github.com", "acme/app"],
    ["git://code.example.com/team/app.git", "code.example.com", "team/app"],
  ])("reads %s", (url, host, repository) => {
    const parsed = parseRemoteUrl(url);
    expect(parsed).toEqual({ host, repository });
    expect(JSON.stringify(parsed)).not.toContain(TOKEN);
  });

  it.each([
    "/srv/git/app.git",
    "../app.git",
    "file:///srv/git/app.git",
    "https://exa mple.com/app.git",
    "https://github.com/",
    "",
  ])("reads none from %j", (url) => {
    expect(parseRemoteUrl(url)).toBeUndefined();
  });
});

describe("the remote URLs git config lists", () => {
  it("maps each remote name to its URL, a later URL winning", () => {
    const output = [
      "remote.origin.url\nhttps://github.com/acme/app.git",
      "remote.fork.name.url\ngit@github.com:me/app.git",
      "remote.origin.url\ngit@github.com:acme/app.git",
      "",
    ].join("\0");
    expect([...parseRemoteUrls(output)]).toEqual([
      ["origin", "git@github.com:acme/app.git"],
      ["fork.name", "git@github.com:me/app.git"],
    ]);
    expect(parseRemoteUrls("").size).toBe(0);
  });
});

const detect = (
  entries: ReadonlyMap<string, string>,
  upstreamRemote?: string,
) =>
  detectCodeHost({
    remotes: entries,
    ...(upstreamRemote === undefined ? {} : { upstreamRemote }),
    workspaceId: "workspace_1",
  });

describe("a Workspace's code host", () => {
  const remotes = new Map([
    ["fork", "git@github.com:me/app.git"],
    ["mirror", "https://code.example.com/team/app.git"],
    ["origin", `https://${TOKEN}@github.com/acme/app.git`],
  ]);
  it("prefers the upstream's remote, then origin", () => {
    expect(detect(remotes, "fork")).toMatchObject({
      host: "github.com",
      kind: "github",
      remote: "fork",
      repository: "me/app",
    });
    expect(detect(remotes, "gone")).toMatchObject({
      kind: "github",
      remote: "origin",
      repository: "acme/app",
    });
    expect(JSON.stringify(detect(remotes))).not.toContain(TOKEN);
  });

  it("keeps a host outside the known-hosts table unknown", () => {
    expect(detect(remotes, "mirror")).toEqual({
      host: "code.example.com",
      kind: "unknown",
      method: "workspace.code-host.show",
      remote: "mirror",
      repository: "team/app",
      workspaceId: "workspace_1",
    });
  });

  it("answers unknown alone with no origin and no upstream remote, or an unreadable URL", () => {
    const alone = {
      kind: "unknown",
      method: "workspace.code-host.show",
      workspaceId: "workspace_1",
    };
    expect(detect(new Map([["fork", "git@github.com:me/app.git"]]))).toEqual(
      alone,
    );
    expect(detect(new Map())).toEqual(alone);
    expect(detect(new Map([["origin", "/srv/git/app.git"]]))).toEqual({
      ...alone,
      remote: "origin",
    });
  });
});
