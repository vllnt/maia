import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { TestClock } from "effect/testing";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import { executeSessionRequest } from "../../application/index.js";
import type { SetupContainment } from "../setup/index.js";

import {
  makeCodingFixture,
  makeRoot,
  removeRoot,
  type RepositoryFiles,
} from "./fixture.js";

export const first = "printf one > setup-ran.txt\n";

export const command = ["/bin/sh", "setup.sh"];

export const committed: RepositoryFiles = [
  ["README.md", "fixture\n"],
  ["setup.sh", first],
];

export const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/** A Node in miniature whose Project runs `setup` before a Session's first launch, under `contain` when given. */
export const openRunning = (
  setup: readonly string[],
  contain?: SetupContainment,
) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const root = await makeRoot();
      const launched: string[] = [];
      const fixture = await makeCodingFixture({
        admitRequest: (request) =>
          Effect.sync(() => {
            launched.push(request.owner.kind);
            return request;
          }),
        ...(contain === undefined ? {} : { contain }),
        committed,
        ignored: [
          [".maia/worktree.json", JSON.stringify({ schemaVersion: 1, setup })],
        ],
        root,
      });
      return { ...fixture, launched, root };
    }),
    (fixture) =>
      Effect.promise(async () => {
        await fixture.release();
        await removeRoot(fixture.root);
      }),
  );

export type Fixture = Effect.Success<ReturnType<typeof openRunning>>;

export const services = (fixture: Fixture) => ({
  database: fixture.database,
  inspector: fixture.inspector,
  runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
  worktrees: fixture.service,
});

/** Creates and starts nothing but the Session and its worktree, on the real clock. */
export const create = (fixture: Fixture, commandId = "command_create_coder") =>
  Effect.promise(async () => {
    const result = await Effect.runPromise(
      executeSessionRequest(services(fixture), {
        method: "session.create",
        parameters: {
          commandId,
          connectionId: fixture.connectionId,
          expectedRevision: "0",
          workspaceId: fixture.workspaceId,
          worktree: { baseRef: "main" },
        },
      }),
    );
    if (result.method !== "session.create") throw new Error("Not a create.");
    return result.session;
  });

/** Runs the Session's setup, as a start does before the first launch, on the real clock and process manager. */
export const prepare = (fixture: Fixture, sessionId: string) =>
  Effect.tryPromise({
    catch: (error) => error as NodeRuntimeError,
    try: () => Effect.runPromise(fixture.service.prepare(sessionId)),
  });

export const worktreeRoot = Effect.fn("worktreeRoot")(function* (
  fixture: Fixture,
  workspaceId: string,
) {
  const identity =
    yield* fixture.database.readExecutionWorktreeIdentity(workspaceId);
  return identity.rootPath;
});

export const preview = Effect.fn("preview")(function* (
  fixture: Fixture,
  sessionId: string,
  commandId = "command_setup",
) {
  const result = yield* executeSessionRequest(services(fixture), {
    method: "session.setup.preview",
    parameters: { commandId, sessionId },
  });
  if (result.method !== "session.setup.preview")
    return yield* Effect.die("A preview was expected.");
  return result;
});

export type Preview = Effect.Success<ReturnType<typeof preview>>;

export const confirmation = (minted: Preview) => ({
  commandId: minted.commandId,
  expectedRevision: minted.expectedRevision,
  inputDigest: minted.inputDigest,
  proof: minted.proof,
  sessionId: minted.sessionId,
  setupDigest: minted.setupDigest,
  validUntil: minted.validUntil,
});

export const confirm = (
  fixture: Fixture,
  parameters: ReturnType<typeof confirmation>,
) =>
  executeSessionRequest(services(fixture), {
    method: "session.setup.confirm",
    parameters,
  });

export const confirmed = Effect.fn("confirmed")(function* (
  fixture: Fixture,
  parameters: ReturnType<typeof confirmation>,
) {
  const result = yield* confirm(fixture, parameters);
  if (result.method !== "session.setup.confirm")
    return yield* Effect.die("A confirm result was expected.");
  return result;
});

export const approvedDigest = (fixture: Fixture) =>
  fixture.database.sessionWorktrees.readSetupApproval(fixture.workspaceId);

export const setupState = Effect.fn("setupState")(function* (
  fixture: Fixture,
  sessionId: string,
) {
  const { session } = yield* fixture.database.showSession(sessionId);
  return session.worktree?.setup;
});

export const NOT_RUN = "the script has not run";

/** What the script wrote into the worktree, or a marker when it wrote nothing. */
export const ran = (root: string) =>
  readFile(join(root, "setup-ran.txt"), "utf8").catch(() => NOT_RUN);

/** Setup commands this Node's process manager launched. */
export const setupLaunches = (fixture: Fixture) =>
  fixture.launched.filter((kind) => kind === "execution-command").length;

export const startRunning = (
  setup: readonly string[],
  contain?: SetupContainment,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.now());
    return yield* openRunning(setup, contain);
  });

export const start = startRunning(command);
