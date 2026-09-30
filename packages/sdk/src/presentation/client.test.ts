import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const parameters = {
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 2,
  page: { limit: 1 },
  viewId: "view_one",
} as const;
const result = {
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 2,
  method: "presentation.workspace-directory.show",
  nodeInstanceId: "instance_one",
  releaseQualified: false,
  resources: { items: [], method: "container.list" },
  spec: {
    elements: {
      directory: { children: [], props: {}, type: "WorkspaceDirectory" },
    },
    root: "directory",
  },
  viewId: "view_one",
};
const sessionScope = {
  containerId: "container_one",
  containerRevision: "2",
  projectId: "project_one",
  projectRevision: "3",
};
const sessionParameters = {
  ...parameters,
  page: { afterCursor: "0", limit: 1, projectId: sessionScope.projectId },
  target: { ...sessionScope, membershipCursor: "cursor_membership" },
};
const sessionResult = {
  ...result,
  method: "presentation.session-list.show",
  observations: {
    items: [],
    observedAt: "2026-09-20T00:00:05.000Z",
    stallAfterSeconds: 180,
  },
  resources: { items: [], method: "session.list" },
  spec: {
    elements: {
      sessions: { children: [], props: sessionScope, type: "SessionList" },
    },
    root: "sessions",
  },
  target: sessionParameters.target,
};
const clientFor = (
  value: unknown,
  capture?: (payload: unknown, signal?: AbortSignal) => void,
) =>
  createLocalNodeClient({
    request: (envelope, options) =>
      Effect.runPromise(
        Effect.sync(() => {
          capture?.(envelope.payload, options?.signal);
          return {
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_one",
            payload: { ok: true, result: value },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          };
        }),
      ),
  });

void test("Session presentation snapshots membership scope and forwards cancellation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const controller = new AbortController();
      const input = {
        ...sessionParameters,
        page: { ...sessionParameters.page },
        target: { ...sessionParameters.target },
      };
      const client = clientFor(sessionResult, (payload, signal) => {
        assert.deepEqual(payload, {
          method: sessionResult.method,
          parameters: sessionParameters,
        });
        assert.equal(signal, controller.signal);
        input.target.projectRevision = "9";
        input.target.membershipCursor = "cursor_other";
        input.page.projectId = "project_other";
      });
      assert.deepEqual(
        yield* Effect.tryPromise(() =>
          client.showSessionList(input, {
            messageId: "request_sessions",
            signal: controller.signal,
          }),
        ),
        sessionResult,
      );
    }),
  ));
void test("Session presentation rejects mismatched target and cursor on schema-valid results", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          {
            target: {
              ...sessionResult.target,
              membershipCursor: "cursor_other",
            },
          },
          { generation: 3 },
          { viewId: "view_other" },
          {
            spec: {
              ...sessionResult.spec,
              elements: {
                sessions: {
                  children: [],
                  props: { ...sessionScope, projectRevision: "4" },
                  type: "SessionList",
                },
              },
            },
            target: { ...sessionResult.target, projectRevision: "4" },
          },
        ],
        (extra) =>
          Effect.gen(function* () {
            const outcome = yield* Effect.tryPromise(() =>
              clientFor({ ...sessionResult, ...extra }).showSessionList(
                sessionParameters,
                { messageId: "request_sessions" },
              ),
            ).pipe(Effect.result);
            assert.equal(outcome._tag, "Failure");
          }),
      );
    }),
  ));
void test("presentation SDK preserves exact inputs, output and cancellation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const controller = new AbortController();
      const captured: unknown[] = [];
      const client = clientFor(result, (payload, signal) => {
        captured.push(payload);
        assert.equal(signal, controller.signal);
      });
      const output = yield* Effect.tryPromise(() =>
        client.showWorkspaceDirectory(parameters, {
          messageId: "request_one",
          signal: controller.signal,
        }),
      );
      assert.deepEqual(output, result);
      assert.deepEqual(captured, [{ method: result.method, parameters }]);
    }),
  ));
void test("presentation SDK rejects wrong generation, view, unknown components and fabricated authority", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          { ...result, catalogDigest: "sha256:" + "0".repeat(64) },
          { ...result, generation: 3 },
          { ...result, viewId: "view_other" },
          { ...result, authority: "user" },
          {
            ...result,
            spec: {
              ...result.spec,
              elements: {
                directory: { children: [], props: {}, type: "Unknown" },
              },
            },
          },
        ],
        (value) =>
          Effect.gen(function* () {
            const outcome = yield* Effect.tryPromise(() =>
              clientFor(value).showWorkspaceDirectory(parameters, {
                messageId: "request_one",
              }),
            ).pipe(Effect.result);
            assert.equal(outcome._tag, "Failure");
          }),
      );
    }),
  ));
void test("presentation SDK keeps original correlation after caller mutation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const input = {
        ...parameters,
        generation: 2,
        page: { limit: 1 },
        viewId: "view_one",
      };
      const client = clientFor(result, () => {
        input.generation = 3;
        input.viewId = "view_other";
        input.page.limit = 100;
      });
      const output = yield* Effect.tryPromise(() =>
        client.showWorkspaceDirectory(input, { messageId: "request_one" }),
      );
      assert.deepEqual(output, result);
    }),
  ));

