import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  codexSessionCacheDirectory,
  codexSessionEnvironment,
  codexSessionGitConfigFile,
  codexSessionHomeDirectory,
  codexSessionTemporaryDirectory,
} from "./environment.js";

const activation = { nodePrivateRoot: "/node/private", sessionId: "s-1" };

describe("codexSessionEnvironment", () => {
  const base = Object.fromEntries([
    ["HOME", "/home/x"],
    ["PATH", "/bin"],
    ["SECRET", "kept-out"],
  ]);

  it("inherits only the named variables and adds the private temp folder", () => {
    const environment = codexSessionEnvironment({
      base,
      connection: { configRoot: { kind: "system-default" } },
      temporaryDirectory: "/tmp/s-1",
    });
    expect(Object.entries(environment)).toEqual([
      ["HOME", "/home/x"],
      ["PATH", "/bin"],
      ["TMPDIR", "/tmp/s-1"],
    ]);
  });

  it("points CODEX_HOME at a Maia-managed account root", () => {
    const environment = codexSessionEnvironment({
      base,
      connection: { configRoot: { kind: "maia-managed", path: "/account" } },
      temporaryDirectory: "/tmp/s-1",
    });
    expect(Object.entries(environment)).toContainEqual([
      "CODEX_HOME",
      "/account",
    ]);
  });
});

describe("Codex Session folders", () => {
  it("keeps every folder under the Session's own private root", () => {
    const root = join("/node/private", "harness", "codex", "s-1");
    expect([
      codexSessionTemporaryDirectory(activation),
      codexSessionCacheDirectory(activation),
      codexSessionGitConfigFile(activation),
      codexSessionHomeDirectory(activation),
    ]).toEqual([
      join(root, "tmp"),
      join(root, "cache"),
      join(root, "gitconfig"),
      join(root, "home"),
    ]);
  });
});
