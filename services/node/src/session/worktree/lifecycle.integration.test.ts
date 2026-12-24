import { createHash } from "node:crypto";
import { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { EXECUTOR_HOST_ERROR_CODES } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { executeSessionRequest } from "../application/index.js";

import type { SetupContainment } from "./setup/index.js";
import {
  makeCodingFixture,
  makeRoot,
  removeRoot,
  type RepositoryFiles,
} from "./testing/fixture.js";

// Each test runs real Git processes in a fixture repository.
vi.setConfig({ testTimeout: 20_000 });

const first = "printf one > setup-ran.txt\n";
const changed = "printf two > setup-ran.txt\n";
const command = ["/bin/sh", "setup.sh"];

const committed: RepositoryFiles = [
  ["README.md", "fixture\n"],
  ["setup.sh", first],
];

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/** A Node in miniature whose Project runs `setup` before a Session's first launch, under `contain` when given. */
const openRunning = (setup: readonly string[], contain?: SetupContainment) =>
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

type Fixture = Effect.Success<ReturnType<typeof openRunning>>;

const services = (fixture: Fixture) => ({
  database: fixture.database,
  inspector: fixture.inspector,
  runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
  worktrees: fixture.service,
});

/** Creates and starts nothing but the Session and its worktree, on the real clock. */
const create = (fixture: Fixture, commandId = "command_create_coder") =>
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
const prepare = (fixture: Fixture, sessionId: string) =>
  Effect.tryPromise({
    catch: (error) => error as NodeRuntimeError,
    try: () => Effect.runPromise(fixture.service.prepare(sessionId)),
  });

const worktreeRoot = Effect.fn("worktreeRoot")(function* (
  fixture: Fixture,
  workspaceId: string,
) {
  const identity =
    yield* fixture.database.readExecutionWorktreeIdentity(workspaceId);
  return identity.rootPath;
});

const preview = Effect.fn("preview")(function* (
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

type Preview = Effect.Success<ReturnType<typeof preview>>;

const confirmation = (minted: Preview) => ({
  commandId: minted.commandId,
  expectedRevision: minted.expectedRevision,
  inputDigest: minted.inputDigest,
  proof: minted.proof,
  sessionId: minted.sessionId,
  setupDigest: minted.setupDigest,
  validUntil: minted.validUntil,
});

const confirm = (
  fixture: Fixture,
  parameters: ReturnType<typeof confirmation>,
) =>
  executeSessionRequest(services(fixture), {
    method: "session.setup.confirm",
    parameters,
  });

const confirmed = Effect.fn("confirmed")(function* (
  fixture: Fixture,
  parameters: ReturnType<typeof confirmation>,
) {
  const result = yield* confirm(fixture, parameters);
  if (result.method !== "session.setup.confirm")
    return yield* Effect.die("A confirm result was expected.");
  return result;
});

const approvedDigest = (fixture: Fixture) =>
  fixture.database.sessionWorktrees.readSetupApproval(fixture.workspaceId);

const setupState = Effect.fn("setupState")(function* (
  fixture: Fixture,
  sessionId: string,
) {
  const { session } = yield* fixture.database.showSession(sessionId);
  return session.worktree?.setup;
});

const NOT_RUN = "the script has not run";

/** What the script wrote into the worktree, or a marker when it wrote nothing. */
const ran = (root: string) =>
  readFile(join(root, "setup-ran.txt"), "utf8").catch(() => NOT_RUN);

/** Setup commands this Node's process manager launched. */
const setupLaunches = (fixture: Fixture) =>
  fixture.launched.filter((kind) => kind === "execution-command").length;

const startRunning = (setup: readonly string[], contain?: SetupContainment) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.now());
    return yield* openRunning(setup, contain);
  });

const start = startRunning(command);

