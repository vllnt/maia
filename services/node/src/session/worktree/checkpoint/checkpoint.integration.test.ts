import { writeFileSync } from "node:fs";
import {
  chmod,
  link,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { SESSION_CHECKPOINTS_KEPT } from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { afterEach, expect, it, vi } from "vitest";

import { hash } from "../../../canonical-json/index.js";
import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  executeCheckpointRequest,
  executeSessionRequest,
} from "../../application/index.js";
import { sessionStartRequestDigest } from "../../storage/record/index.js";
import { turnSendRequestDigest } from "../../turn/storage/index.js";
import {
  actorId,
  makeCodingFixture,
  makeRoot,
  removeRoot,
  runGit,
} from "../testing/fixture.js";

import { type CheckpointAccess, makeSessionCheckpoints } from "./index.js";

// Each test runs real Git processes in a fixture repository.
vi.setConfig({ testTimeout: 60_000 });

const roots: string[] = [];
const releases: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

const open = async () => {
  const root = await makeRoot();
  roots.push(root);
  const fixture = await makeCodingFixture({
    committed: [
      ["README.md", "fixture\n"],
      ["notes.txt", "notes\n"],
    ],
    root,
  });
  releases.push(fixture.release);
  return { ...fixture, root };
};

type Fixture = Awaited<ReturnType<typeof open>>;

const run = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.runPromise(effect);

const refusal = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.runPromise(Effect.flip(effect));

const services = (fixture: Fixture) => ({
  database: fixture.database,
  inspector: fixture.inspector,
  runtime: {
    maiaVersion: "0",
    runtimeDirectory: join(fixture.repository, ".."),
  },
  worktrees: fixture.service,
});

const checkpointServices = (fixture: Fixture) => ({
  actorId,
  checkpoints: fixture.service.checkpoints,
  database: fixture.database,
});

/** A coding Session with its own worktree; answers the Session and the worktree's root. */
const codingSession = async (fixture: Fixture) => {
  const created = await run(
    executeSessionRequest(services(fixture), {
      method: "session.create",
      parameters: {
        commandId: "command_create_coder",
        connectionId: fixture.connectionId,
        expectedRevision: "0",
        workspaceId: fixture.workspaceId,
        worktree: { baseRef: "main" },
      },
    }),
  );
  if (created.method !== "session.create") throw new Error("Not a create.");
  const identity = await run(
    fixture.database.readExecutionWorktreeIdentity(created.session.workspaceId),
  );
  return { root: identity.rootPath, session: created.session };
};

const list = async (fixture: Fixture, sessionId: string) => {
  const listed = await run(
    executeCheckpointRequest(checkpointServices(fixture), {
      method: "session.checkpoint.list",
      parameters: { sessionId },
    }),
  );
  if (listed.method !== "session.checkpoint.list")
    throw new Error("Not a list.");
  return listed.checkpoints;
};

/** Previews a rewind under `commandId`. */
const previewAs = async (
  fixture: Fixture,
  parameters: {
    readonly checkpointId: string;
    readonly commandId: string;
    readonly sessionId: string;
  },
) => {
  const previewed = await run(
    executeCheckpointRequest(checkpointServices(fixture), {
      method: "session.checkpoint.rewind.preview",
      parameters,
    }),
  );
  if (previewed.method !== "session.checkpoint.rewind.preview")
    throw new Error("Not a preview.");
  return previewed;
};

/** A preview's request, for one the Node refuses. */
const previewRequest = (
  fixture: Fixture,
  sessionId: string,
  checkpointId: string,
) =>
  executeCheckpointRequest(checkpointServices(fixture), {
    method: "session.checkpoint.rewind.preview",
    parameters: { checkpointId, commandId: "command_again", sessionId },
  });

const preview = (fixture: Fixture, sessionId: string, checkpointId: string) =>
  previewAs(fixture, { checkpointId, commandId: "command_rewind", sessionId });

type Preview = Awaited<ReturnType<typeof preview>>;

/** What a person repeats from the preview to confirm it. */
const confirmation = (minted: Preview) => ({
  method: "session.checkpoint.rewind.confirm" as const,
  parameters: {
    checkpointId: minted.checkpointId,
    checkpointRevision: minted.checkpointRevision,
    commandId: minted.commandId,
    expectedRevision: minted.expectedRevision,
    inputDigest: minted.inputDigest,
    proof: minted.proof,
    sessionId: minted.sessionId,
    validUntil: minted.validUntil,
    worktreeTree: minted.worktreeTree,
  },
});

const confirm = (fixture: Fixture, minted: Preview) =>
  executeCheckpointRequest(checkpointServices(fixture), confirmation(minted));

/** A confirmed rewind's result. */
const confirmed = async (fixture: Fixture, minted: Preview) => {
  const result = await run(confirm(fixture, minted));
  if (result.method !== "session.checkpoint.rewind.confirm")
    throw new Error("Not a rewind.");
  return result;
};

const text = (root: string, path: string) =>
  readFile(join(root, path), "utf8").catch(() => "absent");

/** The Node-private store that keeps the Session's checkpoints. */
const storeOf = (fixture: Fixture, sessionId: string) =>
  join(
    fixture.root,
    "state",
    "session-checkpoints",
    hash(sessionId).slice(0, 40),
  );

const checkpointReferences = async (repository: string) => {
  const listed = await runGit(repository, [
    "for-each-ref",
    "--format=%(refname)",
    "refs/maia",
  ]);
  return listed.split("\n").filter((line) => line !== "");
};

