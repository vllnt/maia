import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { TriggerCreateParameters } from "@maiaos/protocol";
import { Effect, Exit, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { githubKeyRef } from "../secret-store/index.js";
import { seedSessionTestWorkspace } from "../testing/database.js";
import { makeMemorySecretStore } from "../testing/memory-secret-store.js";
import { makeTriggerDatabaseOperations } from "../trigger/index.js";

import { makeGithubClient } from "./client/index.js";
import { encodeAppKey } from "./client/index.js";
import { MAX_HOST_WATCHED_LINKS } from "./client/index.js";
import { makeGithubHostClient } from "./host/index.js";
import type { GithubRequest } from "./records/index.js";
import { requirePullRequestTarget } from "./records/index.js";
import {
  checkRunPayload,
  commentPayload,
  LINKED_AT,
  pullPayload,
} from "./testing/api-fixtures.js";
import { makeFakeGh } from "./testing/fake-gh.js";
import { makeFakeGithub } from "./testing/fake-host.js";
import {
  createConnectionRequest,
  insertQueuedTurn,
  insertSession,
  makeGithubTestStore,
  OPERATOR,
  TEST_APP_KEY_PEM,
  TEST_APP_PUBLIC_KEY,
} from "./testing/store-fixture.js";
import { makePrWatcher, type PrWake } from "./watcher.js";

/**
 * One Node with a GitHub App Connection, a fake GitHub, a fake `gh`, a
 * wake that queues the default trigger's turn, and the trigger operations
 * composed with the pull request target check, as the Node composes them.
 */
const setup = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(LINKED_AT));
  const store = yield* makeGithubTestStore;
  const host = makeFakeGithub(TEST_APP_PUBLIC_KEY);
  const client = yield* makeGithubClient().pipe(Effect.provide(host.layer));
  const gh = makeFakeGh();
  const hostReader = yield* makeGithubHostClient({
    environment: { ["HOME"]: "/home/operator", ["PATH"]: "/usr/bin" },
    hostAuthority: "enabled",
  }).pipe(Effect.provide(gh.layer));
  const secrets = makeMemorySecretStore();
  const wakes: string[] = [];
  const wake: PrWake = (input) =>
    Effect.sync(() => {
      wakes.push(input.text);
      return insertQueuedTurn(store.database, {
        commandId: input.commandIdAt("1"),
        sessionId: input.sessionId,
        text: input.text,
      });
    });
  const run = (request: GithubRequest) =>
    store.operations.executeGithubRequest(OPERATOR, request);
  const created = yield* run(createConnectionRequest());
  if (created.method !== "connection.github.create")
    return yield* Effect.die("The Connection was not created.");
  yield* secrets.put(
    githubKeyRef(created.connection.connectionId),
    yield* encodeAppKey(TEST_APP_KEY_PEM),
  );
  const triggers = makeTriggerDatabaseOperations({
    database: store.database,
    requirePullRequestTarget,
    semaphore: yield* Semaphore.make(1),
  });
  const makeWatcher = makePrWatcher({
    app: { client, secrets },
    host: hostReader,
    store: store.operations,
    wake,
  });
  return {
    ...store,
    connectionId: created.connection.connectionId,
    gh,
    host,
    makeWatcher,
    run,
    triggers,
    wakes,
    watcher: yield* makeWatcher,
  };
});

type Fixture = Effect.Success<typeof setup>;