it.effect(
  "previews the script and the files it names and records nothing",
  () =>
    Effect.gen(function* () {
      const fixture = yield* start;
      const session = yield* create(fixture);

      const minted = yield* preview(fixture, session.id);

      expect(minted).toMatchObject({
        approved: false,
        expectedRevision: session.revision,
        method: "session.setup.preview",
        sessionId: session.id,
        setup: {
          command,
          files: [{ path: "setup.sh", sha256: sha256(first) }],
        },
      });
      expect(minted.setupDigest).toMatch(/^[a-f0-9]{64}$/u);
      expect(minted.proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      expect(yield* approvedDigest(fixture)).toBeUndefined();
      expect(setupLaunches(fixture)).toBe(0);
    }),
);

it.effect(
  "does not run a new script until a person confirms it, then runs it once",
  () =>
    Effect.gen(function* () {
      const fixture = yield* start;
      const session = yield* create(fixture);
      const root = yield* worktreeRoot(fixture, session.workspaceId);

      const refused = yield* Effect.flip(prepare(fixture, session.id));

      expect(refused.code).toBe("configuration_invalid");
      expect(refused.message).toContain("session.setup.confirm");
      expect(yield* Effect.promise(() => ran(root))).toBe(NOT_RUN);
      expect(setupLaunches(fixture)).toBe(0);
      expect(yield* setupState(fixture, session.id)).toBe("pending");

      const minted = yield* preview(fixture, session.id);
      const result = yield* confirmed(fixture, confirmation(minted));
      expect(result).toMatchObject({
        delivery: "new",
        method: "session.setup.confirm",
        receipt: {
          actorId: "actor_local_user",
          method: "session.setup.confirm",
          target: { id: session.id, type: "session" },
        },
        sessionId: session.id,
        setupDigest: minted.setupDigest,
      });
      expect(yield* approvedDigest(fixture)).toBe(minted.setupDigest);
      expect(
        (yield* preview(fixture, session.id, "command_again")).approved,
      ).toBe(true);

      yield* prepare(fixture, session.id);

      expect(yield* Effect.promise(() => ran(root))).toBe("one");
      expect(setupLaunches(fixture)).toBe(1);
      expect(yield* setupState(fixture, session.id)).toBe("succeeded");
      expect(
        yield* Effect.flip(preview(fixture, session.id, "command_after")),
      ).toMatchObject({ code: "storage_conflict" });
    }),
);

it.effect("waits again when the script changed after its confirmation", () =>
  Effect.gen(function* () {
    const fixture = yield* start;
    const session = yield* create(fixture);
    const root = yield* worktreeRoot(fixture, session.workspaceId);
    const original = yield* preview(fixture, session.id);
    yield* confirmed(fixture, confirmation(original));

    yield* Effect.promise(() => writeFile(join(root, "setup.sh"), changed));
    const refused = yield* Effect.flip(prepare(fixture, session.id));

    expect(refused.code).toBe("configuration_invalid");
    expect(yield* Effect.promise(() => ran(root))).toBe(NOT_RUN);
    expect(setupLaunches(fixture)).toBe(0);
    expect(yield* setupState(fixture, session.id)).toBe("pending");

    const edited = yield* preview(fixture, session.id, "command_edited");
    expect(edited.approved).toBe(false);
    expect(edited.setupDigest).not.toBe(original.setupDigest);
    expect(edited.setup.files).toEqual([
      { path: "setup.sh", sha256: sha256(changed) },
    ]);
    yield* confirmed(fixture, confirmation(edited));
    yield* prepare(fixture, session.id);

    expect(yield* Effect.promise(() => ran(root))).toBe("two");
    expect(yield* approvedDigest(fixture)).toBe(edited.setupDigest);
  }),
);

it.effect(
  "refuses a confirmation of a script that changed since its preview",
  () =>
    Effect.gen(function* () {
      const fixture = yield* start;
      const session = yield* create(fixture);
      const root = yield* worktreeRoot(fixture, session.workspaceId);
      const parameters = confirmation(yield* preview(fixture, session.id));
      yield* Effect.promise(() => writeFile(join(root, "setup.sh"), changed));

      const refused = yield* Effect.flip(confirm(fixture, parameters));

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message: "The setup script changed since its preview.",
        retryable: true,
      });
      expect(yield* approvedDigest(fixture)).toBeUndefined();
    }),
);

