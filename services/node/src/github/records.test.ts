import { it } from "@effect/vitest";
import { SESSION_PR_AGGREGATE_TYPE } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  listObservationRecords,
  readEventJournalSnapshot,
} from "../events/index.js";

import { PR_LINK_AGGREGATE } from "./contract.js";
import { type WatchedLink, withinHostCap } from "./records.js";
import { PULL_NUMBER, REPOSITORY } from "./testing/api-fixtures.js";
import {
  createConnectionRequest,
  insertSession,
  makeGithubTestStore,
  OPERATOR,
} from "./testing/store-fixture.js";

type Store = Effect.Success<typeof makeGithubTestStore>;

const SESSION = "session_01";

/** What a write answered and the change records it appended, each as its type, ID and revision. */
const observed = <TValue, TError>(
  { database }: Store,
  write: Effect.Effect<TValue, TError>,
) =>
  Effect.gen(function* () {
    const { eventCursor } = readEventJournalSnapshot(database, []);
    const value = yield* write;
    const signals = listObservationRecords(database, {
      afterCursor: eventCursor,
      limit: 16,
    }).map(
      ({ aggregateId, aggregateRevision, aggregateType }) =>
        `${aggregateType} ${aggregateId} ${aggregateRevision}`,
    );
    return [value, signals] as const;
  });

const status = (revision: number) =>
  `${SESSION_PR_AGGREGATE_TYPE} ${SESSION} ${String(revision)}`;

/** An open pull request with `passed` checks, read at a minute of its own. */
const reading = (passed: number, minute: number) => ({
  observation: {
    checks: { failed: 0, passed, pending: 0 },
    headSha: "a".repeat(40),
    mergeable: true,
    observedAt: `2026-10-02T12:0${String(minute)}:00.000Z`,
    state: "open",
  },
});

const watched = (
  linkId: string,
  app?: { readonly connectionId: string },
): WatchedLink => ({
  ...(app === undefined
    ? {}
    : { app: { ...app, appId: 1, installationId: 2 } }),
  link: {
    allowedAuthors: [],
    createdAt: "2026-11-30T10:00:00.000Z",
    linkId,
    number: PULL_NUMBER,
    repository: REPOSITORY,
    revision: "1",
    sessionId: SESSION,
    updatedAt: "2026-11-30T10:00:00.000Z",
    watching: true,
    ...(app === undefined ? {} : { connectionId: app.connectionId }),
  },
});

describe("the links a poll reads", () => {
  it("keeps the first host links up to the cap, in order, and every App link", () => {
    const links = [
      watched("h1"),
      watched("a1", { connectionId: "githubconn_a" }),
      watched("h2"),
      watched("h3"),
      watched("a2", { connectionId: "githubconn_a" }),
    ];
    expect(withinHostCap(links, 2).map(({ link }) => link.linkId)).toEqual([
      "h1",
      "a1",
      "h2",
      "a2",
    ]);
  });
});

