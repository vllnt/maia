import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect, Ref } from "effect";

import {
  createLocalNodeClient,
  type LocalNodeClient,
  MaiaClientError,
} from "../index.js";

const nil = JSON.parse("null") as null;
const digest = `sha256:${"a".repeat(64)}`;
const createdAt = "2026-09-19T10:00:00.000Z";
const answeredAt = "2026-09-19T10:01:00.000Z";
const createInput = {
  body: "<script>literal data</script>\nSecond line",
  commandId: "command_01",
  expectedSessionRevision: "1",
  kind: "question",
  origin: { kind: "external-cli" },
  projectId: "project_01",
  sessionId: "session_01",
  subject: "Progress updates",
} as const;
const question = {
  activationId: nil,
  answeredAt: nil,
  answerSchemaDigest: digest,
  body: createInput.body,
  createdAt,
  expiresAt: nil,
  interactionId: "interaction_01",
  kind: "question",
  lifecycleStatus: "pending",
  origin: createInput.origin,
  projectId: "project_01",
  requestingActorId: "actor_01",
  revision: "1",
  schemaVersion: "maia.interaction/v1",
  sessionId: "session_01",
  subject: createInput.subject,
  wakeDisposition: "record-only",
} as const;
const mutation = {
  commandId: "command_02",
  expectedRevision: "1",
  interactionId: question.interactionId,
};
const answer = {
  kind: "text",
  value: "Decisions and blockers\nThank you",
} as const;
const answered = {
  ...question,
  answer,
  answeredAt,
  lifecycleStatus: "answered",
  respondingActorId: "actor_01",
  responseDigest: digest,
  revision: "2",
};
const receipt = ({
  at,
  commandId,
  method,
  revision,
}: {
  readonly at: string;
  readonly commandId: string;
  readonly method: string;
  readonly revision: string;
}) => ({
  actorId: "actor_01",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: question.interactionId, type: "interaction" },
  updatedAt: at,
});
const creation = {
  actorId: "actor_01",
  commandId: createInput.commandId,
  delivery: "new",
  inputDigest: digest,
  interaction: question,
  method: "interaction.create",
  receipt: receipt({
    at: createdAt,
    commandId: createInput.commandId,
    method: "interaction.create",
    revision: "1",
  }),
};
const response = {
  ...creation,
  commandId: mutation.commandId,
  expectedRevision: "1",
  interaction: answered,
  method: "interaction.respond",
  receipt: receipt({
    at: answeredAt,
    commandId: mutation.commandId,
    method: "interaction.respond",
    revision: "2",
  }),
};
const cancellation = {
  ...response,
  interaction: { ...question, lifecycleStatus: "cancelled", revision: "2" },
  method: "interaction.cancel",
  receipt: receipt({
    at: answeredAt,
    commandId: mutation.commandId,
    method: "interaction.cancel",
    revision: "2",
  }),
};
const listInput = {
  limit: 8,
  projectId: question.projectId,
  sessionId: question.sessionId,
};
const page = {
  items: [question],
  method: "interaction.list",
  projectId: question.projectId,
  sessionId: question.sessionId,
};
const clientFor = (
  result: unknown,
  capture: (
    payload: unknown,
    signal?: AbortSignal,
  ) => Effect.Effect<void> = () => Effect.void,
) =>
  createLocalNodeClient({
    request: (envelope, options) =>
      Effect.runPromise(
        capture(envelope.payload, options?.signal).pipe(
          Effect.as({
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_01",
            payload: { ok: true, result },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          }),
        ),
      ),
  });
const invalidResponse = (error: unknown) =>
  error instanceof MaiaClientError &&
  error.code === "invalid_response" &&
  !error.message.includes(answer.value);
const invalidMutationResponse = (error: unknown) =>
  error instanceof MaiaClientError &&
  error.code === "outcome_unknown" &&
  !error.message.includes(answer.value);
const options = { messageId: "request_01" };