it.effect(
  "confirms a Project's script once for every Session that holds it",
  () =>
    Effect.gen(function* () {
      const fixture = yield* start;
      const one = yield* create(fixture);
      yield* confirmed(fixture, confirmation(yield* preview(fixture, one.id)));
      yield* prepare(fixture, one.id);
      const two = yield* create(fixture, "command_create_other");
      const root = yield* worktreeRoot(fixture, two.workspaceId);

      yield* prepare(fixture, two.id);

      expect(yield* Effect.promise(() => ran(root))).toBe("one");
      expect(setupLaunches(fixture)).toBe(2);
    }),
);

it.effect("replays a confirmed script after its preview expires", () =>
  Effect.gen(function* () {
    const fixture = yield* start;
    const session = yield* create(fixture);
    const parameters = confirmation(yield* preview(fixture, session.id));
    const firstResult = yield* confirmed(fixture, parameters);
    yield* TestClock.adjust("31 seconds");

    const retried = yield* confirmed(fixture, parameters);

    expect(retried).toMatchObject({
      delivery: "duplicate",
      receipt: { receiptId: firstResult.receipt.receiptId },
    });
  }),
);

it.effect("refuses an expired preview and records nothing", () =>
  Effect.gen(function* () {
    const fixture = yield* start;
    const session = yield* create(fixture);
    const parameters = confirmation(yield* preview(fixture, session.id));
    yield* TestClock.adjust("31 seconds");

    const refused = yield* Effect.flip(confirm(fixture, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message:
        "The setup confirmation no longer matches its preview or has expired.",
    });
    expect(yield* approvedDigest(fixture)).toBeUndefined();
  }),
);

it.effect(
  "refuses a confirmation that is not what this Node's preview minted",
  () =>
    Effect.gen(function* () {
      const fixture = yield* start;
      const session = yield* create(fixture);
      const minted = confirmation(yield* preview(fixture, session.id));
      const forged = [
        { ...minted, proof: "A".repeat(43) },
        { ...minted, inputDigest: "0".repeat(64) },
        { ...minted, setupDigest: "0".repeat(64) },
        { ...minted, validUntil: "2099-01-01T00:00:00.000Z" },
        { ...minted, commandId: "command_other" },
      ];

      const refused = yield* Effect.forEach(forged, (parameters) =>
        Effect.flip(confirm(fixture, parameters)),
      );

      expect(refused.map(({ code }) => code)).toEqual(
        forged.map(() => "storage_conflict"),
      );
      expect(yield* approvedDigest(fixture)).toBeUndefined();
    }),
);

it.effect("refuses a confirmation after the Session moved on", () =>
  Effect.gen(function* () {
    const fixture = yield* start;
    const session = yield* create(fixture);
    const parameters = confirmation(yield* preview(fixture, session.id));
    yield* executeSessionRequest(services(fixture), {
      method: "session.rename",
      parameters: {
        commandId: "command_rename",
        expectedRevision: session.revision,
        sessionId: session.id,
        title: "Renamed",
      },
    });

    const refused = yield* Effect.flip(confirm(fixture, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message: "The Session changed since the setup preview.",
      retryable: true,
    });
    expect(yield* approvedDigest(fixture)).toBeUndefined();
  }),
);

const real = "printf real > setup-ran.txt\n";
const edited = "printf edited > setup-ran.txt\n";

/** Makes the worktree's `setup.sh` a link to `real.sh`, as a branch can commit it. */
const linkSetupToReal = (root: string) =>
  Effect.promise(async () => {
    await writeFile(join(root, "real.sh"), real);
    await rm(join(root, "setup.sh"));
    await symlink("real.sh", join(root, "setup.sh"));
  });

it.effect(
  "waits again when the file behind a linked script changed after its confirmation",
  () =>
    Effect.gen(function* () {
      const fixture = yield* start;
      const session = yield* create(fixture);
      const root = yield* worktreeRoot(fixture, session.workspaceId);
      yield* linkSetupToReal(root);
      const original = yield* preview(fixture, session.id);
      expect(original.setup.files).toEqual([
        { path: "setup.sh", sha256: sha256(real) },
      ]);
      yield* confirmed(fixture, confirmation(original));

      yield* Effect.promise(() => writeFile(join(root, "real.sh"), edited));
      const refused = yield* Effect.flip(prepare(fixture, session.id));

      expect(refused.code).toBe("configuration_invalid");
      expect(refused.message).toContain("session.setup.confirm");
      expect(yield* Effect.promise(() => ran(root))).toBe(NOT_RUN);
      expect(setupLaunches(fixture)).toBe(0);
      expect(yield* setupState(fixture, session.id)).toBe("pending");

      const again = yield* preview(fixture, session.id, "command_edited");
      expect(again.approved).toBe(false);
      expect(again.setupDigest).not.toBe(original.setupDigest);
      expect(again.setup.files).toEqual([
        { path: "setup.sh", sha256: sha256(edited) },
      ]);
      yield* confirmed(fixture, confirmation(again));
      yield* prepare(fixture, session.id);

      expect(yield* Effect.promise(() => ran(root))).toBe("edited");
    }),
);

