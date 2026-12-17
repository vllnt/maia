import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { executeSessionRequest } from "../application/index.js";

import { sessionWorktreePolicy } from "./policy.js";
import type { SetupContainment } from "./setup.js";
import {
  makeCodingFixture,
  makeRoot,
  removeRoot,
  runGit,
} from "./testing/fixture.js";

// Each test runs real Git processes in a fixture repository.
vi.setConfig({ testTimeout: 20_000 });

const setupCommand = ["/bin/sh", "setup.sh"];
const teardownCommand = ["/bin/sh", "teardown.sh"];
/** The teardown leaves its mark in its scratch home, which outlives the worktree in these uncontained runs. */
const marking = 'printf ran > "$HOME/teardown-ran.txt"\n';
const failing = `${marking}exit 3\n`;

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/** How each Project command launched: its arguments and whether the worktree had no write access. */
type Launch = {
  readonly arguments_: readonly string[];
  readonly readOnly: boolean;
};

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

/** Where the Node keeps the Session's checkpoints. */
const checkpointStore = (fixture: Fixture, sessionId: string) =>
  join(
    fixture.root,
    "state",
    "session-checkpoints",
    hash(sessionId).slice(0, 40),
  );

/** Creates a Session with a confirmed setup and one turn's checkpoint; answers it and its store. */
const checkpointed = Effect.fn("checkpointed")(function* (fixture: Fixture) {
  const session = yield* create(fixture);
  yield* confirm(fixture, session.id);
  yield* live(fixture.service.prepare(session.id));
  yield* live(fixture.service.checkpoints.turn(session.id, "turn_one"));
  const store = checkpointStore(fixture, session.id);
  expect(yield* present(store)).toBe(true);
  return { session, store };
});

const present = (path: string) =>
  Effect.promise(() =>
    stat(path).then(
      () => true,
      () => false,
    ),
  );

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

const execFile = promisify(execFileCallback);

/** The teardown starts a sleeper that holds the named pipe open for writing, so the pipe ends when the sleeper dies. */
const sleeperScript = (pipe: string) =>
  `{ printf started; exec sleep 600; } > "${pipe}" &\nwait\n`;