describe("pull request change records (OBS-1)", () => {
  it.effect(
    "signals the Session once per link, watch change, changed reading and new wake, and never for a poll that reads the same state",
    () =>
      Effect.gen(function* () {
        const store = yield* makeGithubTestStore;
        const { operations } = store;
        const signalsOf = <TValue, TError>(
          write: Effect.Effect<TValue, TError>,
        ) => Effect.map(observed(store, write), ([, signals]) => signals);

        const created = yield* operations.executeGithubRequest(
          OPERATOR,
          createConnectionRequest(),
        );
        if (created.method !== "connection.github.create")
          return yield* Effect.die("Expected a Connection.");
        const link = operations.executeGithubRequest(OPERATOR, {
          method: "pr.link",
          parameters: {
            commandId: "command_link",
            connectionId: created.connection.connectionId,
            number: PULL_NUMBER,
            repository: REPOSITORY,
            sessionId: SESSION,
          },
        });
        const [linked, first] = yield* observed(store, link);
        if (linked.method !== "pr.link")
          return yield* Effect.die("Expected a link.");
        const { linkId, revision } = linked.link;
        const linkAt = (at: number) =>
          `${PR_LINK_AGGREGATE} ${linkId} ${String(at)}`;
        expect(first).toEqual([status(1), linkAt(1)]);
        expect(yield* signalsOf(link)).toEqual([]);

        const read = (
          outcome: Parameters<typeof operations.recordPrObservation>[1],
        ) => signalsOf(operations.recordPrObservation(linkId, outcome));
        expect(yield* read(reading(1, 0))).toEqual([status(2)]);
        expect(yield* read(reading(1, 1))).toEqual([]);
        expect(yield* read(reading(2, 2))).toEqual([status(3)]);
        expect(yield* read({ pollError: "rate_limited" })).toEqual([status(4)]);
        expect(yield* read({ pollError: "rate_limited" })).toEqual([]);
        expect(yield* read(reading(2, 3))).toEqual([status(5)]);

        const wake = operations.recordPrEvents(linkId, [
          { key: "comment:1", kind: "comment", wake: "delivered" },
        ]);
        expect(yield* signalsOf(wake)).toEqual([status(6)]);
        expect(yield* signalsOf(wake)).toEqual([]);

        const watch = (commandId: string) =>
          operations.executeGithubRequest(OPERATOR, {
            method: "pr.watch",
            parameters: {
              allowedAuthors: [],
              commandId,
              expectedRevision: revision,
              linkId,
              watching: false,
            },
          });
        expect(yield* signalsOf(watch("command_watch_1"))).toEqual([
          status(7),
          linkAt(2),
        ]);
        const [stale, none] = yield* observed(
          store,
          Effect.result(watch("command_watch_2")),
        );
        expect([stale._tag, none]).toEqual(["Failure", []]);
      }),
  );
});

/** Inserts a pull request link row as `pr.link` leaves it. */
const link = (
  { database }: Store,
  row: readonly [string, string, string, number, string],
) =>
  database
    .prepare(
      `INSERT INTO pr_links(link_id, session_id, repository, number,
         allowed_authors_json, watching, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, '[]', 0, 1, ?, ?)`,
    )
    .run(...row, row[4]);

describe("the Session linked to a pull request", () => {
  it.effect(
    "answers the latest link by number of the Workspace's Sessions, matching the repository without regard to case",
    () =>
      Effect.gen(function* () {
        const store = yield* makeGithubTestStore;
        link(store, [
          "link_a",
          "session_01",
          "Example-Org/Example-Repo",
          7,
          "2026-12-01T00:00:00.000Z",
        ]);
        link(store, [
          "link_b",
          "session_02",
          "example-org/example-repo",
          7,
          "2026-12-02T00:00:00.000Z",
        ]);
        link(store, [
          "link_c",
          "session_03",
          "example-org/example-repo",
          8,
          "2026-12-01T00:00:00.000Z",
        ]);
        link(store, [
          "link_d",
          "session_04",
          "example-org/other",
          9,
          "2026-12-01T00:00:00.000Z",
        ]);
        ["session_02", "session_03", "session_04"].forEach((id) => {
          insertSession(store.database, id);
        });
        link(store, [
          "link_e",
          "session_other",
          "example-org/example-repo",
          8,
          "2026-12-03T00:00:00.000Z",
        ]);
        const query = {
          repository: "example-org/EXAMPLE-repo",
          workspaceId: "workspace_01",
        };
        const linked = yield* store.operations.linkedPrSessions({
          ...query,
          numbers: [7, 8, 9, 10],
        });
        expect([...linked]).toEqual([
          [7, "session_02"],
          [8, "session_03"],
        ]);
        expect(
          yield* store.operations.linkedPrSessions({ ...query, numbers: [] }),
        ).toEqual(new Map());
      }),
  );
});
