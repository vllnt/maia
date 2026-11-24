import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { executeProjectKnowledgeRequest, isOperator } from "./application.js";
import type { ProjectKnowledgeRequest } from "./stored/index.js";
import {
  type AddInput,
  chunkRequest,
  commitRequest,
  confirmAddRequest,
  count,
  listRequest,
  makeKnowledgeTestStore,
  OPERATOR,
  previewAdd,
  previewRemove,
} from "./testing/store-fixture.js";

/** The Node's knowledge services over the migrated test database, with the operator `fixture` authenticated. */
const setup = Effect.gen(function* () {
  const store = yield* makeKnowledgeTestStore;
  const services = {
    database: {
      executeProjectKnowledgeRequest:
        store.operations.executeProjectKnowledgeRequest,
      previewProofs: store.previewProofs,
    },
    profile: "fixture",
  };
  return {
    run: (request: ProjectKnowledgeRequest) =>
      executeProjectKnowledgeRequest(services, request),
    services,
    store,
  };
});

describe("who may change a Project's knowledge", () => {
  it.effect(
    "refuses a caller that carries an Invocation credential, for every operator operation",
    () =>
      Effect.gen(function* () {
        const { services, store } = yield* setup;
        const credential = new Uint8Array(32).fill(7);
        const requests: readonly ProjectKnowledgeRequest[] = [
          listRequest(),
          previewAdd({ files: [["a.md", "x"]] }),
          chunkRequest({ bytes: Buffer.from("x"), offset: 0, path: "a.md" }),
          commitRequest(),
          previewRemove({ expectedRevision: "0", paths: ["a.md"] }),
        ];
        const errors = yield* Effect.forEach(requests, (request) =>
          Effect.flip(
            executeProjectKnowledgeRequest(services, request, credential),
          ),
        );
        errors.forEach((error) => {
          expect(error.code).toBe("authentication_failed");
          expect(error.message).toContain("authenticated operator");
        });
        expect(count(store.database, "project_knowledge_uploads")).toBe(0);
      }),
  );

  it.effect(
    "refuses a search from the operator and points to a Session of the Project",
    () =>
      Effect.gen(function* () {
        const { run } = yield* setup;
        const error = yield* Effect.flip(
          run({
            method: "project.knowledge.search",
            parameters: { query: "hawthorn" },
          }),
        );
        expect(error.code).toBe("authentication_failed");
        expect(error.message).toContain("Session of the Project");
      }),
  );

  it.effect(
    "lets the authenticated operator add, list and remove through the operator",
    () =>
      Effect.gen(function* () {
        const { run } = yield* setup;
        const input: AddInput = { files: [["a.md", "abcd"]] };
        const preview = yield* run(previewAdd(input));
        expect(preview).toMatchObject({ actorId: OPERATOR });
        yield* run(confirmAddRequest(input, preview));
        yield* run(
          chunkRequest({ bytes: Buffer.from("abcd"), offset: 0, path: "a.md" }),
        );
        expect(yield* run(commitRequest())).toMatchObject({
          actorId: OPERATOR,
          revision: "1",
        });
        expect(yield* run(listRequest())).toMatchObject({
          fileCount: 1,
          revision: "1",
        });
      }),
  );
});

describe("isOperator", () => {
  const client = { id: "client_local", kind: "client" } as const;

  it("accepts a Client without an Invocation attachment", () => {
    expect(isOperator({ attachmentUsed: false, principal: client })).toBe(true);
  });

  it("refuses a Client that came through an Invocation attachment", () => {
    expect(isOperator({ attachmentUsed: true, principal: client })).toBe(false);
  });

  it("refuses a Session principal", () => {
    expect(
      isOperator({
        attachmentUsed: false,
        principal: { id: "session_1", kind: "session" },
      }),
    ).toBe(false);
  });
});
