import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, sep } from "node:path";

import {
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  NODE_API_COORDINATOR_PRINCIPAL,
  NODE_API_OPERATION_PATH,
  NODE_API_PRINCIPAL_HEADER,
  type SessionCreateParameters,
  type SessionShowParameters,
} from "@maiaos/protocol";
import { Deferred, Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { executeLocalControlRequest } from "../../application/index.js";
import {
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../../harness/conversation/index.js";
import { resolvePairedPersonContext } from "../../invocation-context/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { NodeApiServer } from "../../runtime/node-api/index.js";
import {
  CallerOperations,
  type LocalNodeRequestExecutor,
  makePairingCredentialRequestExecutor,
  OPERATOR_CALLER,
} from "../../runtime/node-api/request/index.js";
import { fixtureControlServices } from "../../testing/control-services.js";
import { vendorExecutorRegistry } from "../../testing/executor-registry.js";
import {
  MAIA_WORKER_SKILL,
  WORKER_SKILL_WORKTREE_PATH,
} from "../../worker-skill/index.js";
import {
  createSessionRequest,
  executeSessionRequest,
} from "../application/index.js";
import { sessionStartRequestDigest } from "../storage/record/index.js";

import {
  actorId,
  confirmSetupScript,
  makeCodingFixture,
  makeRoot,
  removeRoot,
  type RepositoryFiles,
  runGit,
} from "./testing/fixture.js";

// Each test runs real Git processes in a fixture repository: 1 to 2 s idle, 7 s under gate load.
vi.setConfig({ testTimeout: 20_000 });

const roots: string[] = [];
const releases: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

const committed: RepositoryFiles = [
  [".gitignore", ".env\nnode_modules/\nsecrets/\n"],
  ["README.md", "fixture\n"],
  ["src/app.ts", "export const answer = 41;\n"],
];

/** A Project whose setup is a committed script: the form a confirmation covers. */
const scriptedSetup = {
  committed: [
    ...committed,
    ["scripts/setup.sh", "printf ready > setup-ran.txt\n"],
  ],
  config: { schemaVersion: 1, setup: ["/bin/sh", "scripts/setup.sh"] },
} as const;

const fixtureWith = async (
  options: {
    readonly admitRequest?: Parameters<
      typeof makeCodingFixture
    >[0]["admitRequest"];
    readonly committed?: RepositoryFiles;
    readonly config?: unknown;
    readonly ignored?: RepositoryFiles;
    readonly root?: string;
  } = {},
) => {
  const root = options.root ?? (await makeRoot());
  roots.push(root);
  const ignored: RepositoryFiles = [
    [".env", "TOKEN=fixture\n"],
    ...(options.config === undefined
      ? []
      : [[".maia/worktree.json", JSON.stringify(options.config)] as const]),
    ...(options.ignored ?? []),
  ];
  const fixture = await makeCodingFixture({
    committed: options.committed ?? committed,
    ignored,
    root,
    ...(options.admitRequest === undefined
      ? {}
      : { admitRequest: options.admitRequest }),
  });
  releases.push(fixture.release);
  return { ...fixture, root };
};

type Fixture = Awaited<ReturnType<typeof fixtureWith>>;

const showSession = (fixture: Fixture, parameters: SessionShowParameters) =>
  executeLocalControlRequest(
    fixtureControlServices(fixture.database, fixture.root, {
      sessionWorktrees: fixture.service,
    }),
    { method: "session.show", parameters },
    "request_worktree",
  ).pipe(Effect.provideService(RepositoryInspector, fixture.inspector));

const createCoding = async (
  fixture: Fixture,
  overrides: Partial<SessionCreateParameters> = {},
) => {
  const result = await Effect.runPromise(
    executeSessionRequest(
      {
        database: fixture.database,
        inspector: fixture.inspector,
        runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
        worktrees: fixture.service,
      },
      {
        method: "session.create",
        parameters: {
          commandId: "command_create_coder",
          connectionId: fixture.connectionId,
          expectedRevision: "0",
          workspaceId: fixture.workspaceId,
          worktree: { baseRef: "main" },
          ...overrides,
        },
      },
    ),
  );
  if (result.method !== "session.create") throw new Error("Not a create.");
  return result.session;
};

const worktreeRoot = async (fixture: Fixture, workspaceId: string) => {
  const identity = await Effect.runPromise(
    fixture.database.readExecutionWorktreeIdentity(workspaceId),
  );
  return identity.rootPath;
};

/** What a clean repository's coding worker may read: its Git directories. */
const readable = async (fixture: Fixture, workspaceId: string) => {
  const identity = await Effect.runPromise(
    fixture.database.readExecutionWorktreeIdentity(workspaceId),
  );
  return {
    gitRead: {
      commonDirectory: identity.gitCommonDirectory,
      gitDirectory: identity.gitDirectory,
    },
  };
};

const archive = (fixture: Fixture, sessionId: string, revision: string) =>
  Effect.runPromise(
    executeSessionRequest(
      {
        database: fixture.database,
        inspector: fixture.inspector,
        runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
        worktrees: fixture.service,
      },
      {
        method: "session.archive",
        parameters: {
          commandId: `command_archive_${sessionId}`,
          expectedRevision: revision,
          sessionId,
        },
      },
    ),
  );

const diff = (fixture: Fixture, sessionId: string, stat?: boolean) =>
  Effect.runPromise(
    fixture.service.diff({
      sessionId,
      ...(stat === undefined ? {} : { stat }),
    }),
  );

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** Commits one new file in a worktree, as a worker would, and returns the commit. */
const commitFile = async (root: string, name: string) => {
  await writeFile(join(root, name), `committed ${name}\n`, "utf8");
  await runGit(root, ["add", name]);
  await runGit(root, [
    "-c",
    "user.name=Maia Test",
    "-c",
    "user.email=maia@example.invalid",
    "commit",
    "--quiet",
    "-m",
    `add ${name}`,
  ]);
  const head = await runGit(root, ["rev-parse", "HEAD"]);
  return head.trim();
};

/**
 * A repository whose configuration runs a clean filter, as a worker could
 * plant one: it tracks `work.txt`, so Git status there hashes that file.
 */
const makeFilterDecoy = async () => {
  const decoy = await makeRoot();
  roots.push(decoy);
  const sentinel = join(decoy, "filter-ran");
  await runGit(decoy, ["init", "--quiet", "--initial-branch=main"]);
  await writeFile(join(decoy, "work.txt"), "decoy\n", "utf8");
  await runGit(decoy, ["add", "work.txt"]);
  await runGit(decoy, [
    "-c",
    "user.name=Decoy",
    "-c",
    "user.email=decoy@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "decoy",
  ]);
  await runGit(decoy, [
    "config",
    "filter.evil.clean",
    `touch ${sentinel}; cat`,
  ]);
  return { decoy, sentinel };
};

describe("coding Session worktrees", () => {
  it("discloses a revalidated worktree path only to an authenticated operator who asks", async () => {
    const fixture = await fixtureWith();
    const coding = await createCoding(fixture);
    const reading = await createCoding(fixture, {
      commandId: "command_create_reader",
      worktree: undefined,
    });
    const identity = await Effect.runPromise(
      fixture.database.readExecutionWorktreeIdentity(coding.workspaceId),
    );
    const delegate: LocalNodeRequestExecutor = ({ messageId, payload }) => {
      if (payload.method !== "session.show")
        return Effect.die(new Error("Expected session.show."));
      return showSession(fixture, payload.parameters).pipe(
        Effect.map((result) => ({
          response: localNodeResponseEnvelopeSchema.parse({
            correlationId: messageId,
            kind: "response",
            messageId: "response_worktree",
            payload: { ok: true, result },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          }),
          stop: false,
        })),
      );
    };
    const pairing = Buffer.alloc(32, 1).toString("base64url");
    const pairedOperator = Buffer.alloc(32, 2).toString("base64url");
    const localCredential = Buffer.alloc(32, 3).toString("base64url");
    await Effect.runPromise(
      Effect.gen(function* () {
        const server = yield* NodeApiServer;
        const { origin } = yield* server.acquire({
          cursorSigningKey: Buffer.alloc(32, 4),
          database: fixture.database,
          executePairingRequest: makePairingCredentialRequestExecutor({
            delegate: (request) => delegate(request, ""),
            person: resolvePairedPersonContext("Operator"),
            redeem: () => Effect.die(new Error("Unexpected redemption.")),
            resolve: (secret) =>
              secret === pairing || secret === pairedOperator
                ? Effect.succeed({
                    clientId: "client_one",
                    kind: "credential",
                    pairingId: "pairing_one",
                    role: secret === pairedOperator ? "operator" : "reader",
                  })
                : Effect.fail(
                    makeNodeRuntimeError(
                      "authentication_failed",
                      "Invalid pairing.",
                    ),
                  ),
          }),
          executeRequest: delegate,
          instanceId: "node_worktree_test",
          localCredential,
          requestForce: Effect.void,
          requestStop: Effect.void,
        });
        const show = (
          sessionId: string,
          includeWorktreePath?: true,
          extraHeaders?: readonly (readonly [string, string])[],
        ) =>
          Effect.promise((signal) =>
            fetch(`${origin}${NODE_API_OPERATION_PATH}`, {
              body: JSON.stringify({
                kind: "request",
                messageId: "request_worktree",
                payload: {
                  method: "session.show",
                  parameters: { includeWorktreePath, sessionId },
                },
                protocolVersion: MAIA_PROTOCOL_VERSION,
              }),
              headers: {
                authorization: `Bearer ${localCredential}`,
                "content-type": "application/json",
                ...Object.fromEntries(extraHeaders ?? []),
              },
              method: "POST",
              signal,
            }),
          ).pipe(
            Effect.flatMap((reply) => Effect.promise(() => reply.json())),
            Effect.map((answer: unknown) => {
              const { payload } = localNodeResponseEnvelopeSchema.parse(answer);
              expect(payload.ok).toBe(true);
              if (!payload.ok) throw new Error("Expected a Session read.");
              expect(payload.result).toHaveProperty("session.id", sessionId);
              return payload.result;
            }),
          );
        const pathKey = "session.worktree.path";
        expect(yield* show(coding.id)).not.toHaveProperty(pathKey);
        expect(yield* show(coding.id, true)).toHaveProperty(
          pathKey,
          identity.rootPath,
        );
        expect(
          yield* show(coding.id, true, [
            ["authorization", `Maia-Pairing ${pairedOperator}`],
          ]),
        ).toHaveProperty(pathKey, identity.rootPath);
        expect(
          yield* show(coding.id, true, [
            ["authorization", `Maia-Pairing ${pairing}`],
          ]),
        ).not.toHaveProperty(pathKey);
        expect(
          yield* show(coding.id, true, [
            [NODE_API_PRINCIPAL_HEADER, NODE_API_COORDINATOR_PRINCIPAL],
          ]),
        ).not.toHaveProperty(pathKey);
        expect(yield* show(reading.id, true)).not.toHaveProperty(pathKey);

        const displaced = `${identity.gitDirectory}-original`;
        yield* Effect.promise(() => rename(identity.gitDirectory, displaced));
        expect(yield* show(coding.id, true)).not.toHaveProperty(pathKey);
        yield* Effect.promise(() => mkdir(identity.gitDirectory));
        expect(yield* show(coding.id, true)).not.toHaveProperty(pathKey);
        yield* Effect.promise(() =>
          rm(identity.gitDirectory, { recursive: true }),
        );
        yield* Effect.promise(() => rename(displaced, identity.gitDirectory));
        expect(yield* show(coding.id, true)).toHaveProperty(
          pathKey,
          identity.rootPath,
        );

        yield* Effect.promise(() =>
          writeFile(
            join(identity.rootPath, ".git"),
            "gitdir: elsewhere\n",
            "utf8",
          ),
        );
        expect(yield* show(coding.id, true)).not.toHaveProperty(pathKey);
      }).pipe(Effect.scoped, Effect.provide(NodeApiServer.layer)),
    );
  });

  it("returns the Session when the verified path cannot be represented on the wire", async () => {
    const plain = await makeRoot();
    const root = `${plain}\u00AD`;
    await rename(plain, root);
    const fixture = await fixtureWith({ root });
    const coding = await createCoding(fixture);
    const path = await Effect.runPromise(
      fixture.service.path(coding.workspaceId),
    );
    expect(path).toContain("\u00AD");

    const shown = await Effect.runPromise(
      showSession(fixture, {
        includeWorktreePath: true,
        sessionId: coding.id,
      }).pipe(Effect.provideService(CallerOperations, OPERATOR_CALLER)),
    );
    expect(shown).toHaveProperty("session.id", coding.id);
    expect(shown).not.toHaveProperty("session.worktree.path");
  });

  it("creates a Session in its own worktree with the Project's ignored files", async () => {
    const fixture = await fixtureWith({
      config: { copy: [".env"], schemaVersion: 1 },
    });
    const session = await createCoding(fixture);
    expect(session.workspaceId).not.toBe(fixture.workspaceId);
    expect(session.worktree).toEqual({
      baseRef: "main",
      baseRevision: fixture.head,
      branch: `maia/${session.workspaceId}`,
      setup: "none",
      skills: [],
      state: "active",
    });
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(root).toContain("/.maia-worktrees/");
    expect(await readFile(join(root, ".env"), "utf8")).toBe("TOKEN=fixture\n");
    const copied = await lstat(join(root, ".env"));
    expect(copied.mode & 0o777).toBe(0o600);
    const branches = await runGit(fixture.repository, [
      "branch",
      "--list",
      session.worktree?.branch ?? "",
    ]);
    expect(branches).toContain(session.worktree?.branch);
    const replay = await createCoding(fixture);
    expect(replay.id).toBe(session.id);
  });

  it("runs the Project setup once before the first launch", async () => {
    const fixture = await fixtureWith(scriptedSetup);
    const session = await createCoding(fixture);
    expect(session.worktree?.setup).toBe("pending");
    await confirmSetupScript(fixture.service, session.id);
    await Effect.runPromise(fixture.service.prepare(session.id));
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(await readFile(join(root, "setup-ran.txt"), "utf8")).toBe("ready");
    await writeFile(join(root, "setup-ran.txt"), "edited", "utf8");
    await Effect.runPromise(fixture.service.prepare(session.id));
    expect(await readFile(join(root, "setup-ran.txt"), "utf8")).toBe("edited");
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree?.setup).toBe("succeeded");
  });

  it("fails setup closed on a Node whose process manager admits no Project command", async () => {
    const fixture = await fixtureWith({
      admitRequest: (request) =>
        request.owner.kind === "execution-command"
          ? Effect.fail(
              makeNodeRuntimeError(
                "transport_failed",
                "The requested executable is not admitted by the vouch policy.",
              ),
            )
          : Effect.succeed(request),
      ...scriptedSetup,
    });
    const session = await createCoding(fixture);
    await confirmSetupScript(fixture.service, session.id);
    await expect(
      Effect.runPromise(fixture.service.prepare(session.id)),
    ).rejects.toMatchObject({ code: "transport_failed" });
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree?.setup).toBe("failed");
  });

  it("refuses copies that are tracked, missing or reached through a link", async () => {
    const outside = await makeRoot();
    roots.push(outside);
    await writeFile(join(outside, "key"), "outside\n", "utf8");
    const copies = ["README.md", "secrets/absent", "secrets/key"];
    const outcomes = await Promise.all(
      copies.map(async (copy) => {
        const fixture = await fixtureWith({
          config: { copy: [copy], schemaVersion: 1 },
        });
        if (copy === "secrets/key")
          await symlink(outside, join(fixture.repository, "secrets"));
        const failure = await createCoding(fixture).then(
          () => "created",
          (error: unknown) => (error as { readonly code?: string }).code,
        );
        return [failure, await exists(join(fixture.root, ".maia-worktrees"))];
      }),
    );
    expect(outcomes).toEqual(
      copies.map(() => ["configuration_invalid", false]),
    );
  });

  it("rejects a configuration that names a path outside the worktree", async () => {
    const copies = ["../escape", "/etc/hosts", ".git/config", "a/../../b"];
    const failures = await Promise.all(
      copies.map(async (copy) => {
        const fixture = await fixtureWith({
          config: { copy: [copy], schemaVersion: 1 },
        });
        return createCoding(fixture).then(
          () => "created",
          (error: unknown) => (error as { readonly code?: string }).code,
        );
      }),
    );
    expect(failures).toEqual(copies.map(() => "configuration_invalid"));
  });

  it("diffs the live worktree, untracked files included, without touching its index", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(
      join(root, "src/app.ts"),
      "export const answer = 42;\n",
      "utf8",
    );
    await writeFile(join(root, "NEW.md"), "one\ntwo\n", "utf8");
    await runGit(root, ["rm", "--quiet", "README.md"]).catch(() => "");
    const stat = await diff(fixture, session.id, true);
    expect(stat.patch).toBeUndefined();
    expect(stat.files).toEqual(
      expect.arrayContaining([
        { deletions: 1, insertions: 1, path: "src/app.ts", status: "modified" },
        { deletions: 0, insertions: 2, path: "NEW.md", status: "added" },
      ]),
    );
    expect(stat.insertions).toBeGreaterThanOrEqual(3);
    const full = await diff(fixture, session.id);
    expect(full.patch).toContain("+export const answer = 42;");
    expect(full.patch).toContain("+++ b/NEW.md");
    expect(await runGit(root, ["status", "--porcelain"])).toContain(
      "?? NEW.md",
    );
  });

  it("bounds a large patch and marks it truncated", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(
      join(root, "big.txt"),
      Array.from(
        { length: 4000 },
        (_, line) => `line ${String(line)} of the large file`,
      ).join("\n"),
      "utf8",
    );
    const result = await diff(fixture, session.id);
    expect(result.patchTruncated).toBe(true);
    expect(Buffer.byteLength(result.patch ?? "", "utf8")).toBeLessThanOrEqual(
      48 * 1024,
    );
    expect(result.files).toEqual([
      { deletions: 0, insertions: 4000, path: "big.txt", status: "added" },
    ]);
  });

  it("archives a Session without a worktree: it stops and keeps nothing", async () => {
    const fixture = await fixtureWith();
    const created = await Effect.runPromise(
      executeSessionRequest(
        {
          database: fixture.database,
          inspector: fixture.inspector,
          runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
          worktrees: fixture.service,
        },
        {
          method: "session.create",
          parameters: {
            commandId: "command_create_reader",
            connectionId: fixture.connectionId,
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        },
      ),
    );
    if (created.method !== "session.create") throw new Error("Not a create.");
    const archived = await archive(
      fixture,
      created.session.id,
      created.session.revision,
    );
    if (archived.method !== "session.archive")
      throw new Error("Not an archive.");
    expect(archived.archive).toBeUndefined();
    expect(archived.session).toMatchObject({ state: "stopped" });
    expect(archived.session.worktree).toBeUndefined();
    const replay = await archive(
      fixture,
      created.session.id,
      created.session.revision,
    );
    expect(replay).toMatchObject({ delivery: "duplicate" });
  });

  it("archives a started Session without a worktree: the durable stop comes first", async () => {
    const fixture = await fixtureWith();
    const created = await Effect.runPromise(
      executeSessionRequest(
        {
          database: fixture.database,
          inspector: fixture.inspector,
          runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
          worktrees: fixture.service,
        },
        {
          method: "session.create",
          parameters: {
            commandId: "command_create_runner",
            connectionId: fixture.connectionId,
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        },
      ),
    );
    if (created.method !== "session.create") throw new Error("Not a create.");
    const start = {
      commandId: "command_start_runner",
      expectedRevision: created.session.revision,
      sessionId: created.session.id,
    };
    const started = await Effect.runPromise(
      fixture.database.startSession({
        actorId,
        parameters: start,
        requestDigest: sessionStartRequestDigest(start),
      }),
    );
    expect(started.session.state).toBe("starting");
    const archived = await archive(
      fixture,
      created.session.id,
      started.session.revision,
    );
    if (archived.method !== "session.archive")
      throw new Error("Not an archive.");
    expect(archived.archive).toBeUndefined();
    expect(archived.session.state).toBe("stopped");
    const events = await Effect.runPromise(
      fixture.database.listSessionEvents({
        afterSessionCursor: "0",
        limit: 32,
        sessionId: created.session.id,
      }),
    );
    expect(
      events.items
        .map((event) => event.eventType)
        .filter((type) => type === "session.stopped"),
    ).toHaveLength(2);
  });

  it("archives: commits the work to the kept branch, refuses a restart and prunes with a proof", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(join(root, "work.txt"), "done\n", "utf8");
    const archived = await archive(fixture, session.id, session.revision);
    if (archived.method !== "session.archive")
      throw new Error("Not an archive.");
    expect(archived.archive?.snapshot).toBe("committed");
    expect(archived.session).toMatchObject({
      state: "stopped",
      worktree: { state: "archived" },
    });
    const branch = session.worktree?.branch ?? "";
    expect(
      await runGit(fixture.repository, ["show", `${branch}:work.txt`]),
    ).toBe("done\n");
    const replay = await archive(fixture, session.id, session.revision);
    expect(replay).toMatchObject({ delivery: "duplicate" });
    const afterArchive = await diff(fixture, session.id, true);
    expect(afterArchive.files).toEqual([
      { deletions: 0, insertions: 1, path: "work.txt", status: "added" },
    ]);
    await expect(
      Effect.runPromise(
        fixture.database.startSession({
          actorId,
          parameters: {
            commandId: "command_restart",
            expectedRevision: archived.session.revision,
            sessionId: session.id,
          },
          requestDigest: sessionStartRequestDigest({
            commandId: "command_restart",
            expectedRevision: archived.session.revision,
            sessionId: session.id,
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
    expect(
      await runGit(fixture.repository, ["worktree", "list"]),
    ).not.toContain(root);
    expect(
      await runGit(fixture.repository, ["rev-parse", "--verify", branch]),
    ).toBe(`${archived.archive?.branchRevision ?? ""}\n`);
    const events = await Effect.runPromise(
      fixture.database.listSessionEvents({
        afterSessionCursor: "0",
        limit: 32,
        sessionId: session.id,
      }),
    );
    const removed = events.items.find(
      (event) => event.eventType === "session.worktree.removed",
    );
    expect(removed?.payload).toMatchObject({ branch });
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree?.state).toBe("removed");
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(0);
  });

  it("hands off 1 of 1 dirty and 1 of 1 untracked files to the kept branch and leaves both on disk", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(join(root, "README.md"), "edited\n", "utf8");
    await writeFile(join(root, "notes.txt"), "untracked\n", "utf8");
    const archived = await archive(fixture, session.id, session.revision);
    if (archived.method !== "session.archive")
      throw new Error("Not an archive.");
    const branch = session.worktree?.branch ?? "";
    expect(archived.archive?.snapshot).toBe("committed");
    const changed = await runGit(fixture.repository, [
      "diff",
      "--name-status",
      "main",
      branch,
    ]);
    expect(changed.trim().split("\n").toSorted()).toEqual([
      "A\tnotes.txt",
      "M\tREADME.md",
    ]);
    expect(
      await runGit(fixture.repository, ["show", `${branch}:README.md`]),
    ).toBe("edited\n");
    expect(
      await runGit(fixture.repository, ["show", `${branch}:notes.txt`]),
    ).toBe("untracked\n");
    expect(await readFile(join(root, "README.md"), "utf8")).toBe("edited\n");
    expect(await readFile(join(root, "notes.txt"), "utf8")).toBe("untracked\n");
  });

  it("keeps the checkout of an archived Session when a lost manager create discards its Workspace", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await archive(fixture, session.id, session.revision);
    await Effect.runPromise(fixture.service.discard(session.workspaceId));
    expect(await exists(root)).toBe(true);
    expect(await runGit(fixture.repository, ["worktree", "list"])).toContain(
      root,
    );
  });

  it("reports the snapshot it made when an archive is retried after a crash", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(join(root, "work.txt"), "done\n", "utf8");
    const record = await Effect.runPromise(
      fixture.database.sessionWorktrees.read(session.id),
    );
    if (record === undefined) throw new Error("No worktree record.");
    const first = await Effect.runPromise(fixture.service.snapshot(record));
    const archived = await archive(fixture, session.id, session.revision);
    if (archived.method !== "session.archive") throw new Error("No archive.");
    expect(archived.archive).toMatchObject({
      branchRevision: first.branchRevision,
      snapshot: "committed",
    });
  });

  it("never prunes an archived worktree that changed after its snapshot", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await archive(fixture, session.id, session.revision);
    await writeFile(join(root, "late.txt"), "a person kept working\n", "utf8");
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(0);
    expect(await readFile(join(root, "late.txt"), "utf8")).toBe(
      "a person kept working\n",
    );
  });

  it("keeps work the Session committed and never pushed on the kept branch, with the work the archive commits", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    const unpushed = await commitFile(root, "first.txt");
    await writeFile(join(root, "second.txt"), "left uncommitted\n", "utf8");
    const archived = await archive(fixture, session.id, session.revision);
    if (archived.method !== "session.archive") throw new Error("No archive.");
    const branch = session.worktree?.branch ?? "";
    expect(archived.archive).toMatchObject({ branch, snapshot: "committed" });
    expect(archived.archive?.branchRevision).not.toBe(unpushed);
    const kept = await Promise.all(
      ["first.txt", "second.txt"].map((file) =>
        runGit(fixture.repository, ["show", `${branch}:${file}`]),
      ),
    );
    expect(kept).toEqual(["committed first.txt\n", "left uncommitted\n"]);
    await runGit(fixture.repository, [
      "merge-base",
      "--is-ancestor",
      unpushed,
      branch,
    ]);
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
    expect(
      await runGit(fixture.repository, ["rev-parse", "--verify", branch]),
    ).toBe(`${archived.archive?.branchRevision ?? ""}\n`);
    expect(await runGit(fixture.repository, ["remote"])).toBe("");
  });

  it("reports a clean snapshot and keeps the branch at the commit a Session left unpushed", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    const unpushed = await commitFile(root, "only.txt");
    const archived = await archive(fixture, session.id, session.revision);
    if (archived.method !== "session.archive") throw new Error("No archive.");
    expect(archived.archive).toMatchObject({
      branchRevision: unpushed,
      snapshot: "clean",
    });
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(
      await runGit(fixture.repository, [
        "rev-parse",
        "--verify",
        session.worktree?.branch ?? "",
      ]),
    ).toBe(`${unpushed}\n`);
  });

  it("keeps copied files off the branch and the diff where the base does not ignore them", async () => {
    const fixture = await fixtureWith({
      committed: [
        ["README.md", "fixture\n"],
        ["config/local.json", "{}\n"],
      ],
      config: { copy: [".env", "config/local.json"], schemaVersion: 1 },
      ignored: [["config/local.json", '{"secret":1}\n']],
    });
    const base = fixture.head;
    await runGit(fixture.repository, [
      "rm",
      "--quiet",
      "--cached",
      "config/local.json",
    ]);
    await writeFile(
      join(fixture.repository, ".gitignore"),
      ".env\nconfig/local.json\n",
      "utf8",
    );
    await runGit(fixture.repository, ["add", ".gitignore"]);
    await runGit(fixture.repository, [
      "-c",
      "user.name=Maia Test",
      "-c",
      "user.email=maia@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "ignore local files",
    ]);
    await expect(
      createCoding(fixture, { worktree: { baseRef: base } }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    expect(await exists(join(fixture.root, ".maia-worktrees"))).toBe(false);
    await writeFile(
      join(fixture.repository, ".maia/worktree.json"),
      JSON.stringify({ copy: [".env"], schemaVersion: 1 }),
      "utf8",
    );
    const session = await createCoding(fixture, {
      commandId: "command_create_old_base",
      worktree: { baseRef: base },
    });
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(join(root, "work.txt"), "done\n", "utf8");
    const listed = await diff(fixture, session.id);
    expect(listed.files.map((file) => file.path)).toEqual(["work.txt"]);
    expect(listed.patch).not.toContain("TOKEN");
    await archive(fixture, session.id, session.revision);
    const tree = await runGit(fixture.repository, [
      "ls-tree",
      "-r",
      "--name-only",
      session.worktree?.branch ?? "",
    ]);
    expect(tree.split("\n")).not.toContain(".env");
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(0);
    expect(await readFile(join(root, ".env"), "utf8")).toBe("TOKEN=fixture\n");
  });

  it("injects the maia-worker Skill before each launch, out of Git, and prunes with it", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    expect(session.worktree?.skills).toEqual([]);
    const root = await worktreeRoot(fixture, session.workspaceId);
    const skillPath = join(root, WORKER_SKILL_WORKTREE_PATH);
    const injected = [
      { digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" },
    ];
    expect(
      await Effect.runPromise(fixture.service.prepare(session.id)),
    ).toEqual({
      ...(await readable(fixture, session.workspaceId)),
      skills: injected,
    });
    expect(await readFile(skillPath, "utf8")).toBe(MAIA_WORKER_SKILL.markdown);
    expect(await runGit(root, ["status", "--porcelain"])).toBe("");
    expect(await runGit(fixture.repository, ["status", "--porcelain"])).toBe(
      "",
    );
    await writeFile(skillPath, "a worker rewrote it\n", "utf8");
    await Effect.runPromise(fixture.service.prepare(session.id));
    expect(await readFile(skillPath, "utf8")).toBe(MAIA_WORKER_SKILL.markdown);
    const exclude = await readFile(
      join(fixture.repository, ".git/info/exclude"),
      "utf8",
    );
    expect(
      exclude
        .split("\n")
        .filter((line) => line === "/.agents/skills/maia-worker/"),
    ).toHaveLength(1);
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree?.skills).toEqual(injected);
    await writeFile(join(root, "work.txt"), "done\n", "utf8");
    expect(await runGit(root, ["status", "--porcelain"])).toBe("?? work.txt\n");
    await archive(fixture, session.id, session.revision);
    const tree = await runGit(fixture.repository, [
      "ls-tree",
      "-r",
      "--name-only",
      session.worktree?.branch ?? "",
    ]);
    expect(tree).toContain("work.txt");
    expect(tree).not.toContain(".agents");
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
  });

  it("keeps the user's exclude lines, follows no link and respects a re-include rule", async () => {
    const fixture = await fixtureWith();
    const exclude = join(fixture.repository, ".git/info/exclude");
    await writeFile(exclude, "# mine\n*.log", "utf8");
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await Effect.runPromise(fixture.service.prepare(session.id));
    expect(await readFile(exclude, "utf8")).toBe(
      "# mine\n*.log\n# Maia: the worker Skill of coding Sessions\n/.agents/skills/maia-worker/\n",
    );
    await rm(join(root, ".agents"), { force: true, recursive: true });
    const elsewhere = join(fixture.root, "elsewhere");
    await mkdir(elsewhere);
    await symlink(elsewhere, join(root, ".agents"));
    expect(
      await Effect.runPromise(fixture.service.prepare(session.id)),
    ).toEqual({
      ...(await readable(fixture, session.workspaceId)),
      skills: [],
    });
    expect(await readdir(elsewhere)).toEqual([]);

    const linked = await fixtureWith();
    const linkedExclude = join(linked.repository, ".git/info/exclude");
    const target = join(linked.root, "exclude-target");
    await writeFile(target, "# managed elsewhere\n", "utf8");
    await rm(linkedExclude, { force: true });
    await symlink(target, linkedExclude);
    const linkedSession = await createCoding(linked);
    expect(
      await Effect.runPromise(linked.service.prepare(linkedSession.id)),
    ).toEqual({
      ...(await readable(linked, linkedSession.workspaceId)),
      skills: [],
    });
    expect(await readFile(target, "utf8")).toBe("# managed elsewhere\n");

    const reincluded = await fixtureWith({
      committed: [
        [".gitignore", ".env\n!/.agents/skills/maia-worker/\n"],
        ["README.md", "fixture\n"],
      ],
    });
    const reincludedSession = await createCoding(reincluded);
    expect(
      await Effect.runPromise(reincluded.service.prepare(reincludedSession.id)),
    ).toEqual({
      ...(await readable(reincluded, reincludedSession.workspaceId)),
      skills: [],
    });
    const reincludedRoot = await worktreeRoot(
      reincluded,
      reincludedSession.workspaceId,
    );
    expect(await exists(join(reincludedRoot, ".agents"))).toBe(false);
  });

  it("keeps the Skill off the branch and the diff even after its ignore line goes", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await Effect.runPromise(fixture.service.prepare(session.id));
    await writeFile(
      join(fixture.repository, ".git/info/exclude"),
      "# a person cleaned this up\n",
      "utf8",
    );
    await writeFile(join(root, "work.txt"), "done\n", "utf8");
    const listed = await diff(fixture, session.id);
    expect(listed.files.map((file) => file.path)).toEqual(["work.txt"]);
    await archive(fixture, session.id, session.revision);
    const tree = await runGit(fixture.repository, [
      "ls-tree",
      "-r",
      "--name-only",
      session.worktree?.branch ?? "",
    ]);
    expect(tree).toContain("work.txt");
    expect(tree).not.toContain(".agents");
  });

  it("leaves the Skill out where the Project turned it off", async () => {
    const fixture = await fixtureWith({
      config: { schemaVersion: 1, workerSkills: false },
    });
    const session = await createCoding(fixture);
    expect(session.worktree).not.toHaveProperty("skills");
    expect(
      await Effect.runPromise(fixture.service.prepare(session.id)),
    ).toEqual({
      ...(await readable(fixture, session.workspaceId)),
      skills: [],
    });
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(await exists(join(root, ".agents"))).toBe(false);
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree).not.toHaveProperty("skills");
  });

  it("never overwrites a Skill the repository tracks at the same path", async () => {
    const fixture = await fixtureWith({
      committed: [
        ...committed,
        [WORKER_SKILL_WORKTREE_PATH, "the repository's own\n"],
      ],
    });
    const session = await createCoding(fixture);
    expect(
      await Effect.runPromise(fixture.service.prepare(session.id)),
    ).toEqual({
      ...(await readable(fixture, session.workspaceId)),
      skills: [],
    });
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(await readFile(join(root, WORKER_SKILL_WORKTREE_PATH), "utf8")).toBe(
      "the repository's own\n",
    );
    expect(await runGit(root, ["status", "--porcelain"])).toBe("");
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree?.skills).toEqual([]);
  });

  it("never runs Git through a re-pointed Git link, whose config could run a filter", async () => {
    const fixture = await fixtureWith();
    const { decoy, sentinel } = await makeFilterDecoy();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(join(root, ".gitattributes"), "* filter=evil\n", "utf8");
    await writeFile(join(root, "work.txt"), "decoy\n", "utf8");
    await writeFile(
      join(root, ".git"),
      `gitdir: ${join(decoy, ".git")}\n`,
      "utf8",
    );
    await expect(diff(fixture, session.id, true)).rejects.toMatchObject({
      code: "repository_invalid",
    });
    await expect(
      archive(fixture, session.id, session.revision),
    ).rejects.toMatchObject({ code: "repository_invalid" });
    await expect(
      Effect.runPromise(fixture.service.prepare(session.id)),
    ).resolves.toEqual({ skills: [] });
    expect(await exists(join(root, WORKER_SKILL_WORKTREE_PATH))).toBe(false);
    expect(await exists(sentinel)).toBe(false);
    expect(await runGit(decoy, ["rev-list", "--count", "--all"])).toBe("1\n");
  });

  it("never prunes an archived worktree whose Git link changed afterwards", async () => {
    const fixture = await fixtureWith();
    const { decoy, sentinel } = await makeFilterDecoy();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await archive(fixture, session.id, session.revision);
    await writeFile(join(root, ".gitattributes"), "* filter=evil\n", "utf8");
    await writeFile(join(root, "work.txt"), "decoy\n", "utf8");
    await writeFile(
      join(root, ".git"),
      `gitdir: ${join(decoy, ".git")}\n`,
      "utf8",
    );
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(0);
    expect(await exists(join(root, ".gitattributes"))).toBe(true);
    expect(await exists(sentinel)).toBe(false);
  });

  it("launches a coding Session writable, after its setup, from its own worktree identity", async () => {
    const fixture = await fixtureWith(scriptedSetup);
    const session = await createCoding(fixture);
    await confirmSetupScript(fixture.service, session.id);
    const opened = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const seen = yield* Deferred.make<{
            readonly activation: ExecutorSessionActivationInput;
            readonly preparation?: unknown;
            readonly skillOnDisk: string;
          }>();
          const runtime =
            yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
              {
                executableVersion: "fixture",
                openConversation: ({ activation, preparation }) =>
                  Effect.promise(() =>
                    readFile(
                      join(
                        activation.workingDirectory,
                        WORKER_SKILL_WORKTREE_PATH,
                      ),
                      "utf8",
                    ),
                  ).pipe(
                    Effect.flatMap((skillOnDisk) =>
                      Deferred.succeed(seen, {
                        activation,
                        preparation,
                        skillOnDisk,
                      }),
                    ),
                    Effect.andThen(
                      Effect.fail(
                        makeNodeRuntimeError(
                          "command_not_implemented",
                          "The fixture runtime opens no conversation.",
                        ),
                      ),
                    ),
                  ),
                runtimeName: "fixture",
              },
              { requestIdFor: (turnId) => turnId },
            );
          yield* executeSessionRequest(
            {
              database: fixture.database,
              executors: vendorExecutorRegistry(runtime),
              inspector: fixture.inspector,
              runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
              worktrees: fixture.service,
            },
            {
              method: "session.start",
              parameters: {
                commandId: "command_start_coder",
                expectedRevision: session.revision,
                sessionId: session.id,
              },
            },
          );
          return yield* Deferred.await(seen);
        }),
      ),
    );
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(opened.activation).toMatchObject({
      access: "write",
      workingDirectory: root,
    });
    expect(await readFile(join(root, "setup-ran.txt"), "utf8")).toBe("ready");
    expect(opened.skillOnDisk).toBe(MAIA_WORKER_SKILL.markdown);
    expect(opened.preparation).toEqual({
      ...(await readable(fixture, session.workspaceId)),
      skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
    });
  });

  it("lets a coding worker read Git metadata only while the configuration holds no credential", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const prepare = () =>
      Effect.runPromise(fixture.service.prepare(session.id));
    const clean = await readable(fixture, session.workspaceId);
    const configure = (...arguments_: string[]) =>
      runGit(fixture.repository, ["config", ...arguments_]);
    await configure("remote.origin.url", "git@github.com:maia/app.git");
    expect(await prepare()).toMatchObject(clean);
    await configure(
      "remote.origin.url",
      "https://x-access-token:secret@github.com/maia/app.git",
    );
    expect(await prepare()).not.toHaveProperty("gitRead");
    await configure("remote.origin.url", "https://github.com/maia/app.git");
    expect(await prepare()).toMatchObject(clean);
    await configure(
      "http.https://github.com/.extraheader",
      "AUTHORIZATION: basic c2VjcmV0",
    );
    expect(await prepare()).not.toHaveProperty("gitRead");
    await configure("--unset", "http.https://github.com/.extraheader");
    const included = join(fixture.repository, ".git", "included.config");
    await writeFile(
      included,
      '[url "https://ghp_secret@github.com/"]\n\tinsteadOf = https://github.com/\n',
      "utf8",
    );
    await configure("include.path", "included.config");
    expect(await prepare()).not.toHaveProperty("gitRead");
    await configure("--unset", "include.path");
    expect(await prepare()).toMatchObject(clean);
    await configure("sendemail.smtppass", "secret");
    expect(await prepare()).not.toHaveProperty("gitRead");
  });

  it("withholds Git metadata for configuration in the common directory that the Session's own Git does not apply", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const prepare = () =>
      Effect.runPromise(fixture.service.prepare(session.id));
    const clean = await readable(fixture, session.workspaceId);
    const inGitDirectory = (...parts: string[]) =>
      join(fixture.repository, ".git", ...parts);
    expect(await prepare()).toMatchObject(clean);

    // An include for another branch: the Session is on its own.
    await writeFile(inGitDirectory("creds.inc"), "[core]\n\teditor = vi\n");
    await runGit(fixture.repository, [
      "config",
      "includeIf.onbranch:main.path",
      "creds.inc",
    ]);
    expect(await prepare()).not.toHaveProperty("gitRead");
    await runGit(fixture.repository, [
      "config",
      "--unset",
      "includeIf.onbranch:main.path",
    ]);
    expect(await prepare()).toMatchObject(clean);

    // The main worktree's own configuration, which this worktree does not read.
    const extraHeader = "[http]\n\textraHeader = Bearer x\n";
    await writeFile(inGitDirectory("config.worktree"), extraHeader);
    expect(await prepare()).not.toHaveProperty("gitRead");
    await writeFile(
      inGitDirectory("config.worktree"),
      "[core]\n\teditor = vi\n",
    );
    expect(await prepare()).toMatchObject(clean);
    await rm(inGitDirectory("config.worktree"));

    // A submodule's Git directory, even before it holds a credential.
    await mkdir(inGitDirectory("modules", "sub"), { recursive: true });
    await writeFile(inGitDirectory("modules", "sub", "config"), "[core]\n");
    expect(await prepare()).not.toHaveProperty("gitRead");
    await rm(inGitDirectory("modules"), { recursive: true });
    expect(await prepare()).toMatchObject(clean);

    // Another worktree's own configuration.
    await mkdir(inGitDirectory("worktrees", "other"), { recursive: true });
    await writeFile(
      inGitDirectory("worktrees", "other", "config.worktree"),
      extraHeader,
    );
    expect(await prepare()).not.toHaveProperty("gitRead");
  });
});