/** The kinds of the Session's checkpoints, oldest first. */
const kinds = async (fixture: Fixture, sessionId: string) => {
  const listed = await list(fixture, sessionId);
  return listed.map(({ kind }) => kind);
};

/** The Node's ceiling on a turn's changed files, past which it records no checkpoint. */
const CHECKPOINT_CEILING_BYTES = 64 * 1024 * 1024;

const missing = (path: string) =>
  stat(path).then(
    () => false,
    () => true,
  );

/** Records `count` turn checkpoints one after the other, each after `before` ran. */
const turns = (
  fixture: Fixture,
  sessionId: string,
  {
    before = () => Promise.resolve(),
    count,
  }: {
    readonly before?: (index: number) => Promise<void>;
    readonly count: number;
  },
) =>
  Array.from({ length: count }, (_, index) => index).reduce(
    (previous, index) =>
      previous.then(async () => {
        await before(index);
        await run(
          fixture.service.checkpoints.turn(sessionId, `turn_${String(index)}`),
        );
      }),
    Promise.resolve(),
  );

/** The store's loose objects, as Git counts them. */
const looseObjects = async (store: string) => {
  const counted = await runGit(store, ["count-objects"]);
  return counted.split(" ")[0];
};

/** The objects of the store no checkpoint reaches, which a trim leaves none of. */
const unreachable = async (store: string) => {
  const listed = await runGit(store, ["prune", "--dry-run", "--expire=now"]);
  return listed.trim();
};

/** The numbers of the Session's checkpoints, oldest first. */
const idsOf = async (fixture: Fixture, sessionId: string) => {
  const checkpoints = await list(fixture, sessionId);
  return checkpoints.map(({ id }) => id);
};

/** A Git repository with one commit and an untracked file, as a person clones one into a worktree. */
const nestedRepository = async (path: string) => {
  await mkdir(path, { recursive: true });
  await runGit(path, ["init", "--quiet"]);
  await writeFile(join(path, "kept.txt"), "committed\n", "utf8");
  await runGit(path, ["add", "kept.txt"]);
  await runGit(path, [
    "-c",
    "user.name=Nested",
    "-c",
    "user.email=nested@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "nested",
  ]);
  await writeFile(join(path, "unsaved.txt"), "unsaved\n", "utf8");
};

type GitAnswer = Effect.Effect<
  { readonly exitCode?: number; readonly stdout: string },
  NodeRuntimeError
>;

/** Git's answer to a rewrite it failed, or claims it failed. */
const failedRewrite: GitAnswer = Effect.succeed({ exitCode: 128, stdout: "" });

/**
 * The fixture's checkpoint access, where `fault` answers each rewrite of the
 * worktree's files in turn, given its number and the real rewrite: the first
 * is the rewind's, the second the rollback's.
 */
const faultyRewrites = (
  fixture: Fixture,
  fault: (rewrite: number, real: GitAnswer) => GitAnswer,
): CheckpointAccess => {
  const access = fixture.checkpointAccess;
  const counted = { rewrites: 0 };
  return {
    ...access,
    live: (sessionId) =>
      access.live(sessionId).pipe(
        Effect.map((worktree) => ({
          ...worktree,
          git: (arguments_: readonly string[], indexFile?: string) =>
            arguments_.includes("--reset")
              ? Effect.suspend(() => {
                  counted.rewrites += 1;
                  return fault(
                    counted.rewrites,
                    worktree.git(arguments_, indexFile),
                  );
                })
              : worktree.git(arguments_, indexFile),
        })),
      ),
  };
};

/** Confirms the preview through checkpoints over `access`, and answers the refusal. */
const rewindRefused = async (access: CheckpointAccess, minted: Preview) =>
  refusal(
    makeSessionCheckpoints(access).rewind({
      checkpointId: "1",
      checkpointRevision: minted.checkpointRevision,
      commandId: minted.commandId,
      sessionId: minted.sessionId,
      worktreeTree: minted.worktreeTree,
    }),
  );

/** Starts the Session and queues a turn, which a rewind waits for. */
const queueTurn = async (fixture: Fixture, sessionId: string) => {
  const start = { commandId: "command_start", expectedRevision: "1" };
  await run(
    fixture.database.startSession({
      actorId,
      parameters: { ...start, sessionId },
      requestDigest: sessionStartRequestDigest({ ...start, sessionId }),
    }),
  );
  const { session } = await run(fixture.database.showSession(sessionId));
  const parameters = {
    commandId: "command_turn",
    expectedRevision: session.revision,
    input: { text: "keep going", type: "text" as const },
    sessionId,
  };
  await run(
    fixture.database.sendTurn({
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    }),
  );
};

it("refuses to preview or confirm a rewind to a checkpoint the Session does not have", async () => {
  const fixture = await open();
  const { session } = await codingSession(fixture);

  expect(await list(fixture, session.id)).toEqual([]);
  const refused = await refusal(
    executeCheckpointRequest(checkpointServices(fixture), {
      method: "session.checkpoint.rewind.preview",
      parameters: {
        checkpointId: "1",
        commandId: "command_rewind",
        sessionId: session.id,
      },
    }),
  );
  expect(refused).toMatchObject({
    code: "configuration_invalid",
    message: expect.stringContaining("no checkpoint 1") as unknown,
  });
});

it("refuses a rewind while a turn of the Session is queued, and changes no file", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  await queueTurn(fixture, session.id);
  const minted = await preview(fixture, session.id, "1");

  const refused = await refusal(confirm(fixture, minted));

  expect(refused).toMatchObject({
    code: "storage_conflict",
    message: expect.stringContaining(
      "turn of the Session is queued or runs",
    ) as unknown,
  });
  expect(await text(root, "README.md")).toBe("later\n");
  const left = await list(fixture, session.id);
  expect(left.map(({ kind }) => kind)).toEqual(["turn"]);
});

