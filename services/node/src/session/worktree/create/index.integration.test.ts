import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { makeExecutorRegistry } from "../../../harness/registry/index.js";
import { testRegistration } from "../../../testing/fake-runtimes/index.js";
import { executeSessionRequest } from "../../application/index.js";
import { sessionStartRequestDigest } from "../../storage/record/index.js";
import {
  commitIn,
  completedTurn,
  fixtureWith,
  registeredWorktrees,
  releases,
  roots,
  runtime,
} from "../testing/create-fixture.js";
import { actorId, removeRoot, runGit } from "../testing/fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

/** A started coding Session with two completed turns, committed work and an uncommitted file. */
const forkable = async () => {
  const fixture = await fixtureWith();
  const services = {
    database: fixture.database,
    executors: await Effect.runPromise(
      makeExecutorRegistry([testRegistration(EXECUTOR_IDS.codex, runtime)]),
    ),
    inspector: fixture.inspector,
    runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
    worktrees: fixture.service,
  };
  const created = await Effect.runPromise(
    executeSessionRequest(services, {
      method: "session.create",
      parameters: {
        commandId: "command_source",
        connectionId: fixture.connectionId,
        expectedRevision: "0",
        workspaceId: fixture.workspaceId,
        worktree: { baseRef: "main" },
      },
    }),
  );
  if (created.method !== "session.create") throw new Error("Not a create.");
  const sessionId = created.session.id;
  const start = { commandId: "command_start", expectedRevision: "1" };
  await Effect.runPromise(
    fixture.database.startSession({
      actorId,
      parameters: { ...start, sessionId },
      requestDigest: sessionStartRequestDigest({ ...start, sessionId }),
    }),
  );
  await Effect.runPromise(
    fixture.database.claimQueuedSessionActivation(sessionId),
  );
  await Effect.runPromise(
    fixture.database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: "runtime_session_source",
      runtimeThreadId: "runtime_thread_source",
      sessionId,
    }),
  );
  const first = await completedTurn(fixture, sessionId, "ask one");
  const second = await completedTurn(fixture, sessionId, "ask two");
  const identity = await Effect.runPromise(
    fixture.database.readExecutionWorktreeIdentity(created.session.workspaceId),
  );
  await commitIn(identity.rootPath, "feature.txt", "committed work\n");
  await writeFile(
    join(identity.rootPath, "scratch.txt"),
    "uncommitted\n",
    "utf8",
  );
  return {
    ...fixture,
    rootPath: identity.rootPath,
    services,
    sessionId,
    turns: [first, second] as const,
  };
};

type Forkable = Awaited<ReturnType<typeof forkable>>;

const previewFork = (
  { services, sessionId }: Forkable,
  input: {
    readonly commandId?: string;
    readonly rerun?: { readonly text?: string };
    readonly turnId?: string;
  } = {},
) =>
  Effect.runPromise(
    Effect.result(
      executeSessionRequest(services, {
        method: "session.fork.preview",
        parameters: {
          commandId: input.commandId ?? "command_fork",
          sessionId,
          ...(input.rerun === undefined ? {} : { rerun: input.rerun }),
          ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
        },
      }),
    ),
  );

const previewed = async (fixture: Forkable) => {
  const result = await previewFork(fixture);
  if (result._tag === "Failure") throw result.failure;
  if (result.success.method !== "session.fork.preview")
    throw new Error("Not a preview.");
  return result.success;
};

const previewRefusal = async (fixture: Forkable, turnId: string) => {
  const result = await previewFork(fixture, { turnId });
  if (result._tag === "Success") throw new Error("A refusal was expected.");
  return result.failure;
};

type Previewed = Awaited<ReturnType<typeof previewed>>;

const confirmation = (minted: Previewed) => ({
  checkpoint: minted.checkpoint ?? "",
  commandId: minted.commandId,
  expectedRevision: minted.expectedRevision,
  inputDigest: minted.inputDigest,
  proof: minted.proof,
  sessionId: minted.sessionId,
  turnId: minted.turnId,
  validUntil: minted.validUntil,
});