it.effect(
  "refuses a script reached through /proc at the preview and at the start, and runs nothing",
  () =>
    Effect.gen(function* () {
      const fixture = yield* startRunning([
        "/bin/sh",
        "/proc/self/cwd/setup.sh",
      ]);
      const session = yield* create(fixture);
      const root = yield* worktreeRoot(fixture, session.workspaceId);

      const refusals = [
        yield* Effect.flip(preview(fixture, session.id)),
        yield* Effect.flip(prepare(fixture, session.id)),
      ];

      refusals.forEach((refused) => {
        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain("a /proc path");
        expect(refused.message).toContain("Put the commands in a script file");
      });
      expect(yield* Effect.promise(() => ran(root))).toBe(NOT_RUN);
      expect(setupLaunches(fixture)).toBe(0);
      expect(yield* setupState(fixture, session.id)).toBe("pending");
      expect(yield* approvedDigest(fixture)).toBeUndefined();
    }),
);

it.effect(
  "refuses a command that only names a script inside a shell string at the preview and at the start, and runs nothing",
  () =>
    Effect.gen(function* () {
      const fixture = yield* startRunning(["/bin/sh", "-c", "sh setup.sh"]);
      const session = yield* create(fixture);
      const root = yield* worktreeRoot(fixture, session.workspaceId);

      const refusals = [
        yield* Effect.flip(preview(fixture, session.id)),
        yield* Effect.flip(prepare(fixture, session.id)),
      ];

      refusals.forEach((refused) => {
        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain("names no script file");
        expect(refused.message).toContain("Put the commands in a script file");
      });
      expect(yield* Effect.promise(() => ran(root))).toBe(NOT_RUN);
      expect(setupLaunches(fixture)).toBe(0);
      expect(yield* setupState(fixture, session.id)).toBe("pending");
      expect(yield* approvedDigest(fixture)).toBeUndefined();
    }),
);

/** The digest the Session's setup result keeps, read apart from the Node's own queries. */
const recordedDigest = (fixture: Fixture, sessionId: string) => {
  const raw = new DatabaseSync(join(fixture.root, "maia.sqlite"), {
    readOnly: true,
  });
  try {
    return raw
      .prepare(
        "SELECT setup_digest AS digest FROM session_worktrees WHERE session_id = ?",
      )
      .get(sessionId)?.digest;
  } finally {
    raw.close();
  }
};

it.effect(
  "keeps the digest of the script that ran with the Session's setup result",
  () =>
    Effect.gen(function* () {
      const fixture = yield* start;
      const session = yield* create(fixture);
      const minted = yield* preview(fixture, session.id);
      expect(recordedDigest(fixture, session.id)).toBeNull();
      yield* confirmed(fixture, confirmation(minted));

      yield* prepare(fixture, session.id);

      expect(recordedDigest(fixture, session.id)).toBe(minted.setupDigest);
    }),
);

it.effect("keeps the digest of a script that ran and failed", () =>
  Effect.gen(function* () {
    const fixture = yield* start;
    const session = yield* create(fixture);
    const root = yield* worktreeRoot(fixture, session.workspaceId);
    yield* Effect.promise(() => writeFile(join(root, "setup.sh"), "exit 3\n"));
    const minted = yield* preview(fixture, session.id);
    yield* confirmed(fixture, confirmation(minted));

    const failure = yield* Effect.flip(prepare(fixture, session.id));

    expect(failure.message).toContain("exited with code 3");
    expect(setupLaunches(fixture)).toBe(1);
    expect(yield* setupState(fixture, session.id)).toBe("failed");
    expect(recordedDigest(fixture, session.id)).toBe(minted.setupDigest);
  }),
);

