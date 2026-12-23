import assert from "node:assert/strict";
import test from "node:test";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  type PresentationDirectoryResult,
} from "@maiaos/sdk";
import { Deferred, Effect, Layer, Ref } from "effect";

import {
  type DirectoryRequest,
  PresentationApi,
  PresentationError,
  type PresentationService,
} from "./service/index.js";
import { type DirectoryState, makeDirectoryView } from "./view.js";

const page = (input: DirectoryRequest): PresentationDirectoryResult => ({
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: input.generation,
  method: "presentation.workspace-directory.show",
  nodeInstanceId: "instance_one",
  releaseQualified: false,
  resources: {
    items: [
      {
        createdAt: "2026-09-20T00:00:00.000Z",
        id: "container_one",
        name: "Personal",
        revision: "1",
        schemaVersion: "maia.container/v1",
        updatedAt: "2026-09-20T00:00:00.000Z",
      },
    ],
    method: "container.list",
  },
  spec: {
    elements: {
      directory: {
        children: ["workspace_0"],
        props: {},
        type: "WorkspaceDirectory",
      },
      ["workspace_0"]: {
        children: [],
        props: { containerId: "container_one", revision: "1" },
        type: "WorkspaceReference",
      },
    },
    root: "directory",
  },
  viewId: input.viewId,
});
const layer = (directory: PresentationService["directory"]) =>
  Layer.succeed(PresentationApi, {
    directory,
    identifier: Effect.succeed("view_one"),
    projects: () => Effect.fail(new PresentationError("unavailable")),
    sessions: () => Effect.fail(new PresentationError("unavailable")),
  });
const observe =
  (ready: Deferred.Deferred<DirectoryState>) => (state: DirectoryState) => {
    if (state.status !== "loading")
      Effect.runSync(Deferred.succeed(ready, state));
  };
void test("directory admits only exact current references and revokes actions on fault", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ready = yield* Deferred.make<DirectoryState>();
      const view = yield* makeDirectoryView(observe(ready));
      yield* view.load();
      const state = yield* Deferred.await(ready);
      assert.equal(state.status, "ready");
      const selected: string[] = [];
      const select = (id: string) => {
        selected.push(id);
      };
      yield* view.select(
        { containerId: "container_one", generation: 0, revision: "1" },
        select,
      );
      yield* view.select(
        { containerId: "container_other", generation: 1, revision: "1" },
        select,
      );
      yield* view.select(
        { containerId: "container_one", generation: 1, revision: "2" },
        select,
      );
      assert.deepEqual(selected, []);
      yield* view.select(
        { containerId: "container_one", generation: 1, revision: "1" },
        select,
      );
      assert.deepEqual(selected, ["container_one"]);
      yield* view.revoke;
      yield* view.load();
      yield* view.select(
        { containerId: "container_one", generation: 1, revision: "1" },
        select,
      );
      assert.deepEqual(selected, ["container_one"]);
      assert.equal((yield* view.read).status, "error");
    }).pipe(
      Effect.provide(layer((input) => Effect.succeed(page(input)))),
      Effect.scoped,
    ),
  ));
void test("a newer generation cancels the prior read and removes stale content", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const started = yield* Deferred.make<boolean>();
      const cancelled = yield* Deferred.make<boolean>();
      const ready = yield* Deferred.make<DirectoryState>();
      const view = yield* makeDirectoryView(observe(ready)).pipe(
        Effect.provide(
          layer((input) =>
            input.generation === 1
              ? Deferred.succeed(started, true).pipe(
                  Effect.andThen(Effect.never),
                  Effect.onInterrupt(() => Deferred.succeed(cancelled, true)),
                )
              : Effect.succeed(page(input)),
          ),
        ),
      );
      yield* view.load();
      yield* Deferred.await(started);
      yield* view.load("cursor_two");
      yield* Deferred.await(cancelled);
      assert.equal((yield* Deferred.await(ready)).generation, 2);
      const selected: string[] = [];
      yield* view.select(
        { containerId: "container_one", generation: 1, revision: "1" },
        (id) => {
          selected.push(id);
        },
      );
      assert.deepEqual(selected, []);
    }).pipe(Effect.scoped),
  ));
