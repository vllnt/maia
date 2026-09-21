import { describe, expect, it } from "vitest";

import {
  interactionCancelParametersSchema as cancel,
  interactionCreateParametersSchema as create,
  interactionListParametersSchema as list,
  interactionRespondParametersSchema as respond,
  interactionShowParametersSchema as show,
} from "./contract.js";

const question = {
  body: "<script>alert('literal text')</script>",
  commandId: "command_01",
  expectedSessionRevision: "1",
  kind: "question",
  origin: { kind: "external-cli" },
  projectId: "project_01",
  sessionId: "session_01",
  subject: "Ordinary question",
};
const options = [
  { label: "Yes", optionId: "yes" },
  { label: "No", optionId: "no" },
];
const selection = { ...question, kind: "selection", options };
const mutation = {
  commandId: "command_02",
  expectedRevision: "1",
  interactionId: "interaction_01",
};
const scope = { limit: 8, projectId: "project_01", sessionId: "session_01" };

describe("external-origin interaction request candidate", () => {
  it("preserves literal text and ordinary yes/no tokens", () => {
    expect(create.parse(question)).toEqual(question);
    expect(create.parse(selection)).toEqual(selection);
    expect(
      create.safeParse({ ...question, expiresAt: "2026-09-01T00:00:00.000Z" })
        .success,
    ).toBe(true);
    expect(
      respond.safeParse({
        ...mutation,
        answer: { kind: "selection", optionIds: ["yes"] },
      }).success,
    ).toBe(true);
    expect(
      respond.safeParse({
        ...mutation,
        answer: { kind: "text", value: "Recorded only" },
      }).success,
    ).toBe(true);
    expect(cancel.parse(mutation)).toEqual(mutation);
    expect(show.parse({ interactionId: mutation.interactionId })).toEqual({
      interactionId: mutation.interactionId,
    });
    expect(list.parse(scope)).toEqual(scope);
  });

  it("preserves ordinary multiline bodies and answers", () => {
    const value = "First line\n\tSecond line\r\nThird line";
    expect(create.parse({ ...question, body: value }).body).toBe(value);
    expect(
      respond.parse({ ...mutation, answer: { kind: "text", value } }).answer,
    ).toEqual({ kind: "text", value });
  });

  it("keeps labels single-line and denies terminal controls in multiline text", () => {
    ["\n", "\r\n", "\t", "\u2028", "\u2029"].map((separator) => {
      expect(
        create.safeParse({ ...question, subject: `First${separator}Second` })
          .success,
      ).toBe(false);
      expect(
        create.safeParse({
          ...selection,
          options: [
            { label: `First${separator}Second`, optionId: "yes" },
            options[1],
          ],
        }).success,
      ).toBe(false);
    });
    ["\u0000", "\u001B", "\u0007", "\u0085", "\r"].map((control) => {
      const value = `First${control}Second`;
      expect(create.safeParse({ ...question, body: value }).success).toBe(
        false,
      );
      expect(
        respond.safeParse({ ...mutation, answer: { kind: "text", value } })
          .success,
      ).toBe(false);
    });
  });

  it.each([
    { activationId: "activation_01" },
    { requestingActorId: "actor_01" },
    { wakeDisposition: "record-only" },
    { answerSchemaRef: "schema_01" },
    { callback: "https://example.com" },
    { action: "execute" },
    { options },
    { origin: { actorId: "actor_01", kind: "external-cli" } },
    { expectedSessionRevision: "0" },
    { expectedSessionRevision: "01" },
    { expectedSessionRevision: "9223372036854775808" },
    { subject: "" },
    { subject: "x".repeat(241) },
    { body: "" },
    { body: "é".repeat(2049) },
    { body: "bad\u0000text" },
    { body: "bad\u001Btext" },
    { expiresAt: "2026-02-30T00:00:00.000Z" },
    { expiresAt: "2026-09-01T00:00:00Z" },
  ])("rejects malformed or caller-authority create fields: %j", (patch) => {
    expect(create.safeParse({ ...question, ...patch }).success).toBe(false);
  });

  it.each(
    [
      [],
      [options[0]],
      Array.from({ length: 9 }, (_, index) => ({
        label: "Choice",
        optionId: `choice_${String(index)}`,
      })),
      [options[0], options[0]],
      [{ label: "Yes", optionId: "Yes" }, options[1]],
      [{ label: "", optionId: "yes" }, options[1]],
      [{ label: "x".repeat(81), optionId: "yes" }, options[1]],
      [{ action: "execute", label: "Yes", optionId: "yes" }, options[1]],
    ].map((invalidOptions) => ({ invalidOptions })),
  )("rejects invalid frozen options %j", ({ invalidOptions }) => {
    expect(
      create.safeParse({ ...selection, options: invalidOptions }).success,
    ).toBe(false);
  });

  it("enforces UTF-8 boundaries and exact answer objects", () => {
    expect(
      create.safeParse({ ...question, body: "é".repeat(2048) }).success,
    ).toBe(true);
    [
      { kind: "text", value: "" },
      { kind: "text", value: "é".repeat(8193) },
      { kind: "text", proof: "proof", value: "Yes" },
      { kind: "selection", optionIds: [] },
      { kind: "selection", optionIds: ["yes", "yes"] },
      { kind: "selection", optionIds: ["bad token"] },
    ].map((answer) => {
      expect(respond.safeParse({ ...mutation, answer }).success).toBe(false);
    });
    expect(
      respond.safeParse({
        ...mutation,
        answer: { kind: "text", value: "é".repeat(8192) },
      }).success,
    ).toBe(true);
  });

  it("requires bounded exact read scope and strict cancellation", () => {
    [
      { limit: 8, projectId: "project_01" },
      { ...scope, limit: 0 },
      { ...scope, limit: 101 },
      { ...scope, limit: 1.5 },
      { ...scope, afterCursor: "" },
      { ...scope, lifecycleStatus: "running" },
      { ...scope, all: true },
    ].map((invalid) => {
      expect(list.safeParse(invalid).success).toBe(false);
    });
    expect(
      show.safeParse({
        actorId: "actor_01",
        interactionId: mutation.interactionId,
      }).success,
    ).toBe(false);
    expect(cancel.safeParse({ ...mutation, answer: "yes" }).success).toBe(
      false,
    );
    expect(
      cancel.safeParse({ ...mutation, expectedRevision: "0" }).success,
    ).toBe(false);
    expect(create.safeParse({ ...question, kind: "selection" }).success).toBe(
      false,
    );
  });
});
