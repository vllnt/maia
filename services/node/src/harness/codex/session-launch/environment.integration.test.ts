import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeTestProcessResourceManager } from "../../../runtime/process/resource/index.js";
import { openCodexConversation } from "../session/index.js";
import { codex, git, PROBE_TIMEOUT } from "../testing/qualification.js";
import { activation, connection } from "../testing/session-fixture.js";

const digest = async (path: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

/**
 * A system-default Connection's Session runs with the person's own Codex
 * home. This opens a coding Session through the Node's own launch path
 * against the real app-server and a fake home whose config trusts the
 * worktree, its repository and a folder above them, when
 * MAIA_NODE_QUALIFY_CODEX names the approved `codex` binary.
 */
describe.runIf(codex !== undefined)("Codex and the person's own config", () => {
  let trustRoot = "";

  beforeAll(async () => {
    trustRoot = await realpath(
      await mkdtemp(join(tmpdir(), "maia-codex-trust-")),
    );
  });

  afterAll(async () => {
    if (trustRoot !== "") await rm(trustRoot, { force: true, recursive: true });
  });

  /**
   * A stand-in for Maia's worker MCP server: it answers `initialize` and
   * lists no tools, which is all a thread's start needs from it.
   */
  const workerMcpStub = () => join(trustRoot, "worker-mcp.mjs");

  beforeAll(async () => {
    await writeFile(
      workerMcpStub(),
      [
        'import { createInterface } from "node:readline";',
        'const answer = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");',
        'createInterface({ input: process.stdin }).on("line", (line) => {',
        "  const { id, method, params } = JSON.parse(line);",
        '  if (method === "initialize") answer(id, { capabilities: { tools: {} }, protocolVersion: params.protocolVersion, serverInfo: { name: "maia", version: "0" } });',
        '  else if (method === "tools/list") answer(id, { tools: [] });',
        "  else if (id !== undefined) answer(id, {});",
        "});",
        "",
      ].join("\n"),
    );
  });

  /**
   * A repository and its worktree, each carrying a `.codex/config.toml`
   * that names another model, the worktree named `name`, and a home whose
   * config trusts both and the folder above them.
   */
  const trustedCheckout = async (name: string) => {
    const base = join(trustRoot, name.normalize("NFC"));
    const home = join(base, "home");
    const repository = join(base, "app");
    const worktree = join(base, ".maia-worktrees", name);
    await mkdir(join(home, ".codex"), { recursive: true });
    /** An API-key sign-in, so the Node's account check passes; the test calls no model. */
    await writeFile(
      join(home, ".codex", "auth.json"),
      JSON.stringify({
        ["auth_mode"]: "apikey",
        ["OPENAI_API_KEY"]: "fake-codex-key",
      }),
    );
    await writeFile(
      join(home, ".codex", "config.toml"),
      [
        'model = "gpt-test"',
        ...[repository, worktree, base].map(
          (folder) =>
            `\n[projects.${JSON.stringify(folder)}]\ntrust_level = "trusted"`,
        ),
        "",
      ].join("\n"),
    );
    await mkdir(join(repository, ".codex"), { recursive: true });
    await writeFile(
      join(repository, ".codex", "config.toml"),
      'model = "repo-local-model"\n',
    );
    await git(repository, "init", "--quiet", "--initial-branch=main");
    await git(
      repository,
      "-c",
      "user.name=Maia",
      "-c",
      "user.email=maia@localhost",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "init",
    );
    await git(
      repository,
      "worktree",
      "add",
      "--quiet",
      "-b",
      "maia/coder",
      worktree,
    );
    await mkdir(join(worktree, ".codex"));
    await writeFile(
      join(worktree, ".codex", "config.toml"),
      'model = "repo-local-model"\n',
    );
    await mkdir(join(worktree, "packages"));
    return { base, home, worktree };
  };

  /** Opens a coding Session the way the Node does, with `worktree` spelled as given, and returns the model its thread opened with. */
  const openedModel = async (
    checkout: Awaited<ReturnType<typeof trustedCheckout>>,
    worktree: string,
  ) => {
    const program = await realpath(codex ?? "");
    const start = join(worktree, "packages");
    const { dev, ino } = await stat(start);
    const conversation = Effect.scoped(
      openCodexConversation({
        activation: {
          ...activation(checkout.base),
          access: "write",
          nodePrivateRoot: join(checkout.base, "state"),
          startDirectory: { dev, ino, path: start },
          workingDirectory: worktree,
        },
        dependencies: {
          environment: Object.fromEntries([
            ["HOME", checkout.home],
            ["PATH", `${dirname(process.execPath)}:/usr/bin:/bin`],
          ]),
          fileSystem: await Effect.runPromise(
            FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
          ),
          maiaVersion: "0.0.0",
          manager: makeTestProcessResourceManager().manager,
          readConnection: () =>
            Effect.succeed({
              ...connection(checkout.base),
              configRoot: { kind: "system-default" },
            }),
          recordLimit: () => Effect.void,
          resolveExecutable: () =>
            Effect.succeed({ executable: program, prefixArguments: [] }),
          sessionCredential: () =>
            Effect.succeed({
              credentialFile: join(checkout.base, "credential"),
              origin: "http://127.0.0.1:41999",
            }),
          workerCli: { entries: [workerMcpStub()], node: process.execPath },
        },
      }).pipe(Effect.map((opened) => opened.openedModel)),
    );
    return Effect.runPromise(conversation);
  };

  it(
    "opens a coding Session through the Node's launch path with no config the repository carries, whatever the person's config trusts, and leaves that config byte for byte as it was",
    async () => {
      const checkout = await trustedCheckout("app-coder");
      const config = join(checkout.home, ".codex", "config.toml");
      const before = await digest(config);
      expect(await openedModel(checkout, checkout.worktree)).toBe("gpt-test");
      expect(await digest(config)).toBe(before);
    },
    PROBE_TIMEOUT,
  );

  it.runIf(process.platform === "darwin")(
    "applies no repository config when the worktree is named in another letter case or Unicode form than on disk",
    async () => {
      const cased = await trustedCheckout("app-coder-case");
      const accented = await trustedCheckout("caf\u00E9-coder");
      expect([
        await openedModel(
          cased,
          join(dirname(cased.worktree), "APP-CODER-CASE"),
        ),
        await openedModel(
          accented,
          join(dirname(accented.worktree), "cafe\u0301-coder"),
        ),
      ]).toEqual(["gpt-test", "gpt-test"]);
    },
    PROBE_TIMEOUT,
  );
});