void test("malformed and mismatched snapshots fail closed before exposing resources", () =>
  Effect.runPromise(
    Effect.forEach(
      [
        (input: DirectoryRequest) => ({ ...page(input), viewId: "view_other" }),
        (input: DirectoryRequest) => ({
          ...page(input),
          generation: input.generation + 1,
        }),
        (input: DirectoryRequest) => ({
          ...page(input),
          spec: { ...page(input).spec, effects: ["fetch"] },
        }),
      ],
      (change) =>
        Effect.gen(function* () {
          const ready = yield* Deferred.make<DirectoryState>();
          const view = yield* makeDirectoryView(observe(ready));
          yield* view.load();
          const state = yield* Deferred.await(ready);
          assert.equal(state.status, "error");
          assert.equal(state.reason, "invalid");
          assert.equal(state.page, undefined);
        }).pipe(
          Effect.provide(layer((input) => Effect.succeed(change(input)))),
          Effect.scoped,
        ),
    ).pipe(Effect.asVoid),
  ));
void test("scoped closure fences retained controls without closing another view", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ids = yield* Ref.make(0);
      const api = Layer.succeed(PresentationApi, {
        directory: (input: DirectoryRequest) => Effect.succeed(page(input)),
        identifier: Ref.updateAndGet(ids, (n) => n + 1).pipe(
          Effect.map((n) => `view_${String(n)}`),
        ),
        projects: () => Effect.fail(new PresentationError("unavailable")),
        sessions: () => Effect.fail(new PresentationError("unavailable")),
      });
      const bReady = yield* Deferred.make<DirectoryState>();
      const b = yield* makeDirectoryView(observe(bReady)).pipe(
        Effect.provide(api),
      );
      yield* b.load();
      const bState = yield* Deferred.await(bReady);
      const a = yield* Effect.gen(function* () {
        const ready = yield* Deferred.make<DirectoryState>();
        const view = yield* makeDirectoryView(observe(ready));
        yield* view.load();
        assert.notEqual(
          (yield* Deferred.await(ready)).page?.viewId,
          bState.page?.viewId,
        );
        return view;
      }).pipe(Effect.provide(api), Effect.scoped);
      const selected: string[] = [];
      yield* a.select(
        { containerId: "container_one", generation: 1, revision: "1" },
        (id) => {
          selected.push(id);
        },
      );
      assert.equal(selected.length, 0);
      yield* b.select(
        { containerId: "container_one", generation: 1, revision: "1" },
        (id) => {
          selected.push(id);
        },
      );
      assert.deepEqual(selected, ["container_one"]);
    }).pipe(Effect.scoped),
  ));
void test("revocation during the loading notification prevents dispatch", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const dispatched = yield* Ref.make(0);
      let revoke: Effect.Effect<void> = Effect.void;
      const view = yield* makeDirectoryView((state) => {
        if (state.status === "loading") Effect.runSync(revoke);
      }).pipe(
        Effect.provide(
          layer((input) =>
            Ref.update(dispatched, (count) => count + 1).pipe(
              Effect.as(page(input)),
            ),
          ),
        ),
      );
      revoke = view.revoke;
      yield* view.load();
      yield* Effect.yieldNow;
      assert.equal(yield* Ref.get(dispatched), 0);
      assert.equal((yield* view.read).status, "error");
    }).pipe(Effect.scoped),
  ));
void test("read failures expose only a safe reason and allow an explicit retry", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const first = yield* Deferred.make<DirectoryState>();
      const second = yield* Deferred.make<DirectoryState>();
      const view = yield* makeDirectoryView((state) => {
        observe(state.generation === 1 ? first : second)(state);
      });
      yield* view.load();
      assert.equal((yield* Deferred.await(first)).reason, "offline");
      yield* view.load();
      assert.equal((yield* Deferred.await(second)).status, "ready");
    }).pipe(
      Effect.provide(
        layer((input) =>
          input.generation === 1
            ? Effect.fail(new PresentationError("offline"))
            : Effect.succeed(page(input)),
        ),
      ),
      Effect.scoped,
    ),
  ));