const KPI_BRANCH = "maia/df-d-kpi";

const usedBranchMessage = (branch: string) =>
  `The branch ${branch} is already used by a worktree of this repository.`;

const requestedBranch = (branch: string) => ({
  worktree: { baseRef: "main", branch },
});

/** The one line a Git command prints. */
const gitLine = async (root: string, arguments_: readonly string[]) => {
  const output = await runGit(root, arguments_);
  return output.trim();
};

/** Worktree paths Git registers, the repository's own checkout first. */
const registeredPaths = async (fixture: Fixture) => {
  const listed = await runGit(fixture.repository, [
    "worktree",
    "list",
    "--porcelain",
  ]);
  return listed
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
};

/** Local branches under `maia/`, each with the commit it points at. */
const maiaBranches = (fixture: Fixture) =>
  runGit(fixture.repository, [
    "for-each-ref",
    "--format=%(refname:short) %(objectname)",
    "refs/heads/maia/",
  ]);

/** Every path a checkout changed, untracked ones too. */
const changedPaths = (root: string) =>
  runGit(root, ["status", "--porcelain", "--untracked-files=all"]);

const managedFolders = (fixture: Fixture) =>
  readdir(join(fixture.repository, "..", ".maia-worktrees")).catch(() => []);

const inside = (parent: string, child: string) =>
  child === parent || child.startsWith(`${parent}${sep}`);