void test("interaction SDK maps five operations losslessly and forwards cancellation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const signal = new AbortController().signal;
      const requestOptions = { ...options, signal };
      const cases = [
        {
          invoke: (client: LocalNodeClient) =>
            client.createInteraction(createInput, requestOptions),
          method: "interaction.create",
          parameters: createInput,
          result: creation,
        },
        {
          invoke: (client: LocalNodeClient) =>
            client.listInteractions(listInput, requestOptions),
          method: "interaction.list",
          parameters: listInput,
          result: page,
        },
        {
          invoke: (client: LocalNodeClient) =>
            client.showInteraction(
              { interactionId: question.interactionId },
              requestOptions,
            ),
          method: "interaction.show",
          parameters: { interactionId: question.interactionId },
          result: { interaction: answered, method: "interaction.show" },
        },
        {
          invoke: (client: LocalNodeClient) =>
            client.respondToInteraction(
              { ...mutation, answer },
              requestOptions,
            ),
          method: "interaction.respond",
          parameters: { ...mutation, answer },
          result: response,
        },
        {
          invoke: (client: LocalNodeClient) =>
            client.cancelInteraction(mutation, requestOptions),
          method: "interaction.cancel",
          parameters: mutation,
          result: cancellation,
        },
      ];
      yield* Effect.forEach(cases, (entry) =>
        Effect.gen(function* () {
          const client = clientFor(entry.result, (payload, actualSignal) =>
            Effect.sync(() => {
              assert.deepEqual(payload, {
                method: entry.method,
                parameters: entry.parameters,
              });
              assert.equal(actualSignal, signal);
            }),
          );
          assert.deepEqual(
            yield* Effect.promise<unknown>(() => entry.invoke(client)),
            entry.result,
          );
        }),
      );
    }),
  ));

void test("interaction SDK binds creation scope, literal content, expiry and frozen choices", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          { projectId: "project_other" },
          { sessionId: "session_other" },
          { body: "Other" },
          { subject: "Other" },
          { expiresAt: answeredAt },
          {
            kind: "selection",
            options: [
              { label: "Yes", optionId: "yes" },
              { label: "No", optionId: "no" },
            ],
          },
        ],
        (patch) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor({
                ...creation,
                interaction: { ...question, ...patch },
              }).createInteraction(createInput, options),
              invalidMutationResponse,
            ),
          ),
      );
      const choices = [
        { label: "Yes", optionId: "yes" },
        { label: "No", optionId: "no" },
      ];
      const input = {
        ...createInput,
        kind: "selection",
        options: choices,
      } as const;
      const result = {
        ...creation,
        interaction: { ...question, kind: "selection", options: choices },
      };
      assert.deepEqual(
        yield* Effect.promise(() =>
          clientFor(result).createInteraction(input, options),
        ),
        result,
      );
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor(result).createInteraction(
            { ...input, options: [...choices].reverse() },
            options,
          ),
          invalidMutationResponse,
        ),
      );
    }),
  ));

void test("interaction SDK rejects crossed mutation identities, changed answers and read filters", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          response,
          {
            ...response,
            interaction: {
              ...answered,
              answer: { kind: "text", value: "Other" },
            },
          },
        ],
        (result) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor(result).respondToInteraction(
                { ...mutation, answer: { kind: "text", value: "Different" } },
                options,
              ),
              invalidMutationResponse,
            ),
          ),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor(cancellation).cancelInteraction(
            { ...mutation, interactionId: "interaction_other" },
            options,
          ),
          invalidMutationResponse,
        ),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor(response).respondToInteraction(
            { ...mutation, answer, commandId: "command_other" },
            options,
          ),
          invalidMutationResponse,
        ),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor({
            interaction: answered,
            method: "interaction.show",
          }).showInteraction({ interactionId: "interaction_other" }, options),
          invalidResponse,
        ),
      );
      yield* Effect.forEach(
        [
          { ...listInput, projectId: "project_other" },
          { ...listInput, sessionId: "session_other" },
          { ...listInput, lifecycleStatus: "answered" as const },
        ],
        (input) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor(page).listInteractions(input, options),
              invalidResponse,
            ),
          ),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor({
            ...page,
            items: [
              question,
              { ...question, interactionId: "interaction_other" },
            ],
          }).listInteractions({ ...listInput, limit: 1 }, options),
          invalidResponse,
        ),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor({ ...page, nextCursor: "cursor_01" }).listInteractions(
            { ...listInput, afterCursor: "cursor_01" },
            options,
          ),
          invalidResponse,
        ),
      );
    }),
  ));

