import { describe, expect, it } from "vitest";

import { localNodeSuccessResultSchema } from "../local-node/index.js";

import {
  interactionCancelResultSchema as cancel,
  interactionCreateResultSchema as create,
  interactionDetailSchema as detail,
  interactionListResultSchema as list,
  interactionRespondResultSchema as respond,
  interactionSchema as projection,
  interactionShowResultSchema as show,
} from "./result-contract.js";

const nil = JSON.parse("null") as null;
const digest = `sha256:${"a".repeat(64)}`;
const createdAt = "2026-09-19T10:00:00.000Z";
const answeredAt = "2026-09-19T10:01:00.000Z";
const expiresAt = "2026-09-19T10:02:00.000Z";
const question = {
  activationId: nil,
  answeredAt: nil,
  answerSchemaDigest: digest,
  body: "<script>literal data</script>\nSecond line",
  createdAt,
  expiresAt,
  interactionId: "interaction_01",
  kind: "question",
  lifecycleStatus: "pending",
  origin: { kind: "external-cli" },
  projectId: "project_01",
  requestingActorId: "actor_01",
  revision: "1",
  schemaVersion: "maia.interaction/v1",
  sessionId: "session_01",
  subject: "Ordinary question",
  wakeDisposition: "record-only",
};
const answered = {
  ...question,
  answer: { kind: "text", value: "Yes\nRecorded only" },
  answeredAt,
  lifecycleStatus: "answered",
  respondingActorId: "actor_01",
  responseDigest: digest,
  revision: "2",
};
const receipt = (method: string, revision: string, at: string) => ({
  actorId: "actor_01",
  aggregateRevision: revision,
  commandId: "command_01",
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "interaction_01", type: "interaction" },
  updatedAt: at,
});
const mutation = {
  actorId: "actor_01",
  commandId: "command_01",
  delivery: "new",
  inputDigest: digest,
};
const creation = {
  ...mutation,
  interaction: question,
  method: "interaction.create",
  receipt: receipt("interaction.create", "1", createdAt),
};
const response = {
  ...mutation,
  expectedRevision: "1",
  interaction: answered,
  method: "interaction.respond",
  receipt: receipt("interaction.respond", "2", answeredAt),
};
const cancellation = {
  ...mutation,
  expectedRevision: "1",
  interaction: { ...question, lifecycleStatus: "cancelled", revision: "2" },
  method: "interaction.cancel",
  receipt: receipt("interaction.cancel", "2", answeredAt),
};
const page = {
  items: [question],
  method: "interaction.list",
  projectId: "project_01",
  sessionId: "session_01",
};

