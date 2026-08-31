import type { TurnSendResult } from "@maiaos/protocol";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors.js";

import { executeTurnRequest } from "./requests.js";
import { withTurnSourceCandidateTestAuthority } from "./source-candidate-authority.js";

const unexpectedInterrupt = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "internal_error",
      "The unexpected turn interrupt path was attempted.",
    ),
  );

const createdAt = "2026-08-10T08:00:00.000Z";

const result: TurnSendResult = {
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "4",
    commandId: "command_turn_wakeup",
    createdAt,
    eventCursor: "4",
    method: "turn.send",
    receiptId: "receipt_turn_wakeup",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_wakeup", type: "turn" },
    updatedAt: createdAt,
  },
  turn: {
    createdAt,
    id: "turn_wakeup",
    input: { text: "Inspect the repository.", type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: "session_wakeup",
    sessionRevision: "4",
    state: "queued",
    updatedAt: createdAt,
  },
};

const codexSession = {
  method: "session.show",
  session: {
    createdAt,
    id: result.turn.sessionId,
    profile: "codex",
    projectId: "project_turn_wakeup",
    revision: "3",
    runtime: "codex",
    schemaVersion: 3,
    state: "running",
    updatedAt: createdAt,
    workspaceId: "workspace_turn_wakeup",
    workspaceRevision: "1",
  },
} as const;

const executeCodexTestTurnRequest = (
  ...input: Parameters<typeof executeTurnRequest>
) =>
  withTurnSourceCandidateTestAuthority((authority) =>
    executeTurnRequest(
      { ...input[0], turnSourceCandidateTestAuthority: authority },
      input[1],
    ),
  );

const activeCodexAuthorization = {
  activeUnsettledPermits: 1,
  authorization: {
    adapterVersion: "codex-app-server-v1",
    executablePath: "/usr/bin/codex",
    executableSha256: "a".repeat(64),
    ownerKinds: ["codex-probe", "codex-session"] as const,
    planDigest: "b".repeat(64),
    planId: "plan_codex_turn",
    revision: "1",
    sandboxPolicyRevision: "adr-009-codex-sandbox-v1",
    state: "active" as const,
    vouchPolicyRevision: "adr-009-codex-vouch-v1",
  },
  revokingUnsettledPermits: 0,
};

