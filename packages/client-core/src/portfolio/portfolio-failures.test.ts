import assert from "node:assert/strict";
import test from "node:test";

import {
  createLocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { makePortfolioService } from "./portfolio.js";

const at = "2026-08-21T00:00:00.000Z";
const container = {
  createdAt: at,
  id: "container_01",
  name: "Personal",
  revision: "1",
  schemaVersion: "maia.container/v1",
  updatedAt: at,
};
const project = { id: "project_01", name: "Notes", revision: "1" };
const target = {
  containerId: container.id,
  containerRevision: "1",
  projectId: project.id,
  projectRevision: "1",
};
const session = {
  createdAt: at,
  id: "session_01",
  projectId: project.id,
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
};
const reads = (respond: (method: string) => unknown) =>
  makePortfolioService(
    createLocalNodeClient({
      request: (request) =>
        Effect.runPromise(
          Effect.sync(() => {
            assert.ok(
              request.payload !== null && typeof request.payload === "object",
            );
            const method = Reflect.get(request.payload, "method") as string;
            return {
              correlationId: request.messageId,
              kind: "response",
              messageId: "response_01",
              payload: { ok: true, result: respond(method) },
              protocolVersion: MAIA_PROTOCOL_VERSION,
            };
          }),
        ),
    }),
  );
void test("Session detail preserves execution Workspace identity without selecting it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const service = reads((method) =>
        method === "container.show"
          ? { container, method, projects: [project] }
          : { method, session },
      );
      assert.equal(
        (yield* service.session(target, session.id)).session.workspaceId,
        "workspace_01",
      );
    }),
  ));
void test("membership revision changes during Session reads fail closed", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let shows = 0;
      const service = reads((method) => {
        if (method !== "container.show") return { items: [session], method };
        shows += 1;
        return {
          container: { ...container, revision: String(shows) },
          method,
          projects: [project],
        };
      });
      assert.equal(
        (yield* Effect.flip(service.sessions(target))).reason,
        "scope_mismatch",
      );
    }),
  ));
void test("cross-Project Session responses fail closed", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const service = reads((method) =>
        method === "container.show"
          ? { container, method, projects: [project] }
          : { items: [{ ...session, projectId: "project_other" }], method },
      );
      assert.equal(
        (yield* Effect.flip(service.sessions(target))).reason,
        "scope_mismatch",
      );
    }),
  ));
void test("native authentication denial is distinct from offline", () =>
  Effect.runPromise(
    Effect.forEach(
      ["transport_failure", "invalid_request"] as const,
      (code) =>
        Effect.gen(function* () {
          const service = makePortfolioService(
            createLocalNodeClient({
              request: () =>
                Effect.runPromise(
                  Effect.fail(
                    new MaiaClientError(code, "private diagnostic", {
                      cause: { reason: "credential_invalid" },
                    }),
                  ),
                ),
            }),
          );
          assert.equal(
            (yield* Effect.flip(service.containers())).reason,
            "denied",
          );
        }),
      { discard: true },
    ),
  ));

void test("transport failures are safe and never project raw diagnostics", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const service = makePortfolioService(
        createLocalNodeClient({
          request: () =>
            Effect.runPromise(Effect.fail(new Error("private diagnostic"))),
        }),
      );
      const failure = yield* Effect.flip(service.containers());
      assert.equal(failure.reason, "offline");
      assert.ok(!failure.message.includes("private"));
    }),
  ));