it("puts the files back and writes no receipt when a turn is queued during the rewind", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  const minted = await preview(fixture, session.id, "1");
  const racing = {
    ...checkpointServices(fixture),
    checkpoints: {
      ...fixture.service.checkpoints,
      rewind: (
        input: Parameters<Fixture["service"]["checkpoints"]["rewind"]>[0],
      ) =>
        fixture.service.checkpoints
          .rewind(input)
          .pipe(
            Effect.tap(() =>
              Effect.promise(() => queueTurn(fixture, session.id)),
            ),
          ),
    },
  };

  const refused = await refusal(
    executeCheckpointRequest(racing, confirmation(minted)),
  );

  expect(refused).toMatchObject({
    code: "storage_conflict",
    message: expect.stringContaining("put its files back") as unknown,
  });
  expect(await text(root, "README.md")).toBe("later\n");
  expect(await kinds(fixture, session.id)).toEqual(["turn"]);
});

/** A turn that starts as an agent's claim does: under the Session's permit, then it edits a file. */
const agentTurn = (fixture: Fixture, root: string, sessionId: string) =>
  fixture.service.checkpoints.exclusive(
    sessionId,
    Effect.sync(() => {
      writeFileSync(join(root, "README.md"), "agent edit\n", "utf8");
    }),
  );

it("holds a turn's claim until a refused rewind put the files back, so the turn's edit stays", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  const minted = await preview(fixture, session.id, "1");
  const agent: Promise<unknown>[] = [];
  const racing = {
    ...checkpointServices(fixture),
    checkpoints: {
      ...fixture.service.checkpoints,
      rewind: (
        input: Parameters<Fixture["service"]["checkpoints"]["rewind"]>[0],
      ) =>
        fixture.service.checkpoints.rewind(input).pipe(
          Effect.tap(() =>
            Effect.promise(() => queueTurn(fixture, session.id)),
          ),
          Effect.tap(() =>
            Effect.sync(() => {
              agent.push(run(agentTurn(fixture, root, session.id)));
            }),
          ),
          Effect.tap(() => Effect.yieldNow),
        ),
    },
  };

  const refused = await refusal(
    executeCheckpointRequest(racing, confirmation(minted)),
  );
  await Promise.all(agent);

  expect(refused).toMatchObject({ code: "storage_conflict" });
  expect(await text(root, "README.md")).toBe("agent edit\n");
});

it("lets one of two rewinds of a Session apply and refuses the other, never mixing their files", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "two\n", "utf8");
  await writeFile(join(root, "notes.txt"), "two notes\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_two"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  const toOne = await previewAs(fixture, {
    checkpointId: "1",
    commandId: "command_one",
    sessionId: session.id,
  });
  const toTwo = await previewAs(fixture, {
    checkpointId: "2",
    commandId: "command_two",
    sessionId: session.id,
  });

  const settled = await Promise.allSettled([
    run(confirm(fixture, toOne)),
    run(confirm(fixture, toTwo)),
  ]);

  const applied = settled.flatMap((result, index) =>
    result.status === "fulfilled" ? [index] : [],
  );
  expect(applied).toHaveLength(1);
  const files = [await text(root, "README.md"), await text(root, "notes.txt")];
  expect(files).toEqual(
    applied[0] === 0 ? ["fixture\n", "notes\n"] : ["two\n", "two notes\n"],
  );
  const refused = settled.find(({ status }) => status === "rejected");
  expect(refused).toMatchObject({
    reason: {
      message: expect.stringContaining(
        "changed since the rewind preview",
      ) as unknown,
    },
  });
});

it("refuses to preview a rewind that would overwrite an ignored file no checkpoint keeps, naming it", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "cache.txt"), "checkpointed\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, ".gitignore"), "cache.txt\n", "utf8");
  await writeFile(join(root, "cache.txt"), "ignored work\n", "utf8");

  expect(await refusal(previewRequest(fixture, session.id, "1"))).toMatchObject(
    {
      code: "storage_conflict",
      message: expect.stringContaining("cache.txt") as unknown,
    },
  );
  expect(await text(root, "cache.txt")).toBe("ignored work\n");
});

it("rewinds a confirmed checkpoint's files, keeps the files it replaced and writes one receipt", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "README.md"), "after turn one\n", "utf8");
  await writeFile(join(root, "draft.txt"), "draft\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "after turn two\n", "utf8");
  await writeFile(join(root, "extra.txt"), "extra\n", "utf8");
  await rm(join(root, "notes.txt"));

  const minted = await preview(fixture, session.id, "1");
  expect(minted.changes).toEqual(
    expect.arrayContaining([
      { change: "modified", path: "README.md" },
      { change: "deleted", path: "extra.txt" },
      { change: "added", path: "notes.txt" },
    ]),
  );
  expect(minted.totalChanges).toBe(3);
  expect(minted.unsaved.toSorted()).toEqual([
    "README.md",
    "extra.txt",
    "notes.txt",
  ]);
  const rewound = await run(confirm(fixture, minted));

  expect(rewound).toMatchObject({
    checkpointId: "1",
    delivery: "new",
    kept: "2",
    receipt: {
      method: "session.checkpoint.rewind.confirm",
      state: "succeeded",
    },
  });
  expect(
    await Promise.all(
      ["README.md", "draft.txt", "notes.txt", "extra.txt"].map((path) =>
        text(root, path),
      ),
    ),
  ).toEqual(["after turn one\n", "draft\n", "notes\n", "absent"]);
  expect(await list(fixture, session.id)).toMatchObject([
    { id: "1", kind: "turn", turnId: "turn_one" },
    { id: "2", kind: "rewind" },
  ]);
  const replayed = await confirmed(fixture, minted);
  expect(replayed.delivery).toBe("duplicate");
  const branches = await runGit(fixture.repository, [
    "for-each-ref",
    "--format=%(refname)",
    "refs/heads",
    "refs/remotes",
    "refs/tags",
  ]);
  expect(branches).not.toContain("checkpoint");
});

