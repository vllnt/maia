import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { executeSessionRequest } from "../../application/index.js";
import {
  approvedDigest,
  command,
  confirm,
  confirmation,
  confirmed,
  create,
  first,
  type Fixture,
  NOT_RUN,
  prepare,
  preview,
  ran,
  services,
  setupLaunches,
  setupState,
  sha256,
  start,
  worktreeRoot,
} from "../testing/lifecycle-fixture.js";

const changed = "printf two > setup-ran.txt\n";

/** The Session's worktree script, edited so its digest differs from the Project's other Session. */
const editScript = (fixture: Fixture, workspaceId: string) =>
  Effect.gen(function* () {
    const root = yield* worktreeRoot(fixture, workspaceId);
    yield* Effect.promise(() => writeFile(join(root, "setup.sh"), changed));
  });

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