const confirmFork = (
  { services }: Forkable,
  parameters: ReturnType<typeof confirmation>,
) =>
  Effect.runPromise(
    Effect.result(
      executeSessionRequest(services, {
        method: "session.fork.confirm",
        parameters,
      }),
    ),
  );

const confirmed = async (
  fixture: Forkable,
  parameters: ReturnType<typeof confirmation>,
) => {
  const result = await confirmFork(fixture, parameters);
  if (result._tag === "Failure") throw result.failure;
  if (result.success.method !== "session.fork.confirm")
    throw new Error("Not a fork.");
  return result.success;
};

const confirmRefusal = async (
  fixture: Forkable,
  parameters: ReturnType<typeof confirmation>,
) => {
  const result = await confirmFork(fixture, parameters);
  if (result._tag === "Success") throw new Error("A refusal was expected.");
  return result.failure;
};

const branchTip = async (rootPath: string) => {
  const output = await runGit(rootPath, ["rev-parse", "HEAD"]);
  return output.trim();
};

const maiaBranches = async (fixture: Forkable) => {
  const output = await runGit(fixture.repository, [
    "branch",
    "--list",
    "maia/*",
  ]);
  return output
    .trim()
    .split("\n")
    .map((line) => line.replace(/^[*+ ]+/u, ""));
};

/** Everything a fork must leave as it found it on the source Session. */
const sourceState = async (fixture: Forkable) => ({
  branchTip: await branchTip(fixture.rootPath),
  committed: await readFile(join(fixture.rootPath, "feature.txt"), "utf8"),
  history: await runGit(fixture.rootPath, ["log", "--format=%H %s"]),
  scratch: await readFile(join(fixture.rootPath, "scratch.txt"), "utf8"),
  session: await Effect.runPromise(
    fixture.database.showSession(fixture.sessionId),
  ),
  status: await runGit(fixture.rootPath, ["status", "--porcelain"]),
});