it("undoes a rewind by rewinding to the checkpoint it kept", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  await run(confirm(fixture, await preview(fixture, session.id, "1")));
  expect(await text(root, "README.md")).toBe("fixture\n");

  const back = await previewAs(fixture, {
    checkpointId: "2",
    commandId: "command_back",
    sessionId: session.id,
  });
  expect(back.changes).toEqual([{ change: "modified", path: "README.md" }]);
  const undone = await confirmed(fixture, back);
  expect(undone.kept).toBe("3");
  expect(await text(root, "README.md")).toBe("later\n");
});

it("refuses a confirmation once the worktree changed since its preview", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  const minted = await preview(fixture, session.id, "1");
  await writeFile(join(root, "README.md"), "even later\n", "utf8");

  expect(await refusal(confirm(fixture, minted))).toMatchObject({
    code: "storage_conflict",
    message: expect.stringContaining(
      "changed since the rewind preview",
    ) as unknown,
  });
  expect(await text(root, "README.md")).toBe("even later\n");
});

it(`keeps the newest ${String(SESSION_CHECKPOINTS_KEPT)} checkpoints in a Node-private store, none in the Project's repository, and drops them all with the worktree`, async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await turns(fixture, session.id, {
    before: (index) =>
      writeFile(join(root, "turn.txt"), `turn ${String(index)}\n`, "utf8"),
    count: SESSION_CHECKPOINTS_KEPT + 2,
  });

  const kept = await list(fixture, session.id);
  expect(kept).toHaveLength(SESSION_CHECKPOINTS_KEPT);
  expect([kept.at(0)?.id, kept.at(-1)?.id]).toEqual([
    "3",
    String(SESSION_CHECKPOINTS_KEPT + 2),
  ]);
  const store = storeOf(fixture, session.id);
  expect(await checkpointReferences(store)).toHaveLength(
    SESSION_CHECKPOINTS_KEPT,
  );
  expect(await unreachable(store)).toBe("");
  expect(await checkpointReferences(fixture.repository)).toEqual([]);
  await expect(
    runGit(fixture.repository, ["cat-file", "-e", kept.at(-1)?.revision ?? ""]),
  ).rejects.toThrow();

  const { session: current } = await run(
    fixture.database.showSession(session.id),
  );
  await run(
    executeSessionRequest(services(fixture), {
      method: "session.archive",
      parameters: {
        commandId: "command_archive",
        expectedRevision: current.revision,
        sessionId: session.id,
      },
    }),
  );
  expect(await run(fixture.service.pruneDue)).toBe(1);
  expect(await missing(store)).toBe(true);
});

it("lists only the newest kept checkpoints when the store holds more, as a crash before a trim leaves", async () => {
  const fixture = await open();
  const { session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  const store = storeOf(fixture, session.id);
  const [first] = await checkpointReferences(store);
  const [checkpoint] = await list(fixture, session.id);
  const prefix = first?.slice(0, -1) ?? "";
  await Array.from(
    { length: SESSION_CHECKPOINTS_KEPT },
    (_, index) => index + 2,
  ).reduce(
    (previous, id) =>
      previous.then(() =>
        runGit(store, [
          "update-ref",
          `${prefix}${String(id)}`,
          checkpoint?.revision ?? "",
        ]),
      ),
    Promise.resolve(""),
  );

  const listed = await list(fixture, session.id);

  expect(listed).toHaveLength(SESSION_CHECKPOINTS_KEPT);
  expect([listed.at(0)?.id, listed.at(-1)?.id]).toEqual([
    "2",
    String(SESSION_CHECKPOINTS_KEPT + 1),
  ]);
});

it("refuses to preview a rewind onto an ignored folder where it writes a file, or an ignored file where it writes a folder", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "sub"), "file\n", "utf8");
  await mkdir(join(root, "dir"));
  await writeFile(join(root, "dir", "f.txt"), "in a folder\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await rm(join(root, "sub"));
  await rm(join(root, "dir"), { recursive: true });
  await writeFile(join(root, ".gitignore"), "sub\ndir\n", "utf8");
  await mkdir(join(root, "sub"));
  await writeFile(join(root, "sub", "x.txt"), "ignored work\n", "utf8");
  await writeFile(join(root, "dir"), "ignored work\n", "utf8");

  expect(await refusal(previewRequest(fixture, session.id, "1"))).toMatchObject(
    {
      code: "storage_conflict",
      message: expect.stringContaining("writes: dir and 1 more") as unknown,
    },
  );
  expect(await text(root, "dir")).toBe("ignored work\n");
});

it("refuses to preview a rewind that writes through an ignored link standing where the checkpoint holds a folder", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await mkdir(join(root, "dir"));
  await writeFile(join(root, "dir", "f.txt"), "in a folder\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await rm(join(root, "dir"), { recursive: true });
  const outside = `${root}-outside`;
  await mkdir(outside);
  await writeFile(join(root, ".gitignore"), "dir\n", "utf8");
  await symlink(outside, join(root, "dir"));

  expect(await refusal(previewRequest(fixture, session.id, "1"))).toMatchObject(
    {
      code: "storage_conflict",
      message: expect.stringContaining("writes: dir;") as unknown,
    },
  );
  await expect(stat(join(outside, "f.txt"))).rejects.toThrow();
});

