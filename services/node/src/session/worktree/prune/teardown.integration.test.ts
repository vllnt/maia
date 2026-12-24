import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import { executeSessionRequest } from "../../application/index.js";
import type { SetupContainment } from "../setup/index.js";
import {
  makeCodingFixture,
  makeRoot,
  removeRoot,
  runGit,
} from "../testing/fixture.js";
import {
  type Launch,
  marking,
  present,
  setupCommand,
  teardownCommand,
} from "../testing/prune-fixture.js";

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/**
 * A Node in miniature whose Project names `setup` and `teardown`; the
 * containment records each launch and runs it as given.
 */
const openProject = (input: {
  readonly dev?: readonly string[];
  readonly teardown?: readonly string[];
  /** The teardown script's text, given the fixture root. */
  readonly teardownScript?: (root: string) => string;
}) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const root = await makeRoot();
      await mkdir(join(root, "outside"));
      const launches: Launch[] = [];
      const contain: SetupContainment = (launch) =>
        Effect.sync(() => {
          launches.push({
            arguments_: launch.arguments_,
            readOnly: launch.readOnlyWorktree === true,
          });
          return {
            arguments_: launch.arguments_,
            executable: launch.executable,
          };
        });
      const fixture = await makeCodingFixture({
        committed: [
          ["README.md", "fixture\n"],
          ["setup.sh", "printf one > setup-ran.txt\n"],
          ["teardown.sh", input.teardownScript?.(root) ?? marking],
          ["dev.sh", "true\n"],
        ],
        contain,
        ignored: [
          [
            ".maia/worktree.json",
            JSON.stringify({
              schemaVersion: 1,
              setup: setupCommand,
              ...(input.teardown === undefined
                ? {}
                : { teardown: input.teardown }),
              ...(input.dev === undefined ? {} : { dev: input.dev }),
            }),
          ],
        ],
        root,
      });
      return { ...fixture, launches, root };
    }),
    (fixture) =>
      Effect.promise(async () => {
        await fixture.release();
        await removeRoot(fixture.root);
      }),
  );

type Fixture = Effect.Success<ReturnType<typeof openProject>>;

const start = (input: Parameters<typeof openProject>[0]) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.now());
    return yield* openProject(input);
  });

const withTeardown = (teardownScript?: (root: string) => string) =>
  start({
    teardown: teardownCommand,
    ...(teardownScript === undefined ? {} : { teardownScript }),
  });

const services = (fixture: Fixture) => ({
  database: fixture.database,
  inspector: fixture.inspector,
  runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
  worktrees: fixture.service,
});

/** Runs a Node request on the real clock, as the Node does. */
const live = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.tryPromise({
    catch: (error) => error as NodeRuntimeError,
    try: () => Effect.runPromise(effect),
  });

const create = (fixture: Fixture) =>
  live(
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
  ).pipe(
    Effect.flatMap((result) =>
      result.method === "session.create"
        ? Effect.succeed(result.session)
        : Effect.die("A create was expected."),
    ),
  );

const preview = (fixture: Fixture, sessionId: string, commandId: string) =>
  live(
    executeSessionRequest(services(fixture), {
      method: "session.setup.preview",
      parameters: { commandId, sessionId },
    }),
  ).pipe(
    Effect.flatMap((result) =>
      result.method === "session.setup.preview"
        ? Effect.succeed(result)
        : Effect.die("A preview was expected."),
    ),
  );

/** Previews the Session's scripts and confirms what the preview showed. */
const confirm = Effect.fn("confirm")(function* (
  fixture: Fixture,
  sessionId: string,
) {
  const minted = yield* preview(fixture, sessionId, "command_setup");
  yield* live(
    executeSessionRequest(services(fixture), {
      method: "session.setup.confirm",
      parameters: {
        commandId: minted.commandId,
        expectedRevision: minted.expectedRevision,
        inputDigest: minted.inputDigest,
        proof: minted.proof,
        sessionId: minted.sessionId,
        setupDigest: minted.setupDigest,
        validUntil: minted.validUntil,
      },
    }),
  );
  return minted;
});

const worktreeRoot = (fixture: Fixture, workspaceId: string) =>
  fixture.database
    .readExecutionWorktreeIdentity(workspaceId)
    .pipe(Effect.map((identity) => identity.rootPath));

/** Stops the Session with its archive, which commits the work to its branch. */
const archive = Effect.fn("archive")(function* (
  fixture: Fixture,
  sessionId: string,
) {
  const { session } = yield* fixture.database.showSession(sessionId);
  yield* live(
    executeSessionRequest(services(fixture), {
      method: "session.archive",
      parameters: {
        commandId: `command_archive_${sessionId}`,
        expectedRevision: session.revision,
        sessionId,
      },
    }),
  );
});

const prune = (fixture: Fixture) => live(fixture.service.pruneDue);

/** The mark the teardown leaves in the Session's scratch home, or `none`. */
const teardownMark = (fixture: Fixture, sessionId: string) =>
  Effect.promise(() =>
    readFile(
      join(
        fixture.root,
        "state",
        "session-worktrees",
        sessionId,
        "tmp",
        "teardown-ran.txt",
      ),
      "utf8",
    ).catch(() => "none"),
  );

const teardownLaunches = (fixture: Fixture) =>
  fixture.launches.filter((launch) => launch.arguments_[0] === "teardown.sh");