void test("interaction SDK rejects invalid input before I/O and preserves original duplicate receipt", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const client = clientFor(creation, () =>
        Ref.update(calls, (count) => count + 1),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          client.createInteraction(
            { ...createInput, body: "bad\u001Btext" },
            options,
          ),
        ),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          client.respondToInteraction(
            { ...mutation, answer: { kind: "text", value: "" } },
            options,
          ),
        ),
      );
      const controller = new AbortController();
      controller.abort();
      yield* Effect.promise(() =>
        assert.rejects(
          client.listInteractions(listInput, {
            ...options,
            signal: controller.signal,
          }),
          (error: unknown) =>
            error instanceof MaiaClientError && error.code === "cancelled",
        ),
      );
      assert.equal(yield* Ref.get(calls), 0);
      const duplicate = { ...creation, delivery: "duplicate" };
      assert.deepEqual(
        yield* Effect.promise(() =>
          clientFor(duplicate).createInteraction(createInput, options),
        ),
        duplicate,
      );
    }),
  ));

void test("interaction SDK distinguishes pre-cancellation and known rejection from unverified acknowledgements", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const preCancelled = new AbortController();
      preCancelled.abort();
      const client = clientFor(creation, () =>
        Ref.update(calls, (count) => count + 1),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          client.createInteraction(createInput, {
            ...options,
            signal: preCancelled.signal,
          }),
          (error: unknown) =>
            error instanceof MaiaClientError && error.code === "cancelled",
        ),
      );
      assert.equal(yield* Ref.get(calls), 0);
      yield* Effect.forEach(
        ["correlation", "malformed", "transport", "cancelled"] as const,
        (mode) =>
          Effect.gen(function* () {
            const controller = new AbortController();
            const uncertain = createLocalNodeClient({
              request: (envelope) =>
                Effect.runPromise(
                  Effect.gen(function* () {
                    yield* Ref.update(calls, (count) => count + 1);
                    if (mode === "transport")
                      return yield* Effect.fail(new Error(answer.value));
                    if (mode === "cancelled") {
                      controller.abort();
                      return yield* Effect.fail(
                        new MaiaClientError("cancelled", answer.value),
                      );
                    }
                    return {
                      correlationId:
                        mode === "correlation"
                          ? "wrong_request"
                          : envelope.messageId,
                      kind: "response",
                      messageId: "response_01",
                      payload: {
                        ok: true,
                        result: mode === "malformed" ? {} : creation,
                      },
                      protocolVersion: MAIA_PROTOCOL_VERSION,
                    };
                  }),
                ),
            });
            yield* Effect.promise(() =>
              assert.rejects(
                uncertain.createInteraction(createInput, {
                  ...options,
                  signal: controller.signal,
                }),
                invalidMutationResponse,
              ),
            );
          }),
      );
      assert.equal(yield* Ref.get(calls), 4);
      const rejected = createLocalNodeClient({
        request: (envelope) =>
          Effect.runPromise(
            Effect.succeed({
              correlationId: envelope.messageId,
              kind: "response",
              messageId: "response_01",
              payload: {
                error: {
                  code: "storage_conflict",
                  message: "Stale revision.",
                  retryable: false,
                },
                ok: false,
              },
              protocolVersion: MAIA_PROTOCOL_VERSION,
            }),
          ),
      });
      yield* Effect.promise(() =>
        assert.rejects(
          rejected.createInteraction(createInput, options),
          (error: unknown) =>
            error instanceof MaiaClientError &&
            error.code === "remote_error" &&
            error.remoteError?.code === "storage_conflict",
        ),
      );
    }),
  ));

void test("interaction SDK does not retry an uncertain response or manufacture a new command", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const client = createLocalNodeClient({
        request: () =>
          Effect.runPromise(
            Ref.update(calls, (count) => count + 1).pipe(
              Effect.andThen(
                Effect.fail(
                  new MaiaClientError(
                    "outcome_unknown",
                    "The request outcome is unknown.",
                  ),
                ),
              ),
            ),
          ),
      });
      yield* Effect.promise(() =>
        assert.rejects(
          client.respondToInteraction({ ...mutation, answer }, options),
          (error: unknown) =>
            error instanceof MaiaClientError &&
            error.code === "outcome_unknown",
        ),
      );
      assert.equal(yield* Ref.get(calls), 1);
    }),
  ));