it("rewinds where the worktree replaced the checkpoint's file with a folder the rewind deletes", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "sub"), "a file\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await rm(join(root, "sub"));
  await mkdir(join(root, "sub"));
  await writeFile(join(root, "sub", "index.ts"), "in a folder\n", "utf8");

  await run(confirm(fixture, await preview(fixture, session.id, "1")));

  expect(await text(root, "sub")).toBe("a file\n");
});

it("refuses a rewind onto a folder that holds an ignored file where the checkpoint holds a file, and keeps that file", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "sub"), "a file\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await rm(join(root, "sub"));
  await mkdir(join(root, "sub"));
  await writeFile(join(root, "sub", "index.ts"), "in a folder\n", "utf8");
  await writeFile(join(root, ".gitignore"), "*.log\n", "utf8");
  await writeFile(join(root, "sub", "cache.log"), "ignored work\n", "utf8");

  expect(await refusal(previewRequest(fixture, session.id, "1"))).toMatchObject(
    {
      code: "storage_conflict",
      message: expect.stringContaining("writes: sub/cache.log;") as unknown,
    },
  );
  expect(await text(root, "sub/cache.log")).toBe("ignored work\n");
});

it("rewinds where the worktree replaced the checkpoint's folder with a file the rewind deletes", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await mkdir(join(root, "sub"));
  await writeFile(join(root, "sub", "index.ts"), "in a folder\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await rm(join(root, "sub"), { recursive: true });
  await writeFile(join(root, "sub"), "a file\n", "utf8");

  await run(confirm(fixture, await preview(fixture, session.id, "1")));

  expect(await text(root, "sub/index.ts")).toBe("in a folder\n");
});

const caseInsensitive = async (root: string) =>
  stat(join(root, "FOO.ts")).then(
    () => true,
    () => false,
  );

it("rewinds a case-only rename, where the disk answers for the checkpoint's name with the file the rewind deletes", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "Foo.ts"), "first\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await rm(join(root, "Foo.ts"));
  await writeFile(join(root, "foo.ts"), "renamed\n", "utf8");
  // A case-insensitive disk answers for Foo.ts with foo.ts; elsewhere an
  // ignored second name for the same file stands in for it.
  if (!(await caseInsensitive(root))) {
    await writeFile(join(root, ".gitignore"), "/Foo.ts\n", "utf8");
    await link(join(root, "foo.ts"), join(root, "Foo.ts"));
  }

  await run(confirm(fixture, await preview(fixture, session.id, "1")));

  expect(await text(root, "Foo.ts")).toBe("first\n");
});

it.skipIf(process.platform === "darwin" || process.platform === "win32")(
  "refuses a rewind onto an ignored file whose name differs only in case from a file it deletes",
  async () => {
    const fixture = await open();
    const { root, session } = await codingSession(fixture);
    await writeFile(join(root, "Foo.ts"), "first\n", "utf8");
    await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
    await rm(join(root, "Foo.ts"));
    await writeFile(join(root, "foo.ts"), "renamed\n", "utf8");
    await writeFile(join(root, ".gitignore"), "/Foo.ts\n", "utf8");
    await writeFile(join(root, "Foo.ts"), "ignored work\n", "utf8");

    expect(
      await refusal(previewRequest(fixture, session.id, "1")),
    ).toMatchObject({
      code: "storage_conflict",
      message: expect.stringContaining("writes: Foo.ts;") as unknown,
    });
    expect(await text(root, "Foo.ts")).toBe("ignored work\n");
  },
);

it("refuses a confirmation once an ignored file appeared where the rewind writes, and keeps that file", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "cache.txt"), "checkpointed\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, ".gitignore"), "cache.txt\n", "utf8");
  await rm(join(root, "cache.txt"));
  const minted = await preview(fixture, session.id, "1");
  expect(minted.unsaved).not.toContain("cache.txt");
  await writeFile(join(root, "cache.txt"), "ignored work\n", "utf8");

  expect(await refusal(confirm(fixture, minted))).toMatchObject({
    code: "storage_conflict",
  });
  expect(await text(root, "cache.txt")).toBe("ignored work\n");
});

it.skipIf(process.getuid?.() === 0)(
  "puts the files back and names the checkpoint that keeps them when Git fails part way through a rewind",
  async () => {
    const fixture = await open();
    const { root, session } = await codingSession(fixture);
    await writeFile(join(root, "a.txt"), "one\n", "utf8");
    await mkdir(join(root, "z"));
    await writeFile(join(root, "z", "locked.txt"), "one\n", "utf8");
    await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
    await writeFile(join(root, "a.txt"), "two\n", "utf8");
    await writeFile(join(root, "z", "locked.txt"), "two\n", "utf8");
    const minted = await preview(fixture, session.id, "1");

    // Git can write `a.txt` but no file in `z`, so the rewind fails part way.
    await chmod(join(root, "z"), 0o555);
    const refused = await refusal(confirm(fixture, minted)).finally(() =>
      chmod(join(root, "z"), 0o755),
    );

    expect(refused).toMatchObject({
      code: "repository_invalid",
      message: expect.stringContaining("put its files back") as unknown,
    });
    expect([
      await text(root, "a.txt"),
      await text(root, "z/locked.txt"),
    ]).toEqual(["two\n", "two\n"]);
    expect(await kinds(fixture, session.id)).toEqual(["turn"]);
  },
);