describe("record-only interaction result contracts", () => {
  it("accepts the five result shapes and immutable duplicate deliveries", () => {
    [
      creation,
      response,
      cancellation,
      page,
      { interaction: answered, method: "interaction.show" },
    ].map((result) => {
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
    });
    expect(create.parse(creation)).toEqual(creation);
    expect(
      create.parse({ ...creation, delivery: "duplicate" }).interaction,
    ).toEqual(question);
    expect(respond.parse(response)).toEqual(response);
    expect(cancel.parse(cancellation)).toEqual(cancellation);
    expect(list.parse(page)).toEqual(page);
    expect(
      show.parse({ interaction: answered, method: "interaction.show" })
        .interaction,
    ).toEqual(answered);
    expect(detail.parse(question)).toEqual(question);
    expect(projection.safeParse({ ...question, expiresAt: nil }).success).toBe(
      true,
    );
    expect(
      projection.safeParse({ ...question, lifecycleStatus: "expired" }).success,
    ).toBe(true);
  });

  it("allows selection answers only from their frozen tokens", () => {
    const selection = {
      ...answered,
      answer: { kind: "selection", optionIds: ["yes"] },
      kind: "selection",
      options: [
        { label: "Yes", optionId: "yes" },
        { label: "No", optionId: "no" },
      ],
    };
    expect(detail.parse(selection)).toEqual(selection);
    [
      { kind: "selection", optionIds: ["other"] },
      { kind: "text", value: "yes" },
    ].map((answer) => {
      expect(detail.safeParse({ ...selection, answer }).success).toBe(false);
    });
    expect(
      detail.safeParse({ ...answered, answer: selection.answer }).success,
    ).toBe(false);
  });

  it.each([
    { activationId: "activation_01" },
    { wakeDisposition: "wake" },
    { answerSchemaDigest: "unbound" },
    { revision: "2" },
    { revision: "01" },
    { expiresAt: createdAt },
    { answeredAt },
    { options: [] },
    { proof: "proof" },
    { origin: { actorId: "actor_01", kind: "external-cli" } },
    { expiresAt: nil, lifecycleStatus: "expired" },
    { lifecycleStatus: "answered", revision: "2" },
    { lifecycleStatus: "cancelled" },
  ])("rejects authority and inconsistent lifecycle projections %j", (patch) => {
    expect(projection.safeParse({ ...question, ...patch }).success).toBe(false);
  });

  it("requires complete same-principal answer metadata only on answered details", () => {
    [
      { answer: undefined },
      { respondingActorId: undefined },
      { responseDigest: undefined },
      { respondingActorId: "actor_other" },
      { answeredAt: expiresAt },
      { answeredAt: "2026-09-19T09:59:00.000Z" },
    ].map((patch) => {
      expect(detail.safeParse({ ...answered, ...patch }).success).toBe(false);
    });
    [
      { answer: answered.answer },
      { respondingActorId: "actor_01" },
      { responseDigest: digest },
    ].map((patch) => {
      expect(detail.safeParse({ ...question, ...patch }).success).toBe(false);
    });
    expect(projection.safeParse(answered).success).toBe(false);
    expect(list.safeParse({ ...page, items: [answered] }).success).toBe(false);
    expect(
      create.safeParse({ ...creation, interaction: answered }).success,
    ).toBe(false);
    expect(
      cancel.safeParse({ ...cancellation, interaction: answered }).success,
    ).toBe(false);
  });

  it.each([
    { actorId: "actor_other" },
    { commandId: "command_other" },
    { method: "interaction.cancel" },
    { aggregateRevision: "1" },
    { target: { id: "interaction_other", type: "interaction" } },
    { target: { id: "interaction_01", type: "session" } },
    { createdAt },
    { updatedAt: expiresAt },
  ])("rejects crossed or rewritten answer receipts %j", (patch) => {
    expect(
      respond.safeParse({
        ...response,
        receipt: { ...response.receipt, ...patch },
      }).success,
    ).toBe(false);
  });

  it("binds actor, CAS and immutable event times for each mutation", () => {
    expect(
      respond.safeParse({ ...response, actorId: "actor_other" }).success,
    ).toBe(false);
    expect(
      respond.safeParse({ ...response, expectedRevision: "2" }).success,
    ).toBe(false);
    expect(
      cancel.safeParse({ ...cancellation, expectedRevision: "2" }).success,
    ).toBe(false);
    expect(
      create.safeParse({
        ...creation,
        receipt: receipt("interaction.create", "1", answeredAt),
      }).success,
    ).toBe(false);
    expect(
      cancel.safeParse({
        ...cancellation,
        receipt: receipt("interaction.cancel", "2", expiresAt),
      }).success,
    ).toBe(false);
  });

  it("bounds list identity, scope, row count and encoded bytes", () => {
    expect(
      list.safeParse({ ...page, items: [question, question] }).success,
    ).toBe(false);
    expect(
      list.safeParse({ ...page, projectId: "project_other" }).success,
    ).toBe(false);
    expect(
      list.safeParse({ ...page, sessionId: "session_other" }).success,
    ).toBe(false);
    expect(
      list.safeParse({ ...page, items: [], nextCursor: "cursor_01" }).success,
    ).toBe(false);
    expect(
      list.safeParse({ ...page, items: [], nextCursor: undefined }).success,
    ).toBe(true);
    const items = Array.from({ length: 101 }, (_, index) => ({
      ...question,
      interactionId: `interaction_${String(index)}`,
    }));
    expect(list.safeParse({ ...page, items }).success).toBe(false);
    expect(
      list.safeParse({
        ...page,
        items: items
          .slice(0, 16)
          .map((item) => ({ ...item, body: "x".repeat(4096) })),
      }).success,
    ).toBe(false);
  });
});
