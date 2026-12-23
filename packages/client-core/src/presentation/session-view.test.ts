import assert from "node:assert/strict";
import test from "node:test";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  type PresentationSessionListResult,
} from "@maiaos/sdk";
import { Deferred, Effect, Layer } from "effect";

import {
  PresentationApi,
  PresentationError,
  type PresentationService,
  type SessionListRequest,
} from "./service/index.js";
import {
  makeSessionListView,
  type SessionListState,
  type SessionTarget,
} from "./session-view.js";

const target = {
  containerId: "container_one",
  containerRevision: "2",
  membershipCursor: "cursor_membership",
  projectId: "project_one",
  projectRevision: "3",
};
const page = (input: SessionListRequest): PresentationSessionListResult => ({
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: input.generation,
  method: "presentation.session-list.show",
  nodeInstanceId: "node_one",
  observations: {
    items: [{ sessionId: "session_one" }],
    observedAt: "2026-09-20T00:00:05.000Z",
    stallAfterSeconds: 180,
  },
  releaseQualified: false,
  resources: {
    items: [
      {
        createdAt: "2026-09-20T00:00:00.000Z",
        id: "session_one",
        projectId: input.target.projectId,
        revision: "4",
        schemaVersion: 4,
        state: "idle",
        updatedAt: "2026-09-20T00:00:00.000Z",
        workspaceId: "workspace_one",
        workspaceRevision: "1",
      },
    ],
    method: "session.list",
    nextCursor: "17",
  },
  spec: {
    elements: {
      ["session_0"]: {
        children: [],
        props: { revision: "4", sessionId: "session_one" },
        type: "SessionReference",
      },
      sessions: {
        children: ["session_0"],
        props: {
          containerId: input.target.containerId,
          containerRevision: input.target.containerRevision,
          projectId: input.target.projectId,
          projectRevision: input.target.projectRevision,
        },
        type: "SessionList",
      },
    },
    root: "sessions",
  },
  target: { ...input.target },
  viewId: input.viewId,
});
const layer = (sessions: PresentationService["sessions"]) =>
  Layer.succeed(PresentationApi, {
    directory: () => Effect.fail(new PresentationError("unavailable")),
    identifier: Effect.succeed("view_one"),
    projects: () => Effect.fail(new PresentationError("unavailable")),
    sessions,
  });
const observe =
  (ready: Deferred.Deferred<SessionListState>) => (state: SessionListState) => {
    if (state.status !== "loading")
      Effect.runSync(Deferred.succeed(ready, state));
  };
void test("Session selection snapshots Project membership and rejects stale scope, revision and generation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ready = yield* Deferred.make<SessionListState>();
      const mutable = { ...target };
      const pending = makeSessionListView(mutable, observe(ready));
      mutable.projectId = "project_mutated";
      const view = yield* pending;
      yield* view.load("12");
      assert.equal((yield* Deferred.await(ready)).status, "ready");
      const choices: SessionTarget[] = [];
      const select = (value: SessionTarget) => {
        choices.push(value);
      };
      const selection = {
        generation: 1,
        revision: "4",
        sessionId: "session_one",
        target,
      };
      yield* Effect.forEach(
        [
          { ...selection, generation: 0 },
          { ...selection, revision: "5" },
          { ...selection, sessionId: "session_other" },
          ...[
            { containerId: "container_other" },
            { containerRevision: "1" },
            { projectId: "project_other" },
            { projectRevision: "1" },
            { membershipCursor: "cursor_next" },
          ].map((extra) => ({ ...selection, target: { ...target, ...extra } })),
        ],
        (value) => view.select(value, select),
      );
      assert.deepEqual(choices, []);
      yield* view.select(selection, select);
      assert.deepEqual(choices, [{ sessionId: "session_one", target }]);
      yield* view.revoke;
      yield* view.select(selection, select);
      assert.equal(choices.length, 1);
    }).pipe(
      Effect.provide(
        layer((input) => {
          assert.equal(input.afterCursor, "12");
          assert.deepEqual(input.target, target);
          return Effect.succeed(page(input));
        }),
      ),
      Effect.scoped,
    ),
  ));
void test("Session view rejects crossed membership, generation, view and foreign resources", () =>
  Effect.runPromise(
    Effect.forEach(
      [
        (input: SessionListRequest) =>
          page({
            ...input,
            target: { ...input.target, projectId: "project_other" },
          }),
        (input: SessionListRequest) =>
          page({
            ...input,
            target: { ...input.target, membershipCursor: "cursor_other" },
          }),
        (input: SessionListRequest) =>
          page({ ...input, generation: input.generation + 1 }),
        (input: SessionListRequest) => page({ ...input, viewId: "view_other" }),
        (input: SessionListRequest) => ({ ...page(input), authority: "user" }),
      ],
      (change) =>
        Effect.gen(function* () {
          const ready = yield* Deferred.make<SessionListState>();
          const view = yield* makeSessionListView(target, observe(ready));
          yield* view.load();
          const state = yield* Deferred.await(ready);
          assert.equal(state.reason, "invalid");
          assert.equal(state.page, undefined);
        }).pipe(
          Effect.provide(
            layer((input) =>
              Effect.succeed(change(input) as PresentationSessionListResult),
            ),
          ),
          Effect.scoped,
        ),
    ).pipe(Effect.asVoid),
  ));
void test("disposing Session view cancels its read and fences retained controls", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const started = yield* Deferred.make<boolean>();
      const cancelled = yield* Deferred.make<boolean>();
      const view = yield* Effect.gen(function* () {
        const owned = yield* makeSessionListView(target, (state) => {
          assert.equal(state.status, "loading");
        });
        yield* owned.load();
        yield* Deferred.await(started);
        return owned;
      }).pipe(
        Effect.provide(
          layer(() =>
            Deferred.succeed(started, true).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Deferred.succeed(cancelled, true).pipe(Effect.asVoid),
              ),
            ),
          ),
        ),
        Effect.scoped,
      );
      yield* Deferred.await(cancelled);
      yield* view.load();
      yield* view.select(
        { generation: 1, revision: "4", sessionId: "session_one", target },
        () => {
          throw new Error("Disposed selection escaped");
        },
      );
    }),
  ));
void test("refresh rereads the same page under a new generation and keeps it shown meanwhile", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const states: SessionListState[] = [];
      const cursors: (string | undefined)[] = [];
      const release = yield* Deferred.make<boolean>();
      const view = yield* makeSessionListView(target, (state) => {
        states.push(state);
      }).pipe(
        Effect.provide(
          layer((input) => {
            cursors.push(input.afterCursor);
            return cursors.length === 1
              ? Effect.succeed(page(input))
              : Deferred.await(release).pipe(Effect.as(page(input)));
          }),
        ),
      );
      yield* view.load("12");
      yield* Effect.yieldNow;
      assert.equal((yield* view.read).status, "ready");
      yield* view.refresh;
      const refreshing = yield* view.read;
      assert.equal(refreshing.status, "loading");
      assert.equal(refreshing.generation, 2);
      assert.equal(refreshing.page?.generation, 1);
      yield* view.refresh;
      assert.equal(cursors.length, 2);
      yield* Deferred.succeed(release, true);
      yield* Effect.yieldNow;
      const refreshed = yield* view.read;
      assert.equal(refreshed.status, "ready");
      assert.equal(refreshed.page?.generation, 2);
      assert.deepEqual(cursors, ["12", "12"]);
      assert.equal(
        states.some((state) => state.status === "loading" && !state.page),
        true,
      );
    }).pipe(Effect.scoped),
  ));