/** The teardown records the Session's journal holds, read apart from the Node's own queries. */
const teardownEvents = (fixture: Fixture, sessionId: string) => {
  const raw = new DatabaseSync(join(fixture.root, "maia.sqlite"), {
    readOnly: true,
  });
  try {
    return raw
      .prepare(
        `SELECT payload_json AS payload FROM domain_events
         WHERE aggregate_type = 'session-worktree-teardown'
           AND aggregate_id = ? AND event_type = 'session.teardown.completed'
         ORDER BY global_sequence`,
      )
      .all(sessionId)
      .map(({ payload }) => JSON.parse(String(payload)) as unknown);
  } finally {
    raw.close();
  }
};

/** Writes the Session's work, archives it, then runs one prune sweep. */
const workArchiveAndPrune = Effect.fn("workArchiveAndPrune")(function* (
  fixture: Fixture,
  session: { readonly id: string; readonly workspaceId: string },
) {
  const root = yield* worktreeRoot(fixture, session.workspaceId);
  yield* Effect.promise(() => writeFile(join(root, "work.txt"), "done\n"));
  yield* archive(fixture, session.id);
  expect(yield* teardownMark(fixture, session.id)).toBe("none");
  return { pruned: yield* prune(fixture), root };
});

/** The work the archive committed, read from the Session's kept branch. */
const keptWork = (fixture: Fixture, branch: string) =>
  Effect.promise(() =>
    runGit(fixture.repository, ["show", `${branch}:work.txt`]),
  );

it.effect(
  "runs a confirmed teardown once, read-only, right before the worktree is removed",
  () =>
    Effect.gen(function* () {
      const fixture = yield* withTeardown();
      const session = yield* create(fixture);
      const minted = yield* confirm(fixture, session.id);
      expect(minted.teardown).toEqual({
        command: teardownCommand,
        files: [{ path: "teardown.sh", sha256: sha256(marking) }],
      });
      yield* live(fixture.service.prepare(session.id));

      const { pruned, root } = yield* workArchiveAndPrune(fixture, session);

      expect(pruned).toBe(1);
      expect(yield* teardownMark(fixture, session.id)).toBe("ran");
      expect(teardownLaunches(fixture)).toEqual([
        { arguments_: ["teardown.sh"], readOnly: true },
      ]);
      expect(yield* present(root)).toBe(false);
      expect(yield* keptWork(fixture, session.worktree?.branch ?? "")).toBe(
        "done\n",
      );
      expect(teardownEvents(fixture, session.id)).toEqual([
        {
          sessionId: session.id,
          state: "succeeded",
          teardownDigest: minted.setupDigest,
        },
      ]);
      expect(yield* prune(fixture)).toBe(0);
      expect(teardownLaunches(fixture)).toHaveLength(1);
    }).pipe(Effect.scoped),
);

it.effect(
  "never runs an unconfirmed teardown, reports it and still removes the worktree",
  () =>
    Effect.gen(function* () {
      const fixture = yield* withTeardown();
      const session = yield* create(fixture);

      const { pruned, root } = yield* workArchiveAndPrune(fixture, session);

      expect(pruned).toBe(1);
      expect(teardownLaunches(fixture)).toEqual([]);
      expect(yield* teardownMark(fixture, session.id)).toBe("none");
      expect(yield* present(root)).toBe(false);
      expect(yield* keptWork(fixture, session.worktree?.branch ?? "")).toBe(
        "done\n",
      );
      expect(teardownEvents(fixture, session.id)).toEqual([
        {
          reasonCode: "unconfirmed",
          sessionId: session.id,
          state: "skipped",
        },
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a teardown changed after its confirmation alone invalidates it: it is skipped and the worktree removed",
  () =>
    Effect.gen(function* () {
      const fixture = yield* withTeardown();
      const session = yield* create(fixture);
      const confirmed = yield* confirm(fixture, session.id);
      yield* live(fixture.service.prepare(session.id));
      const root = yield* worktreeRoot(fixture, session.workspaceId);

      yield* Effect.promise(() =>
        writeFile(join(root, "teardown.sh"), "printf changed\n"),
      );
      const edited = yield* preview(fixture, session.id, "command_edited");

      expect(edited.approved).toBe(false);
      expect(edited.setup).toEqual(confirmed.setup);
      expect(edited.setupDigest).not.toBe(confirmed.setupDigest);

      const { pruned } = yield* workArchiveAndPrune(fixture, session);

      expect(pruned).toBe(1);
      expect(teardownLaunches(fixture)).toEqual([]);
      expect(yield* present(root)).toBe(false);
      expect(teardownEvents(fixture, session.id)).toEqual([
        {
          reasonCode: "unconfirmed",
          sessionId: session.id,
          state: "skipped",
        },
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a setup-only confirmation never runs a teardown added after it",
  () =>
    Effect.gen(function* () {
      const fixture = yield* start({});
      const session = yield* create(fixture);
      const confirmed = yield* confirm(fixture, session.id);
      expect(confirmed.teardown).toBeUndefined();
      yield* live(fixture.service.prepare(session.id));
      yield* Effect.promise(() =>
        writeFile(
          join(fixture.repository, ".maia", "worktree.json"),
          JSON.stringify({
            schemaVersion: 1,
            setup: setupCommand,
            teardown: teardownCommand,
          }),
        ),
      );

      const { pruned } = yield* workArchiveAndPrune(fixture, session);

      expect(pruned).toBe(1);
      expect(teardownLaunches(fixture)).toEqual([]);
      expect(teardownEvents(fixture, session.id)).toEqual([
        {
          reasonCode: "unconfirmed",
          sessionId: session.id,
          state: "skipped",
        },
      ]);
    }).pipe(Effect.scoped),
);