/** Links pull request `number` to a Session, through the App unless `host`, and watches it when asked. */
const linkPull = (
  fixture: Fixture,
  input: {
    readonly host?: boolean;
    readonly number?: number;
    readonly sessionId?: string;
    readonly watch?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const sessionId = input.sessionId ?? "session_01";
    const number = input.number ?? 7;
    const suffix = `${sessionId}_${String(number)}`;
    const linked = yield* fixture.run({
      method: "pr.link",
      parameters: {
        commandId: `command_link_${suffix}`,
        ...(input.host === true ? {} : { connectionId: fixture.connectionId }),
        number,
        repository: "example-org/example-repo",
        sessionId,
      },
    });
    if (linked.method !== "pr.link") return yield* Effect.die("No link.");
    if (input.watch === true)
      yield* fixture.run({
        method: "pr.watch",
        parameters: {
          allowedAuthors: ["alice"],
          commandId: `command_watch_${suffix}`,
          expectedRevision: "1",
          linkId: linked.link.linkId,
          watching: true,
        },
      });
    return linked.link.linkId;
  });

type PullRequestCreate = Extract<
  TriggerCreateParameters,
  { readonly source: "pull_request" }
>;

/** Arms a `pull_request` trigger for `session_01` as a person. */
const armOn = (
  fixture: Fixture,
  linkId: string,
  input: Partial<PullRequestCreate> & { readonly commandId: string },
) =>
  fixture.triggers.executeTriggerRequest(
    OPERATOR,
    {
      method: "trigger.create",
      parameters: {
        sessionId: "session_01",
        source: "pull_request",
        target: { linkId },
        ...input,
      },
    },
    "person",
  );

const arm = (
  fixture: Fixture,
  linkId: string,
  input: Partial<PullRequestCreate> & { readonly commandId: string },
) =>
  armOn(fixture, linkId, input).pipe(
    Effect.map((result) => {
      if (result.method !== "trigger.create") throw new TypeError("create");
      return result.trigger;
    }),
  );

const codeOf = <TValue>(exit: Exit.Exit<TValue, { readonly code: string }>) =>
  Exit.isFailure(exit)
    ? exit.cause.reasons
        .flatMap((reason) =>
          reason._tag === "Fail" ? [reason.error.code] : [],
        )
        .at(0)
    : undefined;

/** A trigger's fires, oldest first, as topic and event key. */
const firesOf = (database: DatabaseSync, triggerId: string) =>
  database
    .prepare(
      `SELECT topic, event_key AS eventKey FROM trigger_fires
      WHERE trigger_id = ? ORDER BY rowid`,
    )
    .all(triggerId)
    .map((row) => `${String(row.topic)} ${String(row.eventKey)}`);

const stateOf = (database: DatabaseSync, triggerId: string) =>
  database
    .prepare(
      `SELECT state, coalesce(state_reason, '') AS reason FROM triggers
      WHERE trigger_id = ?`,
    )
    .get(triggerId);

const unreadablePull = () =>
  Response.json({ message: "Not Found" }, { status: 404 });

/** The pull request reads the fake GitHub saw, one per poll of a link. */
const pullReads = (fixture: Fixture) =>
  fixture.host.seen.filter(
    ({ method, path }) => method === "GET" && /\/pulls\/\d+$/u.test(path),
  ).length;

const head = pullPayload().head.sha;
const passing = [checkRunPayload({ conclusion: "success", id: 1, name: "a" })];