it.effect(
  "records no digest for a setup refused before its process existed",
  () =>
    Effect.gen(function* () {
      const refusal: SetupContainment = () =>
        Effect.fail(
          makeNodeRuntimeError(
            EXECUTOR_HOST_ERROR_CODES.bubblewrap,
            "No bubblewrap on this host.",
          ),
        );
      const fixture = yield* startRunning(command, refusal);
      const session = yield* create(fixture);
      const minted = yield* preview(fixture, session.id);
      yield* confirmed(fixture, confirmation(minted));

      const refused = yield* Effect.flip(prepare(fixture, session.id));

      expect(refused.code).toBe(EXECUTOR_HOST_ERROR_CODES.bubblewrap);
      expect(setupLaunches(fixture)).toBe(0);
      expect(yield* setupState(fixture, session.id)).toBe("failed");
      expect(recordedDigest(fixture, session.id)).toBeNull();
    }),
);

/** The Session's worktree script, edited so its digest differs from the Project's other Session. */
const editScript = (fixture: Fixture, workspaceId: string) =>
  Effect.gen(function* () {
    const root = yield* worktreeRoot(fixture, workspaceId);
    yield* Effect.promise(() => writeFile(join(root, "setup.sh"), changed));
  });

it.effect(
  "does not let a confirmation minted before another Session's overwrite what that one confirmed",
  () =>
    Effect.gen(function* () {
      const fixture = yield* start;
      const one = yield* create(fixture);
      const two = yield* create(fixture, "command_create_other");
      yield* editScript(fixture, two.workspaceId);
      const mintedOne = yield* preview(fixture, one.id, "command_setup_one");
      const mintedTwo = yield* preview(fixture, two.id, "command_setup_two");
      expect(mintedTwo.setupDigest).not.toBe(mintedOne.setupDigest);
      yield* confirmed(fixture, confirmation(mintedOne));

      const refused = yield* Effect.flip(
        confirm(fixture, confirmation(mintedTwo)),
      );

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The setup confirmation no longer matches its preview or has expired.",
      });
      expect(yield* approvedDigest(fixture)).toBe(mintedOne.setupDigest);

      const again = yield* preview(fixture, two.id, "command_setup_again");
      expect(again.approved).toBe(false);
      yield* confirmed(fixture, confirmation(again));
      expect(yield* approvedDigest(fixture)).toBe(mintedTwo.setupDigest);
    }),
);

it.effect("binds a confirmation to the Session's Project", () =>
  Effect.gen(function* () {
    const fixture = yield* start;
    const session = yield* create(fixture);
    const minted = yield* preview(fixture, session.id);
    const inOtherProject = {
      ...services(fixture),
      database: {
        ...fixture.database,
        sessionWorktrees: {
          ...fixture.database.sessionWorktrees,
          read: (sessionId: string) =>
            fixture.database.sessionWorktrees
              .read(sessionId)
              .pipe(
                Effect.map((record) =>
                  record === undefined
                    ? undefined
                    : { ...record, sourceWorkspaceId: "workspace_other" },
                ),
              ),
        },
      },
      worktrees: {
        ...fixture.service,
        reviewSetup: (sessionId: string) =>
          fixture.service.reviewSetup(sessionId).pipe(
            Effect.map((review) => ({
              ...review,
              sourceWorkspaceId: "workspace_other",
            })),
          ),
      },
    };

    const other = yield* executeSessionRequest(inOtherProject, {
      method: "session.setup.preview",
      parameters: { commandId: "command_setup", sessionId: session.id },
    });
    const refused = yield* Effect.flip(
      executeSessionRequest(inOtherProject, {
        method: "session.setup.confirm",
        parameters: confirmation(minted),
      }),
    );

    expect(other.method).toBe("session.setup.preview");
    expect(other).toMatchObject({ setupDigest: minted.setupDigest });
    expect(other).not.toMatchObject({ inputDigest: minted.inputDigest });
    expect(refused).toMatchObject({ code: "storage_conflict" });
    expect(yield* approvedDigest(fixture)).toBeUndefined();
  }),
);
