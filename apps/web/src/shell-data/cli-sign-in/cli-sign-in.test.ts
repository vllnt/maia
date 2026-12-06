import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";
import { connectionRecord } from "../../testing/usage-fixtures";

import { signInOf, startCliSignIn } from ".";

const methodOf = (sent: Sent): string =>
  String(Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "method"));
const parametersOf = (sent: Sent): unknown =>
  Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "parameters");

const CONNECTION_ID = `connection_${"a".repeat(32)}`;
const AT = "2026-12-06T03:00:00.000Z";

/** The Node's answer to the create: the managed account at revision 1, and its receipt. */
const created = (commandId: string) => ({
  commandId,
  connection: connectionRecord(CONNECTION_ID, "codex-2", {
    configRoot: { kind: "maia-managed", path: "/state/connections/codex-2" },
    executor: "codex-cli",
  }),
  delivery: "new",
  method: "connection.create",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId,
    createdAt: AT,
    eventCursor: "3",
    method: "connection.create",
    receiptId: "receipt_create",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: CONNECTION_ID, type: "connection" },
    updatedAt: AT,
  },
});

/** A Node that creates the account and refuses the sign-in, so the test reads both requests. */
const node = () =>
  fakePage((sent) =>
    methodOf(sent) === "connection.create"
      ? succeeded(
          sent,
          created(String(Reflect.get(parametersOf(sent) ?? {}, "commandId"))),
        )
      : failedWith(sent, { code: "storage_conflict", message: "Stop here." }),
  );

describe("signing a new account in", () => {
  it("creates a Maia-managed account, then starts its device-code sign-in at the revision it got", async () => {
    const page = node();
    const failure = await Effect.runPromise(
      startCliSignIn({ executorId: "codex-cli", name: "codex-2" }).pipe(
        Effect.flip,
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(page.sent.map(methodOf)).toEqual([
      "connection.create",
      "connection.login.start",
    ]);
    const [create, login] = page.sent;
    if (create === undefined || login === undefined)
      throw new Error("The page sent less than two requests.");
    expect(parametersOf(create)).toMatchObject({
      configRootKind: "maia-managed",
      executor: "codex-cli",
      name: "codex-2",
    });
    expect(parametersOf(login)).toMatchObject({
      connectionId: CONNECTION_ID,
      expectedRevision: "1",
      flow: "device-code",
    });
    expect(failure.text).toBe("Stop here.");
  });

  it("asks nothing for a CLI Maia does not sign in", async () => {
    const page = node();
    const failure = await Effect.runPromise(
      startCliSignIn({ executorId: "gateway", name: "gw-1" }).pipe(
        Effect.flip,
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(page.sent).toEqual([]);
    expect(failure.text).toBe("Maia runs only Claude Code and Codex accounts.");
  });
});

describe("how a CLI row signs an account in", () => {
  it("offers Codex a device code under the next free name", () => {
    expect(signInOf("codex-cli", true, new Set(["codex-1", "gw"]))).toEqual({
      command: "maia login codex --device-code",
      kind: "device-code",
      name: "codex-2",
    });
  });

  it("names the terminal command for Claude Code, whose sign-in the Node does not start", () => {
    expect(signInOf("claude-code", true, new Set())).toEqual({
      command: "maia login claude",
      kind: "terminal",
    });
  });

  it("offers nothing for a missing CLI or one Maia does not sign in", () => {
    expect(signInOf("codex-cli", false, new Set())).toBeUndefined();
    expect(signInOf("gateway", true, new Set())).toBeUndefined();
  });
});
