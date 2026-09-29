import assert from "node:assert/strict";
import test from "node:test";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  type PresentationProjectListResult,
} from "@maiaos/sdk";
import { Deferred, Effect, Layer } from "effect";

import type { PortfolioProject } from "../portfolio/index.js";

import { makeProjectListView, type ProjectListState } from "./project-view.js";
import {
  PresentationApi,
  PresentationError,
  type PresentationService,
  type ProjectListRequest,
} from "./service.js";

const page = (input: ProjectListRequest): PresentationProjectListResult => ({
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: input.generation,
  method: "presentation.project-list.show",
  nodeInstanceId: "node_one",
  releaseQualified: false,
  viewId: input.viewId,
  ...(input.afterCursor === undefined
    ? {}
    : { membershipCursor: input.afterCursor }),
  resources: {
    container: {
      createdAt: "2026-09-20T00:00:00.000Z",
      id: input.containerId,
      name: "Personal",
      revision: "2",
      schemaVersion: "maia.container/v1",
      updatedAt: "2026-09-20T00:00:00.000Z",
    },
    method: "container.show",
    nextCursor: "cursor_next",
    projects: [{ id: "project_one", name: "Notes", revision: "3" }],
  },
  spec: {
    elements: {
      ["project_0"]: {
        children: [],
        props: { projectId: "project_one", revision: "3" },
        type: "ProjectReference",
      },
      projects: {
        children: ["project_0"],
        props: { containerId: input.containerId, revision: "2" },
        type: "ProjectList",
      },
    },
    root: "projects",
  },
});
const layer = (projects: PresentationService["projects"]) =>
  Layer.succeed(PresentationApi, {
    directory: () => Effect.fail(new PresentationError("unavailable")),
    identifier: Effect.succeed("view_one"),
    projects,
    sessions: () => Effect.fail(new PresentationError("unavailable")),
  });
const observe =
  (ready: Deferred.Deferred<ProjectListState>) => (state: ProjectListState) => {
    if (state.status !== "loading")
      Effect.runSync(Deferred.succeed(ready, state));
  };
const selected = {
  containerId: "container_one",
  containerRevision: "2",
  generation: 1,
  membershipCursor: "cursor_used",
  projectId: "project_one",
  projectRevision: "3",
};
void test("Project selection preserves the page's used cursor and both revisions, rejecting stale closures", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ready = yield* Deferred.make<ProjectListState>();
      const view = yield* makeProjectListView("container_one", observe(ready));
      yield* view.load("cursor_used");
      assert.equal((yield* Deferred.await(ready)).status, "ready");
      const targets: PortfolioProject[] = [];
      const select = (target: PortfolioProject) => {
        targets.push(target);
      };
      yield* Effect.forEach(
        [
          { generation: 0 },
          { containerId: "container_other" },
          { containerRevision: "1" },
          { projectId: "project_other" },
          { projectRevision: "1" },
          { membershipCursor: "cursor_next" },
        ],
        (extra) => view.select({ ...selected, ...extra }, select),
      );
      assert.deepEqual(targets, []);
      yield* view.select(selected, select);
      assert.deepEqual(targets, [
        {
          containerId: "container_one",
          containerRevision: "2",
          membershipCursor: "cursor_used",
          projectId: "project_one",
          projectRevision: "3",
        },
      ]);
      yield* view.load();
      yield* view.select(selected, select);
      assert.equal(targets.length, 1);
      yield* view.revoke;
      yield* view.select(selected, select);
      assert.equal(targets.length, 1);
    }).pipe(
      Effect.provide(layer((input) => Effect.succeed(page(input)))),
      Effect.scoped,
    ),
  ));
void test("Project views reject schema-valid wrong parents, cursors, generations and malformed references", () =>
  Effect.runPromise(
    Effect.forEach(
      [
        (input: ProjectListRequest) =>
          page({ ...input, containerId: "container_other" }),
        (input: ProjectListRequest) =>
          page({ ...input, afterCursor: "cursor_next" }),
        (input: ProjectListRequest) =>
          page({ ...input, generation: input.generation + 1 }),
        (input: ProjectListRequest) => page({ ...input, viewId: "view_other" }),
        (input: ProjectListRequest) => ({ ...page(input), authority: "user" }),
      ],
      (change) =>
        Effect.gen(function* () {
          const ready = yield* Deferred.make<ProjectListState>();
          const view = yield* makeProjectListView(
            "container_one",
            observe(ready),
          );
          yield* view.load("cursor_used");
          const state = yield* Deferred.await(ready);
          assert.equal(state.reason, "invalid");
          assert.equal(state.page, undefined);
        }).pipe(
          Effect.provide(
            layer((input) =>
              Effect.succeed(change(input) as PresentationProjectListResult),
            ),
          ),
          Effect.scoped,
        ),
    ).pipe(Effect.asVoid),
  ));
void test("disposing Project A cancels its pending read; B and a replacement A remain independent", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const started = yield* Deferred.make<boolean>();
      const cancelled = yield* Deferred.make<boolean>();
      const old = yield* Effect.gen(function* () {
        const view = yield* makeProjectListView("container_one", () => {
          throw new Error("Disposed read published");
        });
        return view;
      }).pipe(Effect.provide(layer(() => Effect.never)), Effect.scoped);
      const before: PortfolioProject[] = [];
      yield* old.select(selected, (target) => {
        before.push(target);
      });
      yield* old.load();
      assert.deepEqual(before, []);
      yield* Effect.gen(function* () {
        const view = yield* makeProjectListView("container_one", (state) => {
          assert.equal(state.status, "loading");
        });
        yield* view.load();
        yield* Deferred.await(started);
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
      yield* Effect.forEach(["container_two", "container_one"], (containerId) =>
        Effect.gen(function* () {
          const ready = yield* Deferred.make<ProjectListState>();
          const view = yield* makeProjectListView(
            containerId,
            observe(ready),
          ).pipe(Effect.provide(layer((input) => Effect.succeed(page(input)))));
          yield* view.load();
          assert.equal(
            (yield* Deferred.await(ready)).page?.resources.container.id,
            containerId,
          );
        }),
      );
    }).pipe(Effect.scoped),
  ));