it("refuses a rewind to a checkpoint whose files Git removed from the Project's repository, and changes no file", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  await writeFile(join(root, "notes.txt"), "changed\n", "utf8");
  const minted = await preview(fixture, session.id, "1");
  // The checkpoint borrows the committed `notes.txt`; remove it as `git gc` would after a history rewrite.
  const named = await runGit(fixture.repository, [
    "rev-parse",
    "HEAD:notes.txt",
  ]);
  const blob = named.trim();
  await rm(
    join(
      fixture.repository,
      ".git",
      "objects",
      blob.slice(0, 2),
      blob.slice(2),
    ),
  );

  expect(await refusal(confirm(fixture, minted))).toMatchObject({
    code: "repository_invalid",
    message: expect.stringContaining("lost files") as unknown,
  });
  expect(
    await refusal(
      executeCheckpointRequest(checkpointServices(fixture), {
        method: "session.checkpoint.rewind.preview",
        parameters: {
          checkpointId: "1",
          commandId: "command_again",
          sessionId: session.id,
        },
      }),
    ),
  ).toMatchObject({ code: "repository_invalid" });
  expect([
    await text(root, "README.md"),
    await text(root, "notes.txt"),
  ]).toEqual(["later\n", "changed\n"]);
  expect(await kinds(fixture, session.id)).toEqual(["turn"]);
});

it("skips the checkpoint of a turn whose changed files pass the ceiling", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  // A sparse file: its size passes the ceiling without taking the disk.
  await writeFile(join(root, "large.bin"), "", "utf8");
  await truncate(join(root, "large.bin"), CHECKPOINT_CEILING_BYTES + 1);

  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));

  expect(await list(fixture, session.id)).toEqual([]);
  expect(await missing(storeOf(fixture, session.id))).toBe(true);
});

it("puts the files back and writes no receipt when the Session moves during the rewind", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  const minted = await preview(fixture, session.id, "1");
  const renaming = {
    ...checkpointServices(fixture),
    checkpoints: {
      ...fixture.service.checkpoints,
      rewind: (
        input: Parameters<Fixture["service"]["checkpoints"]["rewind"]>[0],
      ) =>
        fixture.service.checkpoints.rewind(input).pipe(
          Effect.tap(() =>
            executeSessionRequest(services(fixture), {
              method: "session.rename",
              parameters: {
                commandId: "command_rename",
                expectedRevision: minted.expectedRevision,
                sessionId: session.id,
                title: "Renamed",
              },
            }),
          ),
        ),
    },
  };

  expect(
    await refusal(executeCheckpointRequest(renaming, confirmation(minted))),
  ).toMatchObject({
    code: "storage_conflict",
    message: expect.stringContaining(
      "Session changed during the rewind",
    ) as unknown,
  });
  expect(await text(root, "README.md")).toBe("later\n");
});

it("records a rewind that an interruption reaches after its files changed", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  const minted = await preview(fixture, session.id, "1");
  const stores = fixture.database.sessionWorktrees;

  await run(
    Effect.gen(function* () {
      const entered = yield* Deferred.make<true>();
      const gate = yield* Deferred.make<true>();
      const gated = {
        ...checkpointServices(fixture),
        database: {
          ...fixture.database,
          sessionWorktrees: {
            ...stores,
            recordRewind: (input: Parameters<typeof stores.recordRewind>[0]) =>
              Deferred.succeed(entered, true).pipe(
                Effect.andThen(Deferred.await(gate)),
                Effect.andThen(stores.recordRewind(input)),
              ),
          },
        },
      };
      const rewinding = yield* Effect.forkChild(
        executeCheckpointRequest(gated, confirmation(minted)),
      );
      yield* Deferred.await(entered);
      const interrupting = yield* Effect.forkChild(Fiber.interrupt(rewinding));
      // Let the interruption reach the rewind while its receipt waits.
      yield* Effect.sleep("100 millis");
      yield* Deferred.succeed(gate, true);
      yield* Fiber.join(interrupting);
    }),
  );

  expect(await text(root, "README.md")).toBe("fixture\n");
  const replayed = await confirmed(fixture, minted);
  expect(replayed.delivery).toBe("duplicate");
});

it("records the rewind as a session.checkpoint.rewound event of the Session's checkpoints", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  await confirmed(fixture, await preview(fixture, session.id, "1"));

  const database = new DatabaseSync(join(fixture.root, "maia.sqlite"), {
    readOnly: true,
  });
  const events = database
    .prepare(
      `SELECT aggregate_id AS aggregateId, aggregate_type AS aggregateType
         FROM domain_events WHERE event_type = 'session.checkpoint.rewound'`,
    )
    .all();
  database.close();
  expect(events).toEqual([
    { aggregateId: session.id, aggregateType: "session-checkpoint" },
  ]);
});

it("refuses checkpoints of an archived Session and of a Session with no worktree", async () => {
  const fixture = await open();
  const { session } = await codingSession(fixture);
  const { session: current } = await run(
    fixture.database.showSession(session.id),
  );
  await run(
    executeSessionRequest(services(fixture), {
      method: "session.archive",
      parameters: {
        commandId: "command_archive",
        expectedRevision: current.revision,
        sessionId: session.id,
      },
    }),
  );
  const reading = await run(
    executeSessionRequest(services(fixture), {
      method: "session.create",
      parameters: {
        commandId: "command_create_reader",
        connectionId: fixture.connectionId,
        expectedRevision: "0",
        workspaceId: fixture.workspaceId,
      },
    }),
  );
  if (reading.method !== "session.create") throw new Error("Not a create.");

  const refused = await Promise.all(
    [session.id, reading.session.id].map((sessionId) =>
      refusal(
        executeCheckpointRequest(checkpointServices(fixture), {
          method: "session.checkpoint.list",
          parameters: { sessionId },
        }),
      ),
    ),
  );

  expect(refused).toMatchObject([
    {
      code: "configuration_invalid",
      message: expect.stringContaining("archived") as unknown,
    },
    { code: "configuration_invalid" },
  ]);
});