void test("presentation SDK does not accept a response matching mutated inputs", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const input = { ...parameters, page: { limit: 1 }, viewId: "view_one" };
      const client = clientFor({ ...result, viewId: "view_other" }, () => {
        input.viewId = "view_other";
      });
      const outcome = yield* Effect.tryPromise(() =>
        client.showWorkspaceDirectory(input, { messageId: "request_one" }),
      ).pipe(Effect.result);
      assert.equal(outcome._tag, "Failure");
    }),
  ));

void test("presentation SDK snapshots the nested page bound", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const input = { ...parameters, page: { limit: 1 } };
      const items = ["container_one", "container_two"].map((id) => ({
        createdAt: "2026-09-20T00:00:00.000Z",
        id,
        name: id,
        revision: "1",
        schemaVersion: "maia.container/v1",
        updatedAt: "2026-09-20T00:00:00.000Z",
      }));
      const client = clientFor(
        {
          ...result,
          resources: { items, method: "container.list" },
          spec: {
            elements: {
              directory: {
                children: ["workspace_0", "workspace_1"],
                props: {},
                type: "WorkspaceDirectory",
              },
              ...Object.fromEntries(
                items.map((item, index) => [
                  `workspace_${String(index)}`,
                  {
                    children: [],
                    props: { containerId: item.id, revision: item.revision },
                    type: "WorkspaceReference",
                  },
                ]),
              ),
            },
            root: "directory",
          },
        },
        () => {
          input.page.limit = 2;
        },
      );
      const error = yield* Effect.tryPromise({
        catch: (cause) => cause,
        try: () =>
          client.showWorkspaceDirectory(input, { messageId: "request_one" }),
      }).pipe(Effect.flip);
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "invalid_response");
    }),
  ));

void test("presentation SDK rejects invalid input before transport", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let calls = 0;
      const client = clientFor(result, () => {
        calls += 1;
      });
      const error = yield* Effect.tryPromise({
        catch: (cause) => cause,
        try: () =>
          client.showWorkspaceDirectory(
            { ...parameters, page: { limit: 101 } },
            { messageId: "request_one" },
          ),
      }).pipe(Effect.flip);
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "invalid_request");
      assert.equal(calls, 0);
    }),
  ));

const projectParameters = {
  ...parameters,
  page: { afterCursor: "cursor_used", containerId: "container_one", limit: 1 },
};
const projectResult = {
  ...result,
  membershipCursor: "cursor_used",
  method: "presentation.project-list.show",
  resources: {
    container: {
      createdAt: "2026-09-20T00:00:00.000Z",
      id: "container_one",
      name: "Personal",
      revision: "2",
      schemaVersion: "maia.container/v1",
      updatedAt: "2026-09-20T00:00:00.000Z",
    },
    method: "container.show",
    nextCursor: "cursor_next",
    projects: [],
  },
  spec: {
    elements: {
      projects: {
        children: [],
        props: { containerId: "container_one", revision: "2" },
        type: "ProjectList",
      },
    },
    root: "projects",
  },
};
void test("Project presentation binds parent, used cursor and caller snapshot", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const input = {
        ...projectParameters,
        page: { ...projectParameters.page },
      };
      const client = clientFor(projectResult, () => {
        input.page.containerId = "container_other";
        input.page.afterCursor = "cursor_other";
      });
      assert.deepEqual(
        yield* Effect.tryPromise(() =>
          client.showProjectList(input, { messageId: "request_project" }),
        ),
        projectResult,
      );
      yield* Effect.forEach(
        [
          { ...projectResult, membershipCursor: "cursor_next" },
          { ...projectResult, generation: 3 },
          { ...projectResult, viewId: "view_other" },
          {
            ...projectResult,
            resources: {
              ...projectResult.resources,
              container: {
                ...projectResult.resources.container,
                id: "container_other",
              },
            },
            spec: {
              elements: {
                projects: {
                  ...projectResult.spec.elements.projects,
                  props: { containerId: "container_other", revision: "2" },
                },
              },
              root: "projects",
            },
          },
        ],
        (value) =>
          Effect.gen(function* () {
            const outcome = yield* Effect.tryPromise(() =>
              clientFor(value).showProjectList(projectParameters, {
                messageId: "request_project",
              }),
            ).pipe(Effect.result);
            assert.equal(outcome._tag, "Failure");
          }),
      );
    }),
  ));

void test("presentation catalog uses the ordinary validated SDK boundary", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const catalog = {
        actions: [],
        authority: "operator-local",
        catalogDigest: PRESENTATION_CATALOG_DIGEST,
        catalogVersion: PRESENTATION_CATALOG_VERSION,
        components: [
          "WorkspaceDirectory",
          "WorkspaceReference",
          "ProjectList",
          "ProjectReference",
          "SessionList",
          "SessionReference",
        ],
        method: "presentation.catalog.show",
        releaseQualified: false,
      };
      const output = yield* Effect.tryPromise(() =>
        clientFor(catalog).showPresentationCatalog(
          {},
          { messageId: "request_catalog" },
        ),
      );
      assert.deepEqual(output, catalog);
    }),
  ));
