import { writeFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { SESSION_CHECKPOINTS_KEPT } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";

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
  return fixture;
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

it("names in the preview an ignored file the rewind overwrites, since no checkpoint keeps it", async () => {
  const fixture = await open();
  const { root, session } = await codingSession(fixture);
  await writeFile(join(root, "cache.txt"), "checkpointed\n", "utf8");
  await run(fixture.service.checkpoints.turn(session.id, "turn_one"));
  await writeFile(join(root, ".gitignore"), "cache.txt\n", "utf8");
  await writeFile(join(root, "cache.txt"), "ignored work\n", "utf8");

  const minted = await preview(fixture, session.id, "1");

  expect(minted.changes).toEqual(
    expect.arrayContaining([{ change: "added", path: "cache.txt" }]),
  );
  expect(minted.unsaved).toContain("cache.txt");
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

it(`keeps the newest ${String(SESSION_CHECKPOINTS_KEPT)} checkpoints and drops them all with the worktree`, async () => {
  const fixture = await open();
  const { session } = await codingSession(fixture);
  await Array.from(
    { length: SESSION_CHECKPOINTS_KEPT + 2 },
    (_, index) => index,
  ).reduce(
    (previous, index) =>
      previous.then(() =>
        run(
          fixture.service.checkpoints.turn(session.id, `turn_${String(index)}`),
        ),
      ),
    Promise.resolve(),
  );

  const kept = await list(fixture, session.id);
  expect(kept).toHaveLength(SESSION_CHECKPOINTS_KEPT);
  expect([kept.at(0)?.id, kept.at(-1)?.id]).toEqual([
    "3",
    String(SESSION_CHECKPOINTS_KEPT + 2),
  ]);
  const references = () =>
    runGit(fixture.repository, [
      "for-each-ref",
      "--format=%(refname)",
      "refs/maia",
    ]);
  const stored = await references();
  expect(stored.trim().split("\n")).toHaveLength(SESSION_CHECKPOINTS_KEPT);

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
  expect(await references()).toBe("");
});