it("rewinds a checkpoint of a thousand files, whose object list passes Git's output cap", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await mkdir(join(root, "many"));
  await Promise.all(
    Array.from({ length: 1000 }, (_, index) =>
      writeFile(
        join(
          root,
          "many",
          `file-${String(index).padStart(4, "0")}-of-a-large-tree.txt`,
        ),
        `${String(index)}\n`,
        "utf8",
      ),
    ),
  );
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");

  const rewound = await confirmed(
    fixture,
    await preview(fixture, session.id, "1"),
  );

  expect(rewound.kept).toBe("2");
  expect(await text(root, "README.md")).toBe("fixture\n");
});

it("refuses a rewind once an ignored folder stands where it writes a committed file, and keeps the folder", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await rm(join(root, "notes.txt"));
  await writeFile(join(root, ".gitignore"), "notes.txt\n", "utf8");
  const minted = await preview(fixture, session.id, "1");
  await mkdir(join(root, "notes.txt"));
  await writeFile(join(root, "notes.txt", "secret.txt"), "secret\n", "utf8");

  expect(await refusal(confirm(fixture, minted))).toMatchObject({
    code: "storage_conflict",
    message: expect.stringContaining("notes.txt") as unknown,
  });
  expect(await text(root, "notes.txt/secret.txt")).toBe("secret\n");
  expect(await refusal(previewRequest(fixture, session.id, "1"))).toMatchObject(
    {
      code: "storage_conflict",
    },
  );
});

it("refuses a rewind once an ignored file appears where it writes inside a new folder, and keeps that file", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await mkdir(join(root, "sub"));
  await writeFile(join(root, "sub", "a.txt"), "a-v1\n", "utf8");
  await writeFile(join(root, "sub", "b.txt"), "b\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, ".gitignore"), "sub/a.txt\n", "utf8");
  await rm(join(root, "sub", "a.txt"));
  const minted = await preview(fixture, session.id, "1");
  expect(minted.unsaved).not.toContain("sub/a.txt");
  await writeFile(join(root, "sub", "a.txt"), "ignored work\n", "utf8");

  expect(await refusal(confirm(fixture, minted))).toMatchObject({
    code: "storage_conflict",
    message: expect.stringContaining("sub/a.txt") as unknown,
  });
  expect(await text(root, "sub/a.txt")).toBe("ignored work\n");
});

it("skips the checkpoint of a turn whose staged files pass the ceiling", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "large.bin"), "", "utf8");
  await truncate(join(root, "large.bin"), CHECKPOINT_CEILING_BYTES + 1);
  await runGit(root, ["add", "large.bin"]);

  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));

  expect(await list(fixture, session.id)).toEqual([]);
});

it("skips the checkpoint of a turn that replaced a committed file with a folder past the ceiling", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await rm(join(root, "notes.txt"));
  await mkdir(join(root, "notes.txt"));
  await writeFile(join(root, "notes.txt", "large.bin"), "", "utf8");
  await truncate(
    join(root, "notes.txt", "large.bin"),
    CHECKPOINT_CEILING_BYTES + 1,
  );

  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));

  expect(await list(fixture, session.id)).toEqual([]);
});

it("refuses to preview a rewind while the worktree's changed files pass the checkpoint ceiling", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "large.bin"), "", "utf8");
  await truncate(join(root, "large.bin"), CHECKPOINT_CEILING_BYTES + 1);

  expect(await refusal(previewRequest(fixture, session.id, "1"))).toMatchObject(
    {
      code: "storage_conflict",
      message: expect.stringContaining("ceiling") as unknown,
    },
  );
});

it("lets a rewind wait for an archive that holds the Session's lock, then refuses it and leaves the worktree to prune", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  const minted = await preview(fixture, session.id, "1");
  const { session: current } = await run(
    fixture.database.showSession(session.id),
  );
  const stores = fixture.database.sessionWorktrees;

  const refused = await run(
    Effect.gen(function* () {
      const entered = yield* Deferred.make<true>();
      const gate = yield* Deferred.make<true>();
      const archiving = {
        ...services(fixture),
        database: {
          ...fixture.database,
          sessionWorktrees: {
            ...stores,
            archive: (input: Parameters<typeof stores.archive>[0]) =>
              Deferred.succeed(entered, true).pipe(
                Effect.andThen(Deferred.await(gate)),
                Effect.andThen(stores.archive(input)),
              ),
          },
        },
      };
      const archived = yield* Effect.forkChild(
        executeSessionRequest(archiving, {
          method: "session.archive",
          parameters: {
            commandId: "command_archive",
            expectedRevision: current.revision,
            sessionId: session.id,
          },
        }),
      );
      yield* Deferred.await(entered);
      const rewinding = yield* Effect.forkChild(
        Effect.flip(confirm(fixture, minted)).pipe(Effect.orDie),
      );
      // Give the rewind the chance to run while the archive waits.
      yield* Effect.sleep("200 millis");
      yield* Deferred.succeed(gate, true);
      // An archive that took the Session's lock twice would never end.
      yield* Fiber.join(archived).pipe(
        Effect.timeout("20 seconds"),
        Effect.orDie,
      );
      return yield* Fiber.join(rewinding);
    }),
  );

  expect(refused).toMatchObject({
    code: "storage_conflict",
    message: expect.stringContaining(
      "changed since the rewind preview",
    ) as unknown,
  });
  expect(await text(root, "README.md")).toBe("later\n");
  expect(await run(fixture.service.pruneDue)).toBe(1);
});