describe("a pull_request trigger", () => {
  it.effect("reads its link once a tick however many triggers wait on it", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* linkPull(fixture, { watch: true });
      yield* Effect.forEach(["c1", "c2", "c3"], (commandId) =>
        arm(fixture, linkId, { commandId, topics: ["checks.passed"] }),
      );
      const before = pullReads(fixture);
      yield* fixture.watcher.tick;
      expect(pullReads(fixture) - before).toBe(1);
    }),
  );

  it.effect(
    "polls a link no one watches while a trigger waits on it, without waking through the watch",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* linkPull(fixture);
        fixture.host.state.checkRuns = passing;
        yield* fixture.watcher.tick;
        expect(pullReads(fixture)).toBe(0);
        const trigger = yield* arm(fixture, linkId, {
          commandId: "c1",
          topics: ["checks.passed"],
        });
        yield* fixture.watcher.tick;
        expect(pullReads(fixture)).toBe(1);
        expect(firesOf(fixture.database, trigger.triggerId)).toEqual([
          `checks.passed checks_passed:${head}`,
        ]);
        expect(fixture.wakes).toEqual([]);
      }),
  );

  it.effect("fires only on its topics", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* linkPull(fixture, { watch: true });
      const failed = yield* arm(fixture, linkId, {
        commandId: "c1",
        topics: ["checks.failed"],
      });
      const commented = yield* arm(fixture, linkId, {
        commandId: "c2",
        topics: ["comment"],
      });
      fixture.host.state.checkRuns = [
        checkRunPayload({ conclusion: "failure", id: 11, name: "build" }),
      ];
      yield* fixture.watcher.tick;
      expect(firesOf(fixture.database, failed.triggerId)).toEqual([
        "checks.failed check:11",
      ]);
      expect(firesOf(fixture.database, commented.triggerId)).toEqual([]);
      expect(stateOf(fixture.database, failed.triggerId)).toEqual({
        reason: "",
        state: "fired",
      });
    }),
  );

  it.effect(
    "fires at once on a state that already holds, even one the watch already woke for",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* linkPull(fixture, { watch: true });
        fixture.host.state.checkRuns = passing;
        yield* fixture.watcher.tick;
        expect(fixture.wakes).toHaveLength(1);
        yield* TestClock.adjust("1 minute");
        const trigger = yield* arm(fixture, linkId, {
          commandId: "c1",
          topics: ["checks.passed"],
        });
        yield* fixture.watcher.tick;
        expect(firesOf(fixture.database, trigger.triggerId)).toEqual([
          `checks.passed checks_passed:${head}`,
        ]);
        expect(fixture.wakes).toHaveLength(1);
      }),
  );

  it.effect("never fires for a comment written before it was armed", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* linkPull(fixture, { watch: true });
      yield* TestClock.adjust("10 minutes");
      fixture.host.state.issueComments = [
        commentPayload({
          author: "alice",
          body: "Before.",
          createdAt: "2026-11-20T10:05:00.000Z",
          id: 21,
        }),
      ];
      const trigger = yield* arm(fixture, linkId, {
        commandId: "c1",
        repeat: true,
        topics: ["comment"],
      });
      yield* fixture.watcher.tick;
      fixture.host.state.issueComments = [
        ...fixture.host.state.issueComments,
        commentPayload({
          author: "alice",
          body: "After.",
          createdAt: "2026-11-20T10:11:00.000Z",
          id: 22,
        }),
      ];
      yield* fixture.watcher.tick;
      expect(firesOf(fixture.database, trigger.triggerId)).toEqual([
        "comment comment:issue:22",
      ]);
    }),
  );

  it.effect(
    "until merged takes every topic, repeats, and ends with the merge alongside every trigger on the link",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* linkPull(fixture, { watch: true });
        const until = yield* arm(fixture, linkId, {
          commandId: "c1",
          until: "merged",
        });
        const other = yield* arm(fixture, linkId, {
          commandId: "c2",
          topics: ["comment"],
        });
        expect(until).toMatchObject({
          expiresAt: "2026-11-27T10:00:00.000Z",
          maxFires: 100,
          topics: expect.arrayContaining(["merged", "checks.passed"]),
        });
        fixture.host.state.checkRuns = passing;
        yield* fixture.watcher.tick;
        fixture.host.state.pull = pullPayload({
          merged: true,
          state: "closed",
        });
        yield* fixture.watcher.tick;
        yield* fixture.watcher.tick;
        expect(firesOf(fixture.database, until.triggerId)).toEqual([
          `checks.passed checks_passed:${head}`,
          `merged merged:${head}`,
        ]);
        expect(stateOf(fixture.database, until.triggerId)).toEqual({
          reason: "pr_merged",
          state: "fired",
        });
        expect(stateOf(fixture.database, other.triggerId)).toEqual({
          reason: "pr_merged",
          state: "fired",
        });
        expect(fixture.wakes).toHaveLength(2);
      }),
  );

  it.effect("ends on a close with pr_closed", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* linkPull(fixture);
      const trigger = yield* arm(fixture, linkId, {
        commandId: "c1",
        topics: ["checks.failed"],
      });
      fixture.host.state.pull = pullPayload({ state: "closed" });
      yield* fixture.watcher.tick;
      expect(firesOf(fixture.database, trigger.triggerId)).toEqual([]);
      expect(stateOf(fixture.database, trigger.triggerId)).toEqual({
        reason: "pr_closed",
        state: "fired",
      });
    }),
  );

  it.effect(
    "fails with target_unreadable after eight reads in a row find no pull request",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* linkPull(fixture);
        const trigger = yield* arm(fixture, linkId, {
          commandId: "c1",
          topics: ["merged"],
        });
        fixture.host.state.override = {
          pull: unreadablePull,
        };
        yield* Effect.forEach(
          Array.from({ length: 7 }),
          () => fixture.watcher.tick,
        );
        expect(stateOf(fixture.database, trigger.triggerId)).toEqual({
          reason: "",
          state: "armed",
        });
        yield* fixture.watcher.tick;
        expect(stateOf(fixture.database, trigger.triggerId)).toEqual({
          reason: "target_unreadable",
          state: "failed",
        });
        const before = pullReads(fixture);
        yield* fixture.watcher.tick;
        expect(pullReads(fixture)).toBe(before);
      }),
  );

  it.effect(
    "keeps an armed trigger when an unreadable poll races Project archive",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* linkPull(fixture);
        const trigger = yield* arm(fixture, linkId, {
          commandId: "c1",
          topics: ["merged"],
        });
        fixture.host.state.override = { pull: unreadablePull };
        yield* Effect.forEach(
          Array.from({ length: 7 }),
          () => fixture.watcher.tick,
        );
        const readsBeforeArchive = pullReads(fixture);
        expect(readsBeforeArchive).toBe(7);
        fixture.host.state.override = {
          pull: () => {
            fixture.database.exec(
              "UPDATE projects SET archived_at = updated_at WHERE project_id = 'project_01'",
            );
            return unreadablePull();
          },
        };
        yield* fixture.watcher.tick;
        expect(pullReads(fixture)).toBe(readsBeforeArchive + 1);
        yield* fixture.watcher.tick;
        expect(pullReads(fixture)).toBe(readsBeforeArchive + 1);
        expect(stateOf(fixture.database, trigger.triggerId)).toEqual({
          reason: "",
          state: "armed",
        });
      }),
  );

  it.effect("counts the failures in a row: a reading starts them over", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* linkPull(fixture);
      const trigger = yield* arm(fixture, linkId, {
        commandId: "c1",
        topics: ["merged"],
      });
      const missing = {
        pull: unreadablePull,
      };
      fixture.host.state.override = missing;
      yield* Effect.forEach(
        Array.from({ length: 7 }),
        () => fixture.watcher.tick,
      );
      fixture.host.state.override = {};
      yield* fixture.watcher.tick;
      fixture.host.state.override = missing;
      yield* Effect.forEach(
        Array.from({ length: 7 }),
        () => fixture.watcher.tick,
      );
      expect(stateOf(fixture.database, trigger.triggerId)).toEqual({
        reason: "",
        state: "armed",
      });
    }),
  );

  it.effect(
    "fails with pr_unlinked when its link is unlinked, and stops the poll",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* linkPull(fixture);
        const trigger = yield* arm(fixture, linkId, {
          commandId: "c1",
          topics: ["merged"],
        });
        yield* fixture.run({
          method: "pr.unlink",
          parameters: {
            commandId: "command_unlink",
            expectedRevision: "1",
            linkId,
          },
        });
        expect(stateOf(fixture.database, trigger.triggerId)).toEqual({
          reason: "pr_unlinked",
          state: "failed",
        });
        yield* fixture.watcher.tick;
        expect(pullReads(fixture)).toBe(0);
      }),
  );

  it.effect(
    "after a restart fires an event it missed once, and nothing twice",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* linkPull(fixture);
        const trigger = yield* arm(fixture, linkId, {
          commandId: "c1",
          until: "merged",
        });
        fixture.host.state.checkRuns = passing;
        yield* fixture.watcher.tick;
        fixture.host.state.pull = pullPayload({ mergeable: false });
        const restarted = yield* fixture.makeWatcher;
        yield* restarted.tick;
        yield* restarted.tick;
        expect(firesOf(fixture.database, trigger.triggerId)).toEqual([
          `checks.passed checks_passed:${head}`,
          `conflict conflict:${head}`,
        ]);
      }),
  );
});