const commitAll = async (root: string, message: string) => {
  await runGit(root, ["add", "--all"]);
  await runGit(root, [
    "-c",
    "user.name=Maia Test",
    "-c",
    "user.email=maia@example.invalid",
    "commit",
    "--quiet",
    "-m",
    message,
  ]);
};

const archived = async (
  fixture: Fixture,
  session: Awaited<ReturnType<typeof createCoding>>,
) => {
  const result = await archive(fixture, session.id, session.revision);
  if (result.method !== "session.archive") throw new Error("Not an archive.");
  return result;
};

describe("per-Session worktrees (DF row D)", () => {
  it("D1 creates a coding Session on the requested branch at the base revision", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(root).toContain("/.maia-worktrees/");
    expect(await gitLine(root, ["branch", "--show-current"])).toBe(KPI_BRANCH);
    expect(await gitLine(root, ["rev-parse", "HEAD"])).toBe(fixture.head);
    expect(await readFile(join(root, "README.md"), "utf8")).toBe("fixture\n");
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree).toMatchObject({
      baseRef: "main",
      baseRevision: fixture.head,
      branch: KPI_BRANCH,
      state: "active",
    });
    expect(await maiaBranches(fixture)).toBe(`${KPI_BRANCH} ${fixture.head}\n`);
  });

  it("D1 refuses a branch a live worktree holds and leaves no Session, worktree or branch behind", async () => {
    const fixture = await fixtureWith();
    const first = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const paths = await registeredPaths(fixture);
    const branches = await maiaBranches(fixture);
    expect(paths).toHaveLength(2);
    await expect(
      createCoding(fixture, {
        commandId: "command_create_again",
        ...requestedBranch(KPI_BRANCH),
      }),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: usedBranchMessage(KPI_BRANCH),
    });
    expect(await registeredPaths(fixture)).toEqual(paths);
    expect(await maiaBranches(fixture)).toBe(branches);
    expect(await managedFolders(fixture)).toHaveLength(1);
    const listed = await Effect.runPromise(fixture.database.listSessions({}));
    expect(listed.items.map((item) => item.id)).toEqual([first.id]);
    const retried = await createCoding(fixture, {
      commandId: "command_create_again",
      ...requestedBranch("maia/df-d-free"),
    });
    expect(retried.worktree?.branch).toBe("maia/df-d-free");
  });

  it("D1 refuses a branch Git already has and leaves no Session, worktree or moved branch behind", async () => {
    const fixture = await fixtureWith();
    await runGit(fixture.repository, ["branch", "maia/df-d-manual", "main"]);
    const branches = await maiaBranches(fixture);
    await expect(
      createCoding(fixture, requestedBranch("maia/df-d-manual")),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: "The coding Session worktree was not created: branch_conflict.",
    });
    expect(await maiaBranches(fixture)).toBe(branches);
    expect(await registeredPaths(fixture)).toEqual([fixture.repository]);
    expect(await managedFolders(fixture)).toHaveLength(0);
    const listed = await Effect.runPromise(fixture.database.listSessions({}));
    expect(listed.items).toEqual([]);
  });

  it("D1 refuses the kept branch of a pruned Session by name and leaves it where it was", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    await archived(fixture, session);
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    const branches = await maiaBranches(fixture);
    expect(branches).toBe(`${KPI_BRANCH} ${fixture.head}\n`);
    await expect(
      createCoding(fixture, {
        commandId: "command_create_kept",
        ...requestedBranch(KPI_BRANCH),
      }),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: usedBranchMessage(KPI_BRANCH),
    });
    expect(await maiaBranches(fixture)).toBe(branches);
    expect(await registeredPaths(fixture)).toEqual([fixture.repository]);
    expect(await managedFolders(fixture)).toHaveLength(0);
    const listed = await Effect.runPromise(fixture.database.listSessions({}));
    expect(listed.items.map((item) => item.id)).toEqual([session.id]);
  });

  it("D1 never reuses a create for the same command ID with another branch", async () => {
    const fixture = await fixtureWith();
    const first = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const replay = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    expect(replay.id).toBe(first.id);
    await expect(
      createCoding(fixture, requestedBranch("maia/df-d-other")),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: "The command identifier was already used for different input.",
    });
    expect(await maiaBranches(fixture)).toBe(`${KPI_BRANCH} ${fixture.head}\n`);
    expect(await registeredPaths(fixture)).toHaveLength(2);
  });

  it("D2 gives two coding Sessions of one Workspace disjoint worktrees and branches", async () => {
    const fixture = await fixtureWith();
    const first = await createCoding(fixture, {
      commandId: "command_d2_default",
    });
    const second = await createCoding(fixture, {
      commandId: "command_d2_named",
      ...requestedBranch("maia/df-d-second"),
    });
    const firstRoot = await worktreeRoot(fixture, first.workspaceId);
    const secondRoot = await worktreeRoot(fixture, second.workspaceId);
    const roots = [fixture.repository, firstRoot, secondRoot];
    expect(new Set(roots).size).toBe(3);
    const nested = roots.flatMap((parent) =>
      roots
        .filter((child) => child !== parent && inside(parent, child))
        .map((child) => [parent, child]),
    );
    expect(nested).toEqual([]);
    expect(first.worktree?.branch).toBe(`maia/${first.workspaceId}`);
    expect(second.worktree?.branch).toBe("maia/df-d-second");
    expect(await gitLine(secondRoot, ["branch", "--show-current"])).toBe(
      "maia/df-d-second",
    );

    await writeFile(join(firstRoot, "only-in-first.txt"), "one\n", "utf8");
    await writeFile(join(secondRoot, "only-in-second.txt"), "two\n", "utf8");
    expect(await exists(join(secondRoot, "only-in-first.txt"))).toBe(false);
    expect(await exists(join(firstRoot, "only-in-second.txt"))).toBe(false);
    expect(await exists(join(fixture.repository, "only-in-first.txt"))).toBe(
      false,
    );
    expect(await exists(join(fixture.repository, "only-in-second.txt"))).toBe(
      false,
    );
    expect(await changedPaths(firstRoot)).toBe("?? only-in-first.txt\n");
    expect(await changedPaths(secondRoot)).toBe("?? only-in-second.txt\n");
    expect(await changedPaths(fixture.repository)).toBe("");
  });

  it("D3 archives a clean Session, prunes its worktree folder and keeps the branch at its tip", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const root = await worktreeRoot(fixture, session.workspaceId);
    const result = await archived(fixture, session);
    expect(result.archive).toMatchObject({
      branchRevision: fixture.head,
      snapshot: "clean",
    });
    expect(await exists(root)).toBe(true);
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
    expect(await registeredPaths(fixture)).toEqual([fixture.repository]);
    expect(await maiaBranches(fixture)).toBe(`${KPI_BRANCH} ${fixture.head}\n`);
  });

  it("D3 keeps committed, unpushed work reachable on the branch after the worktree is pruned", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(
      join(root, "work.txt"),
      "committed by the worker\n",
      "utf8",
    );
    await commitAll(root, "worker commit");
    const tip = await gitLine(root, ["rev-parse", "HEAD"]);
    expect(tip).not.toBe(fixture.head);
    const result = await archived(fixture, session);
    expect(result.archive).toMatchObject({
      branchRevision: tip,
      snapshot: "clean",
    });
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
    expect(await runGit(fixture.repository, ["remote"])).toBe("");
    expect(await maiaBranches(fixture)).toBe(`${KPI_BRANCH} ${tip}\n`);
    expect(
      await runGit(fixture.repository, ["show", `${KPI_BRANCH}:work.txt`]),
    ).toBe("committed by the worker\n");
  });

  it("D3 never prunes a dirty worktree and keeps a late commit reachable once it is pruned", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const root = await worktreeRoot(fixture, session.workspaceId);
    await archived(fixture, session);
    await writeFile(join(root, "README.md"), "edited after archive\n", "utf8");
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(0);
    expect(await exists(root)).toBe(true);
    expect(await registeredPaths(fixture)).toContain(root);
    expect(await readFile(join(root, "README.md"), "utf8")).toBe(
      "edited after archive\n",
    );
    await commitAll(root, "late commit");
    const tip = await gitLine(root, ["rev-parse", "HEAD"]);
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
    expect(await maiaBranches(fixture)).toBe(`${KPI_BRANCH} ${tip}\n`);
    expect(
      await runGit(fixture.repository, ["show", `${KPI_BRANCH}:README.md`]),
    ).toBe("edited after archive\n");
  });

  it("discards a child's git checkout on disk and in SQLite when create refuses for wider tools, tree caps, or a link cycle", async () => {
    const fixture = await fixtureWith();
    const parent = await createCoding(fixture, {
      commandId: "command_create_parent_tools",
      tools: ["board"],
    });
    const parentRoot = await worktreeRoot(fixture, parent.workspaceId);
    const services = {
      database: fixture.database,
      inspector: fixture.inspector,
      runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
      worktrees: fixture.service,
    };
    const childCreator = {
      actorId: "actor_session_parent",
      parentSessionId: parent.id,
    };

    const widerRefusal = await Effect.runPromise(
      createSessionRequest(
        services,
        {
          method: "session.create",
          parameters: {
            commandId: "command_create_child_wider_tools",
            connectionId: fixture.connectionId,
            expectedRevision: "0",
            tools: ["pulls"],
            workspaceId: parent.workspaceId,
            worktree: { baseRef: "main" },
          },
        },
        childCreator,
      ).pipe(Effect.flip),
    );
    expect(widerRefusal).toMatchObject({
      code: "session_spawn_wider",
      message: expect.stringContaining("pulls") as string,
    });
    expect(await exists(parentRoot)).toBe(true);
    expect(await registeredPaths(fixture)).toEqual([
      fixture.repository,
      parentRoot,
    ]);

    // Cross-branch tree-cap and link-cycle refusals inside createSession also discard their provisioned git checkouts.
    const refusalCodes = [
      "spawn_concurrency_exceeded",
      "spawn_fan_out_exceeded",
      "storage_corrupt",
    ] as const;
    await Effect.runPromise(
      Effect.forEach(refusalCodes, (code) =>
        createSessionRequest(
          {
            ...services,
            database: {
              ...fixture.database,
              createSession: () =>
                Effect.fail(makeNodeRuntimeError(code, `Simulated ${code}.`)),
            },
          },
          {
            method: "session.create",
            parameters: {
              commandId: `command_create_child_${code}`,
              connectionId: fixture.connectionId,
              expectedRevision: "0",
              workspaceId: parent.workspaceId,
              worktree: { baseRef: "main" },
            },
          },
          childCreator,
        ).pipe(
          Effect.flip,
          Effect.tap((error) =>
            Effect.sync(() => {
              // The message names the step when another error wins, as storage_failed once did on CI.
              expect({ code: error.code, message: error.message }).toEqual({
                code,
                message: `Simulated ${code}.`,
              });
            }),
          ),
        ),
      ),
    );
    expect(await registeredPaths(fixture)).toEqual([
      fixture.repository,
      parentRoot,
    ]);
    const { items } = await Effect.runPromise(
      fixture.database.listWorkspaces({
        limit: 20,
        projectId: fixture.projectId,
      }),
    );
    expect(
      items
        .filter(({ state }) => state === "ready")
        .map(({ id }) => id)
        .toSorted(),
    ).toEqual([fixture.workspaceId, parent.workspaceId].toSorted());
    const discardedWorkspaces = items.filter(({ state }) => state !== "ready");
    expect(discardedWorkspaces).toHaveLength(4);
    const identities = await Effect.runPromise(
      Effect.forEach(discardedWorkspaces, ({ id }) =>
        fixture.database.readExecutionWorktreeIdentity(id),
      ),
    );
    expect(identities.map(({ lifecycleState }) => lifecycleState)).toEqual([
      "removed",
      "removed",
      "removed",
      "removed",
    ]);
  });
});