it("refuses a rewind that would replace a nested repository with the checkpoint's file, and keeps the repository's files", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "sub"), "a file\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await rm(join(root, "sub"));
  await nestedRepository(join(root, "sub"));

  expect(await refusal(previewRequest(fixture, session.id, "1"))).toMatchObject(
    {
      code: "storage_conflict",
      message: expect.stringContaining("writes: sub;") as unknown,
    },
  );
  expect(await text(root, "sub/unsaved.txt")).toBe("unsaved\n");
});

it("refuses a rewind that would replace a folder holding a nested repository with the checkpoint's file", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "dir"), "a file\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await rm(join(root, "dir"));
  await nestedRepository(join(root, "dir", "sub"));

  expect(await refusal(previewRequest(fixture, session.id, "1"))).toMatchObject(
    {
      code: "storage_conflict",
      message: expect.stringContaining("writes: dir/sub;") as unknown,
    },
  );
  expect(await text(root, "dir/sub/unsaved.txt")).toBe("unsaved\n");
});

it("previews a rewind without writing to the Session's checkpoint store", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  await writeFile(join(root, "fresh.txt"), "fresh\n", "utf8");
  const store = storeOf(fixture, session.id);
  const before = await looseObjects(store);

  await preview(fixture, session.id, "1");
  await preview(fixture, session.id, "1");

  expect(await looseObjects(store)).toBe(before);
});

it.skipIf(process.getuid?.() === 0)(
  `rewinds to the oldest of ${String(SESSION_CHECKPOINTS_KEPT)} checkpoints without dropping it, and a failed rewind leaves them as they were`,
  async () => {
    const fixture = await open();
    const { root, session } = await codingSession(fixture);
    await writeFile(join(root, "a.txt"), "one\n", "utf8");
    await mkdir(join(root, "z"));
    await writeFile(join(root, "z", "locked.txt"), "one\n", "utf8");
    await turns(fixture, session.id, { count: SESSION_CHECKPOINTS_KEPT });
    await writeFile(join(root, "a.txt"), "two\n", "utf8");
    await writeFile(join(root, "z", "locked.txt"), "two\n", "utf8");
    const ids = await idsOf(fixture, session.id);
    const minted = await preview(fixture, session.id, "1");

    // Git can write `a.txt` but no file in `z`, so the rewind fails part way.
    await chmod(join(root, "z"), 0o555);
    await refusal(confirm(fixture, minted)).finally(() =>
      chmod(join(root, "z"), 0o755),
    );
    expect(await idsOf(fixture, session.id)).toEqual(ids);

    const again = await previewAs(fixture, {
      checkpointId: "1",
      commandId: "command_again",
      sessionId: session.id,
    });
    const done = await confirmed(fixture, again);
    const after = await idsOf(fixture, session.id);
    expect(after).toHaveLength(SESSION_CHECKPOINTS_KEPT);
    expect([after.at(0), after.at(-1)]).toEqual(["1", done.kept]);
    expect(await text(root, "a.txt")).toBe("one\n");
  },
);

it("names the checkpoint that keeps the files when Git fails a rewind and its rollback too", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  const minted = await preview(fixture, session.id, "1");

  const refused = await rewindRefused(
    faultyRewrites(fixture, () => failedRewrite),
    minted,
  );

  expect(refused).toMatchObject({
    code: "repository_invalid",
    message: expect.stringContaining(
      "nor put all its files back; checkpoint 2 keeps",
    ) as unknown,
  });
  expect(await kinds(fixture, session.id)).toEqual(["turn", "rewind"]);
});

it("keeps the checkpoint and names it when Git reports a rollback that left the files rewound", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "README.md"), "later\n", "utf8");
  const minted = await preview(fixture, session.id, "1");
  // The rewind writes the files yet reports a failure; the rollback writes nothing yet reports success.
  const access = faultyRewrites(fixture, (rewrite, real) =>
    rewrite === 1
      ? real.pipe(Effect.andThen(failedRewrite))
      : Effect.succeed({ exitCode: 0, stdout: "" }),
  );

  const refused = await rewindRefused(access, minted);

  expect(refused).toMatchObject({
    code: "repository_invalid",
    message: expect.stringContaining("checkpoint 2 keeps") as unknown,
  });
  expect(await text(root, "README.md")).toBe("fixture\n");
  expect(await kinds(fixture, session.id)).toEqual(["turn", "rewind"]);
});

it("refuses to undo a rewind onto an ignored file where the kept checkpoint writes, and keeps that file", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, "fresh.txt"), "kept work\n", "utf8");
  const done = await confirmed(
    fixture,
    await preview(fixture, session.id, "1"),
  );
  await writeFile(join(root, ".gitignore"), "fresh.txt\n", "utf8");
  await writeFile(join(root, "fresh.txt"), "ignored work\n", "utf8");

  expect(
    await refusal(fixture.service.checkpoints.undo(session.id, done.kept)),
  ).toMatchObject({ code: "storage_conflict" });
  expect(await text(root, "fresh.txt")).toBe("ignored work\n");
});