describe("creating a pull_request trigger", () => {
  it.effect(
    "refuses a link of another Project's Session, an unknown link and an unlinked one alike",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        seedSessionTestWorkspace(fixture.database, {
          projectId: "project_02",
          revision: 1n,
          workspaceId: "workspace_02",
        });
        insertSession(fixture.database, "session_02");
        fixture.database
          .prepare(
            "UPDATE sessions SET workspace_id = 'workspace_02' WHERE session_id = 'session_02'",
          )
          .run();
        const foreign = yield* linkPull(fixture, { sessionId: "session_02" });
        const own = yield* linkPull(fixture, { number: 8 });
        yield* fixture.run({
          method: "pr.unlink",
          parameters: {
            commandId: "command_unlink",
            expectedRevision: "1",
            linkId: own,
          },
        });
        const codes = yield* Effect.forEach(
          [foreign, "prl_unknown", own],
          (linkId, index) =>
            Effect.exit(
              armOn(fixture, linkId, {
                commandId: `c${String(index)}`,
                topics: ["merged"],
              }),
            ),
        );
        expect(codes.map(codeOf)).toEqual([
          "trigger_target_refused",
          "trigger_target_refused",
          "trigger_target_refused",
        ]);
      }),
  );

  it.effect("takes a link of another Session of the same Project", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      insertSession(fixture.database, "session_03");
      const linkId = yield* linkPull(fixture, { sessionId: "session_03" });
      const trigger = yield* arm(fixture, linkId, {
        commandId: "c1",
        topics: ["merged"],
      });
      expect(trigger).toMatchObject({
        maxFires: 1,
        sessionId: "session_01",
        source: "pull_request",
        target: { linkId },
      });
    }),
  );

  it.effect(
    "refuses a link past the host's poll cap, and counts links that triggers alone keep polled",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        insertSession(fixture.database, "session_04");
        const links = yield* Effect.forEach(
          Array.from(
            { length: MAX_HOST_WATCHED_LINKS + 1 },
            (_, index) => index,
          ),
          (index) =>
            linkPull(fixture, {
              host: true,
              number: index + 1,
              sessionId: index < 4 ? "session_01" : "session_04",
            }),
        );
        yield* Effect.forEach(
          links.slice(0, MAX_HOST_WATCHED_LINKS),
          (linkId, index) =>
            arm(fixture, linkId, {
              commandId: `c${String(index)}`,
              topics: ["merged"],
            }),
        );
        const again = yield* arm(fixture, links[0] ?? "", {
          commandId: "c_again",
          topics: ["closed"],
        });
        expect(again.state).toBe("armed");
        const refused = yield* Effect.exit(
          armOn(fixture, links.at(-1) ?? "", {
            commandId: "c_past",
            topics: ["merged"],
          }),
        );
        expect(codeOf(refused)).toBe("trigger_limit_reached");
        const watch = yield* Effect.exit(
          fixture.run({
            method: "pr.watch",
            parameters: {
              allowedAuthors: [],
              commandId: "command_watch_past",
              expectedRevision: "1",
              linkId: links.at(-1) ?? "",
              watching: true,
            },
          }),
        );
        expect(codeOf(watch)).toBe("storage_conflict");
      }),
  );
});