describe("forking a coding Session", () => {
  it("previews the checkpoint and creates nothing", async () => {
    const fixture = await forkable();
    const tip = await branchTip(fixture.rootPath);
    const trees = await registeredWorktrees(fixture);
    const branches = await maiaBranches(fixture);

    const minted = await previewed(fixture);

    expect(minted).toMatchObject({
      checkpoint: tip,
      path: "context-handoff",
      turnId: fixture.turns[1],
    });
    expect(await registeredWorktrees(fixture)).toEqual(trees);
    expect(await maiaBranches(fixture)).toEqual(branches);
  });

  it("gives the fork its own worktree on a new branch at the checkpoint and leaves the source untouched", async () => {
    const fixture = await forkable();
    const before = await sourceState(fixture);
    const minted = await previewed(fixture);

    const forked = await confirmed(fixture, confirmation(minted));

    const { id, labels, workspaceId, worktree } = forked.session;
    expect(worktree).toMatchObject({
      baseRevision: minted.checkpoint,
      state: "active",
    });
    expect(worktree?.branch).not.toBe(before.session.session.worktree?.branch);
    expect(workspaceId).not.toBe(before.session.session.workspaceId);
    const records = await Effect.runPromise(
      Effect.all([
        fixture.database.sessionWorktrees.read(id),
        fixture.database.sessionWorktrees.read(fixture.sessionId),
      ]),
    );
    expect(records[0]?.sourceWorkspaceId).toBe(records[1]?.sourceWorkspaceId);
    expect(records[0]?.sourceWorkspaceId).not.toBe(
      before.session.session.workspaceId,
    );
    const forkIdentity = await Effect.runPromise(
      fixture.database.readExecutionWorktreeIdentity(workspaceId),
    );
    expect(forkIdentity.rootPath).not.toBe(fixture.rootPath);
    expect(
      await readFile(join(forkIdentity.rootPath, "feature.txt"), "utf8"),
    ).toBe("committed work\n");
    expect(await branchTip(forkIdentity.rootPath)).toBe(minted.checkpoint);
    expect(await runGit(forkIdentity.rootPath, ["log", "--format=%H %s"])).toBe(
      before.history,
    );
    expect(await runGit(forkIdentity.rootPath, ["status", "--porcelain"])).toBe(
      "",
    );
    expect(forked.handoff).toBeUndefined();
    expect(labels).toMatchObject({
      ["fork-of"]: fixture.sessionId,
      ["fork-turn"]: fixture.turns[1],
    });
    expect(await registeredWorktrees(fixture)).toHaveLength(3);
    expect(await sourceState(fixture)).toEqual(before);
  });

  it("replays the same receipt and Session for the same command, after the source moved on", async () => {
    const fixture = await forkable();
    const parameters = confirmation(await previewed(fixture));
    const first = await confirmed(fixture, parameters);
    await commitIn(fixture.rootPath, "later.txt", "later\n");

    const retried = await confirmed(fixture, parameters);

    expect(retried).toMatchObject({
      delivery: "duplicate",
      receipt: { receiptId: first.receipt.receiptId },
    });
    expect(retried.session.id).toBe(first.session.id);
    expect(await registeredWorktrees(fixture)).toHaveLength(3);
  });

  it("refuses a confirmation after the source branch moved, creating no worktree", async () => {
    const fixture = await forkable();
    const parameters = confirmation(await previewed(fixture));
    await commitIn(fixture.rootPath, "later.txt", "later\n");
    const trees = await registeredWorktrees(fixture);

    const failure = await confirmRefusal(fixture, parameters);

    expect(failure).toMatchObject({
      code: "storage_conflict",
      message: "The Session's worktree changed since the fork preview.",
      retryable: true,
    });
    expect(await registeredWorktrees(fixture)).toEqual(trees);
    expect(await maiaBranches(fixture)).toHaveLength(1);
  });

  it("refuses the moved branch tip under the old preview's proof, by the digest", async () => {
    const fixture = await forkable();
    const minted = confirmation(await previewed(fixture));
    await commitIn(fixture.rootPath, "later.txt", "later\n");
    const moved = await branchTip(fixture.rootPath);
    expect(moved).not.toBe(minted.checkpoint);
    const trees = await registeredWorktrees(fixture);

    // The tip is current, so the freshness check alone would let it through.
    const failure = await confirmRefusal(fixture, {
      ...minted,
      checkpoint: moved,
    });

    expect(failure).toMatchObject({
      code: "storage_conflict",
      message:
        "The fork confirmation no longer matches its preview or has expired.",
      retryable: false,
    });
    expect(await registeredWorktrees(fixture)).toEqual(trees);
    expect(await maiaBranches(fixture)).toHaveLength(1);
  });

  it("refuses a checkpoint the preview did not mint", async () => {
    const fixture = await forkable();
    const minted = confirmation(await previewed(fixture));

    const failure = await confirmRefusal(fixture, {
      ...minted,
      checkpoint: "0".repeat(40),
    });

    expect(failure.code).toBe("storage_conflict");
    expect(await registeredWorktrees(fixture)).toHaveLength(2);
  });

  it("refuses a fork at a turn the Session lacks and at an earlier turn, which no worktree state backs", async () => {
    const fixture = await forkable();
    const trees = await registeredWorktrees(fixture);

    const absent = await previewRefusal(fixture, "turn_absent");
    const earlier = await previewRefusal(fixture, fixture.turns[0]);

    expect(absent).toMatchObject({ code: "resource_not_found" });
    expect(earlier).toMatchObject({
      code: "command_not_implemented",
      message: expect.stringContaining("forks at its newest turn"),
    });
    expect(await registeredWorktrees(fixture)).toEqual(trees);
  });

  it("refuses to rerun any turn, which needs the tree from before it", async () => {
    const fixture = await forkable();
    const results = await Promise.all(
      [{}, { text: "edited" }].map((rerun) =>
        previewFork(fixture, { rerun, turnId: fixture.turns[1] }),
      ),
    );

    const refusal = {
      _tag: "Failure",
      failure: {
        code: "command_not_implemented",
        message:
          "A coding Session cannot rerun a turn: its worktree keeps no state from before it. Fork it at its newest turn instead.",
      },
    };
    expect(results).toMatchObject([refusal, refusal]);
  });
});