describe("turn request application", () => {
  it("recovers an accepted command receipt before attempting another mutation", async () => {
    let sendCalls = 0;
    let wakeCalls = 0;
    const recovered = await Effect.runPromise(
      executeCodexTestTurnRequest(
        {
          codex: {
            interruptRunningTurn: unexpectedInterrupt,
            wakeSession: () =>
              Effect.sync(() => {
                wakeCalls += 1;
              }),
          },
          database: {
            acknowledgeTurnInterrupt: unexpectedInterrupt,
            claimPreparedTurnInterrupt: unexpectedInterrupt,
            fenceTurnInterruptUnknown: unexpectedInterrupt,
            findCommand: () =>
              Effect.succeed({
                actorId: result.receipt.actorId,
                aggregateRevision: result.receipt.aggregateRevision,
                createdAt: result.receipt.createdAt,
                duplicate: true,
                eventCursor: result.receipt.eventCursor,
                method: result.receipt.method,
                receiptId: result.receipt.receiptId,
                resultJson: JSON.stringify(result.turn),
                targetId: result.turn.id,
                targetType: "turn",
              }),
            prepareTurnInterrupt: unexpectedInterrupt,
            readTurnInterrupt: unexpectedInterrupt,
            sendTurn: () =>
              Effect.sync(() => {
                sendCalls += 1;
                return result;
              }),
            settleTurnInterrupt: unexpectedInterrupt,
            showSession: () => Effect.succeed(codexSession),
            showTurn: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "internal_error",
                  "The unexpected turn lookup was attempted.",
                ),
              ),
          },
        },
        {
          method: "turn.send",
          parameters: {
            commandId: result.receipt.commandId,
            expectedRevision: "3",
            input: result.turn.input,
            sessionId: result.turn.sessionId,
          },
        },
      ),
    );

    expect(recovered).toEqual({ ...result, delivery: "duplicate" });
    expect(sendCalls).toBe(0);
    expect(wakeCalls).toBe(1);
  });

  it("returns the durable result when the best-effort runtime wake is unavailable", async () => {
    await expect(
      Effect.runPromise(
        executeCodexTestTurnRequest(
          {
            codex: {
              interruptRunningTurn: unexpectedInterrupt,
              wakeSession: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "transport_failed",
                    "The runtime exited after durable acceptance.",
                    true,
                  ),
                ),
            },
            database: {
              acknowledgeTurnInterrupt: unexpectedInterrupt,
              claimPreparedTurnInterrupt: unexpectedInterrupt,
              fenceTurnInterruptUnknown: unexpectedInterrupt,
              findCommand: () =>
                Effect.succeed(Option.getOrUndefined(Option.none())),
              prepareTurnInterrupt: unexpectedInterrupt,
              readTurnInterrupt: unexpectedInterrupt,
              sendTurn: () => Effect.succeed(result),
              settleTurnInterrupt: unexpectedInterrupt,
              showSession: () => Effect.succeed(codexSession),
              showTurn: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "internal_error",
                    "The unexpected turn lookup was attempted.",
                  ),
                ),
            },
          },
          {
            method: "turn.send",
            parameters: {
              commandId: result.receipt.commandId,
              expectedRevision: "3",
              input: result.turn.input,
              sessionId: result.turn.sessionId,
            },
          },
        ),
      ),
    ).resolves.toBe(result);
  });

  it("routes Codex turn.send through durable integration authorization without test authority", async () => {
    let wakeCalls = 0;
    const sent = await Effect.runPromise(
      executeTurnRequest(
        {
          codex: {
            interruptRunningTurn: unexpectedInterrupt,
            wakeSession: () =>
              Effect.sync(() => {
                wakeCalls += 1;
              }),
          },
          database: {
            acknowledgeTurnInterrupt: unexpectedInterrupt,
            claimPreparedTurnInterrupt: unexpectedInterrupt,
            fenceTurnInterruptUnknown: unexpectedInterrupt,
            findCommand: () =>
              Effect.succeed(Option.getOrUndefined(Option.none())),
            prepareTurnInterrupt: unexpectedInterrupt,
            readTurnInterrupt: unexpectedInterrupt,
            sendTurn: () => Effect.succeed(result),
            settleTurnInterrupt: unexpectedInterrupt,
            showCodexIntegrationAuthorization: () =>
              Effect.succeed(activeCodexAuthorization),
            showSession: () => Effect.succeed(codexSession),
            showTurn: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "internal_error",
                  "The unexpected turn lookup was attempted.",
                ),
              ),
          },
        },
        {
          method: "turn.send",
          parameters: {
            commandId: result.receipt.commandId,
            expectedRevision: "3",
            input: result.turn.input,
            sessionId: result.turn.sessionId,
          },
        },
      ),
    );
    expect(sent).toBe(result);
    expect(wakeCalls).toBe(1);
  });

  it("still denies Codex turn.send without authorization or test authority", async () => {
    const failure = await Effect.runPromise(
      executeTurnRequest(
        {
          codex: {
            interruptRunningTurn: unexpectedInterrupt,
            wakeSession: unexpectedInterrupt,
          },
          database: {
            acknowledgeTurnInterrupt: unexpectedInterrupt,
            claimPreparedTurnInterrupt: unexpectedInterrupt,
            fenceTurnInterruptUnknown: unexpectedInterrupt,
            findCommand: unexpectedInterrupt,
            prepareTurnInterrupt: unexpectedInterrupt,
            readTurnInterrupt: unexpectedInterrupt,
            sendTurn: unexpectedInterrupt,
            settleTurnInterrupt: unexpectedInterrupt,
            showSession: () => Effect.succeed(codexSession),
            showTurn: unexpectedInterrupt,
          },
        },
        {
          method: "turn.send",
          parameters: {
            commandId: result.receipt.commandId,
            expectedRevision: "3",
            input: result.turn.input,
            sessionId: result.turn.sessionId,
          },
        },
      ).pipe(Effect.flip),
    );
    expect(failure).toMatchObject({
      code: "command_not_implemented",
      message: "Codex turns are not release-enabled by this node.",
    });
  });
});