it.effect(
  "stops a hung teardown at its own limit, shorter than setup's, and still removes the worktree",
  () =>
    Effect.gen(function* () {
      const fixture = yield* withTeardown((root) =>
        sleeperScript(join(root, "outside", "sleeper")),
      );
      const pipe = join(fixture.root, "outside", "sleeper");
      yield* Effect.promise(() => execFile("/usr/bin/mkfifo", [pipe]));
      const session = yield* create(fixture);
      yield* confirm(fixture, session.id);
      yield* live(fixture.service.prepare(session.id));
      const root = yield* worktreeRoot(fixture, session.workspaceId);
      yield* archive(fixture, session.id);
      const limit = sessionWorktreePolicy.teardownWallTimeMilliseconds;
      expect(limit).toBeLessThan(
        sessionWorktreePolicy.setupWallTimeMilliseconds,
      );
      const reader = createReadStream(pipe);
      const started = once(reader, "data");
      const ended = once(reader, "end");
      yield* TestClock.setTime(Date.now());
      const sweeping = yield* Effect.forkChild(fixture.service.pruneDue);
      yield* Effect.promise(() => started);

      yield* TestClock.adjust(limit - 1);
      expect(sweeping.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(1);
      const pruned = yield* Fiber.join(sweeping);
      yield* Effect.promise(() => ended);

      expect(pruned).toBe(1);
      expect(yield* present(root)).toBe(false);
      expect(teardownEvents(fixture, session.id)).toEqual([
        expect.objectContaining({
          reasonCode: "timed_out",
          sessionId: session.id,
          state: "failed",
        }),
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a failing teardown still removes the worktree, keeps the work and reports its reason code",
  () =>
    Effect.gen(function* () {
      const fixture = yield* withTeardown(() => failing);
      const session = yield* create(fixture);
      const minted = yield* confirm(fixture, session.id);
      yield* live(fixture.service.prepare(session.id));

      const { pruned, root } = yield* workArchiveAndPrune(fixture, session);

      expect(pruned).toBe(1);
      expect(yield* teardownMark(fixture, session.id)).toBe("ran");
      expect(yield* present(root)).toBe(false);
      expect(yield* keptWork(fixture, session.worktree?.branch ?? "")).toBe(
        "done\n",
      );
      expect(teardownEvents(fixture, session.id)).toEqual([
        {
          reasonCode: "script_failed",
          sessionId: session.id,
          state: "failed",
          teardownDigest: minted.setupDigest,
        },
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps a setup-only digest byte-identical, so a confirmation made before teardowns still holds",
  () =>
    Effect.gen(function* () {
      const fixture = yield* start({});
      const session = yield* create(fixture);

      const minted = yield* preview(fixture, session.id, "command_setup");

      expect(minted.teardown).toBeUndefined();
      expect(minted.setupDigest).toBe(
        hash(
          canonicalJson({
            command: minted.setup.command,
            files: minted.setup.files,
          }),
        ),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps the setup and teardown digest byte-identical without a dev command, and folds a dev command into it",
  () =>
    Effect.gen(function* () {
      const plain = yield* withTeardown();
      const plainSession = yield* create(plain);
      const without = yield* preview(plain, plainSession.id, "command_plain");
      const developmentFixture = yield* start({
        dev: ["/bin/sh", "dev.sh"],
        teardown: teardownCommand,
      });
      const developmentSession = yield* create(developmentFixture);
      const withDevelopment = yield* preview(
        developmentFixture,
        developmentSession.id,
        "command_dev",
      );

      expect(without.dev).toBeUndefined();
      expect(without.setupDigest).toBe(
        hash(
          canonicalJson({
            command: without.setup.command,
            files: without.setup.files,
            teardown: without.teardown,
          }),
        ),
      );
      expect(withDevelopment.dev?.command).toEqual(["/bin/sh", "dev.sh"]);
      expect(withDevelopment.setupDigest).toBe(
        hash(
          canonicalJson({
            command: withDevelopment.setup.command,
            dev: withDevelopment.dev,
            files: withDevelopment.setup.files,
            teardown: withDevelopment.teardown,
          }),
        ),
      );
      expect(withDevelopment.setupDigest).not.toBe(without.setupDigest);
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps the Session's checkpoints when the worktree its teardown left cannot be removed",
  () =>
    Effect.gen(function* () {
      const fixture = yield* withTeardown(
        () => "printf left > left-behind.txt\n",
      );
      const { session, store } = yield* checkpointed(fixture);

      const { pruned, root } = yield* workArchiveAndPrune(fixture, session);

      expect(pruned).toBe(0);
      expect(yield* present(root)).toBe(true);
      expect(yield* present(store)).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect.skipIf(process.getuid?.() === 0)(
  "drops the checkpoints of a worktree already removed on a later sweep when the first drop fails",
  () =>
    Effect.gen(function* () {
      const fixture = yield* withTeardown();
      const { session, store } = yield* checkpointed(fixture);
      const stores = join(fixture.root, "state", "session-checkpoints");
      yield* Effect.promise(() => chmod(stores, 0o555));

      const first = yield* workArchiveAndPrune(fixture, session).pipe(
        Effect.ensuring(Effect.promise(() => chmod(stores, 0o755))),
      );

      expect(first.pruned).toBe(0);
      expect(yield* present(first.root)).toBe(false);
      expect(yield* present(store)).toBe(true);
      expect(yield* prune(fixture)).toBe(1);
      expect(yield* present(store)).toBe(false);
      expect(yield* prune(fixture)).toBe(0);
    }).pipe(Effect.scoped),
);
