import { rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { EXECUTOR_HOST_ERROR_CODES } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { SetupContainment } from "../setup/index.js";
import {
  approvedDigest,
  command,
  confirmation,
  confirmed,
  create,
  type Fixture,
  NOT_RUN,
  prepare,
  preview,
  ran,
  setupLaunches,
  setupState,
  sha256,
  start,
  startRunning,
  worktreeRoot,
} from "../testing/lifecycle-fixture.js";

const real = "printf real > setup-ran.txt\n";

const edited = "printf edited > setup-ran.txt\n";

/** Makes the worktree's `setup.sh` a link to `real.sh`, as a branch can commit it. */
const linkSetupToReal = (root: string) =>
  Effect.promise(async () => {
    await writeFile(join(root, "real.sh"), real);
    await rm(join(root, "setup.sh"));
    await symlink("real.sh", join(root, "setup.sh"));
  });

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
