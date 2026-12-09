import { Effect, Layer } from "effect";
import { constVoid } from "effect/Function";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import type { EditorChoices } from "../../preview-shell";
import type { WriteOutcome } from "../../preview-shell/conversation";
import {
  failedWith,
  type FakePage,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";
import type { Fork } from "../control";

import { editorPortOf } from "./port";

const AT = "2026-12-07T12:00:00.000Z";

const payloadOf = (sent: Sent): { method: string; parameters: object } => {
  const envelope: unknown = JSON.parse(sent.body);
  return Reflect.get(new Object(envelope), "payload") as {
    method: string;
    parameters: object;
  };
};

/** The Node's answer to an open: its receipt targets the Session the request named. */
const openedFor = (parameters: object) => {
  const commandId = String(Reflect.get(parameters, "commandId"));
  return {
    commandId,
    delivery: "new",
    editor: { id: "configured", label: "my-editor" },
    method: "editor.open",
    path: "src/app.ts",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "1",
      commandId,
      createdAt: AT,
      eventCursor: "9",
      method: "editor.open",
      receiptId: "receipt_01",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: "session_01", type: "editor" },
      updatedAt: AT,
    },
    target: { id: "session_01", kind: "session" },
  };
};

const LIST = {
  defaultEditorId: "configured",
  editors: [
    {
      available: true,
      id: "configured",
      label: "my-editor",
      source: "configured",
    },
    {
      available: false,
      id: "com.example.gone",
      label: "Gone",
      source: "detected",
    },
  ],
  method: "editor.list",
};

/** A Node that lists editors and opens one, or refuses each open with `refusal`. */
const nodeOf = (refusal?: string) =>
  fakePage((sent) => {
    const { method, parameters } = payloadOf(sent);
    if (method === "editor.list") return succeeded(sent, LIST);
    return refusal === undefined
      ? succeeded(sent, openedFor(parameters))
      : failedWith(sent, { code: "resource_not_found", message: refusal });
  });

const portOn = (page: FakePage) => {
  const fork: Fork = (program, onDone) => {
    void Effect.runPromise(
      program.pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    ).then(onDone);
    return constVoid;
  };
  return editorPortOf(fork);
};

const heard = <TValue>(
  call: (onDone: (value: TValue) => void) => void,
): Promise<TValue> =>
  new Promise((resolve) => {
    call(resolve);
  });

describe("editorPortOf", () => {
  it("opens a file of the Session's worktree with editor.open and a fresh command id", async () => {
    const page = nodeOf();
    const outcome = await heard<WriteOutcome>((onOutcome) => {
      portOn(page).open(
        {
          editorId: "configured",
          line: 12,
          path: "src/app.ts",
          sessionId: "session_01",
        },
        onOutcome,
      );
    });
    expect(outcome).toEqual({ status: "done" });
    const sent = page.sent.map(payloadOf);
    expect(sent.map(({ method }) => method)).toEqual(["editor.open"]);
    expect(sent[0]?.parameters).toMatchObject({
      editorId: "configured",
      line: 12,
      path: "src/app.ts",
      sessionId: "session_01",
    });
    expect(Reflect.get(sent[0]?.parameters ?? {}, "commandId")).toMatch(
      /^command/u,
    );
  });

  it("hands on the Node's words when it refuses an open", async () => {
    const outcome = await heard<WriteOutcome>((onOutcome) => {
      portOn(nodeOf("No editor com.example.none on this machine.")).open(
        { editorId: "com.example.none", sessionId: "session_01" },
        onOutcome,
      );
    });
    expect(outcome).toEqual({
      status: "failed",
      text: "No editor com.example.none on this machine.",
    });
  });

  it("lists the editors the Node can open, the unavailable ones left out", async () => {
    const choices = await heard<EditorChoices>((onList) => {
      portOn(nodeOf()).list(onList);
    });
    expect(choices).toEqual({
      defaultEditorId: "configured",
      editors: [{ id: "configured", label: "my-editor" }],
      status: "ready",
    });
  });
});
