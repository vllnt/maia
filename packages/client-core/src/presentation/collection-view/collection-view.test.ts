import assert from "node:assert/strict";
import test from "node:test";

import { Deferred, Effect, Option } from "effect";

import type { PresentationError } from "../service/index.js";

import { type CollectionState, makeCollectionView } from "./collection-view.js";

type Page = readonly string[];

type Read = (generation: number) => Effect.Effect<Page, PresentationError>;

const viewOf = (read: Read, merge?: (fresh: Page, current?: Page) => Page) =>
  Effect.gen(function* () {
    const emitted: CollectionState<Page>[] = [];
    const view = yield* makeCollectionView<Page, { generation: number }, never>(
      {
        identifier: Effect.succeed("view"),
        ...(merge === undefined ? {} : { merge }),
        read: ({ generation }) => read(generation),
        selected: () => Option.none(),
      },
      (state) => {
        emitted.push(state);
      },
    );
    return { emitted, view };
  });

/** Lets fibers that are ready run, so a delivery a test provoked has happened. */
const settle = Effect.forEach(
  Array.from({ length: 8 }),
  () => Effect.yieldNow,
  { discard: true },
);

const pagesOf = (emitted: readonly CollectionState<Page>[]) =>
  emitted.flatMap(({ page }) => (page === undefined ? [] : [page.join(",")]));

void test("drops the result of a read that a newer read replaced, even one that outlives its interruption", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const started = yield* Deferred.make<boolean>();
        const release = yield* Deferred.make<boolean>();
        const finished = yield* Deferred.make<boolean>();
        const { emitted, view } = yield* viewOf((generation) =>
          generation === 1
            ? Deferred.succeed(started, true).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(Deferred.succeed(finished, true)),
                Effect.as(["old"]),
                Effect.uninterruptible,
              )
            : Effect.succeed(["new"]),
        );
        yield* view.load();
        yield* Deferred.await(started);
        yield* view.load();
        yield* settle;
        assert.deepEqual((yield* view.read).page, ["new"]);
        yield* Deferred.succeed(release, true);
        yield* Deferred.await(finished);
        yield* settle;
        const state = yield* view.read;
        assert.equal(state.generation, 2);
        assert.equal(state.status, "ready");
        assert.deepEqual(state.page, ["new"]);
        assert.deepEqual(pagesOf(emitted), ["new"]);
      }),
    ),
  ));

void test("settles a fresh page against the page on screen under the gate", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { view } = yield* viewOf(
          () => Effect.succeed(["a"]),
          (fresh, current) => [...new Set([...(current ?? []), ...fresh])],
        );
        yield* view.load();
        yield* settle;
        yield* view.patch((page) => [...page, "b"]);
        yield* view.refresh;
        yield* settle;
        assert.deepEqual((yield* view.read).page, ["a", "b"]);
      }),
    ),
  ));

void test("changes the page in place under the same generation and emits it", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { emitted, view } = yield* viewOf(() => Effect.succeed(["a"]));
        yield* view.patch((page) => [...page, "never"]);
        assert.deepEqual(emitted, []);
        yield* view.load();
        yield* settle;
        const before = yield* view.read;
        yield* view.patch((page) => page);
        assert.equal((yield* view.read).page, before.page);
        yield* view.patch((page) => [...page, "b"]);
        const state = yield* view.read;
        assert.equal(state.generation, before.generation);
        assert.equal(state.status, "ready");
        assert.deepEqual(state.page, ["a", "b"]);
        assert.deepEqual(pagesOf(emitted), ["a", "a,b"]);
      }),
    ),
  ));

void test("a closed view neither changes its page nor emits", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { emitted, view } = yield* Effect.scoped(
        Effect.gen(function* () {
          const made = yield* viewOf(() => Effect.succeed(["a"]));
          yield* made.view.load();
          yield* settle;
          return made;
        }),
      );
      const count = emitted.length;
      yield* view.patch((page) => [...page, "b"]);
      assert.equal(emitted.length, count);
      assert.deepEqual((yield* view.read).page, ["a"]);
    }),
  ));
