import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { CommandCall, CommandFailure } from "../../../command/index.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import {
  answerWith,
  type Script,
} from "../../../testing/scripted-transport.js";
import {
  CLEAN,
  DRIFTED,
  RECEIPT,
  WORKSPACE,
} from "../testing/skills-fixtures.js";

import { failureText, ROLLBACK, rollbackRun, showRead } from "./operations.js";

const CALL: CommandCall = {
  commandId: "command_skills",
  options: { messageId: "panel_skills", signal: new AbortController().signal },
};

const node = (script: Script) => scriptedReads(answerWith(script));

const read = (script: Script) =>
  Effect.runPromise(
    showRead(node(script).client, WORKSPACE).pipe(
      Effect.match({
        onFailure: (fault) => ({ fault }),
        onSuccess: (shown) => ({ shown }),
      }),
    ),
  );

const parametersOf = (value: unknown, name: string): unknown =>
  value !== null && typeof value === "object"
    ? Reflect.get(value, name)
    : undefined;

const text = (stage: "confirm" | "preview", failure: CommandFailure) =>
  failureText({ ...failure, stage, status: "failed" });

describe("the read of a Workspace's pin", () => {
  it("gives what the Node answers, for the Workspace asked", async () => {
    const scripted = node({ ["skills.sync.show"]: { result: DRIFTED } });
    const shown = await Effect.runPromise(showRead(scripted.client, WORKSPACE));
    expect(shown).toEqual(DRIFTED);
    expect(
      scripted.requests.map(({ method, parameters }) => [method, parameters]),
    ).toEqual([["skills.sync.show", { workspace: WORKSPACE }]]);
  });

  it.each([
    [{ refusal: "unsupported_method" }, "unavailable"],
    [{ refusal: "command_not_implemented" }, "unavailable"],
    [{ refusal: "role_denied" }, "denied"],
    [{ silence: true }, "offline"],
  ] as const)("faults, never shows a pin, on %j", async (reply, fault) => {
    expect(await read({ ["skills.sync.show"]: reply })).toEqual({ fault });
  });
});

describe("the two requests of a rollback", () => {
  it("previews the rollback of the Workspace under the command's ID", async () => {
    const scripted = node({
      ["skills.sync.preview"]: (parameters) => ({
        result: {
          ...CLEAN,
          commandId: String(parametersOf(parameters, "commandId")),
        },
      }),
    });
    const preview = await rollbackRun(scripted.client, WORKSPACE).preview(
      ROLLBACK,
      CALL,
    );
    expect(preview.plan.changes).toEqual(CLEAN.plan.changes);
    expect(
      scripted.requests.map(({ method, parameters }) => [method, parameters]),
    ).toEqual([
      [
        "skills.sync.preview",
        {
          change: { kind: "rollback" },
          commandId: CALL.commandId,
          workspace: WORKSPACE,
        },
      ],
    ]);
  });

  it("confirms with what the preview bound: its digest, proof, revision and expiry", async () => {
    const scripted = node({ ["skills.sync.confirm"]: { result: RECEIPT } });
    const receipt = await rollbackRun(scripted.client, WORKSPACE).confirm(
      ROLLBACK,
      CLEAN,
      CALL,
    );
    expect(receipt.receiptId).toBe("receipt_skills");
    expect(
      scripted.requests.map(({ method, parameters }) => [method, parameters]),
    ).toEqual([
      [
        "skills.sync.confirm",
        {
          change: { kind: "rollback" },
          commandId: CALL.commandId,
          inputDigest: CLEAN.inputDigest,
          proof: CLEAN.proof,
          revision: CLEAN.revision,
          validUntil: CLEAN.validUntil,
          workspace: WORKSPACE,
        },
      ],
    ]);
  });
});

describe("the words of a refused rollback", () => {
  it("says a stale pin or an expired preview, and never hides a refusal", () => {
    expect(text("confirm", { reason: "conflict" })).toBe(
      "The Workspace's pin changed since the preview, or the preview expired. Preview again.",
    );
    expect(
      text("confirm", { code: "configuration_conflict", reason: "unknown" }),
    ).toBe(
      "A local skill edit appeared since the preview. The Node kept it and restored nothing. Preview again.",
    );
    expect(
      text("preview", { code: "configuration_invalid", reason: "unknown" }),
    ).toBe("This Workspace has no earlier set to restore.");
    expect(text("confirm", { code: "storage_failed", reason: "unknown" })).toBe(
      "The Node refused the rollback.",
    );
  });

  it("says who may not, which Node does not offer it, and when the Node did not answer", () => {
    expect(text("preview", { reason: "denied" })).toBe(
      "This session may not roll back skills.",
    );
    expect(text("preview", { reason: "unavailable" })).toMatch(
      /skills\.sync\.preview and skills\.sync\.confirm/u,
    );
    expect(text("preview", { reason: "offline" })).toBe(
      "The Node did not answer. Try again.",
    );
    expect(text("confirm", { reason: "offline" })).toMatch(
      /may already be recorded/u,
    );
  });
});
