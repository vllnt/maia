import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import { localNodeRequestPayloadSchema } from "../../local-node/index.js";

import {
  sessionUnarchiveParametersSchema as parameters,
  sessionUnarchiveResultSchema as result,
} from "./contract.js";

const at = "2026-12-05T12:00:00.000Z";
const input = {
  commandId: "command_unarchive",
  expectedRevision: "4",
  sessionId: "session_01",
} as const;
const restored = {
  delivery: "new",
  method: "session.unarchive",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "5",
    commandId: "command_unarchive",
    createdAt: at,
    eventCursor: "9",
    method: "session.unarchive",
    receiptId: "receipt_unarchive",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_01", type: "session" },
    updatedAt: at,
  },
  session: {
    createdAt: at,
    id: "session_01",
    projectId: "project_01",
    revision: "5",
    schemaVersion: 4,
    state: "stopped",
    updatedAt: at,
    workspaceId: "workspace_01",
    workspaceRevision: "2",
  },
} as const;

describe("session.unarchive contract", () => {
  it("takes one Session at the revision the caller read, under a command ID", () => {
    expect(parameters.parse(input)).toEqual(input);
    [
      {},
      { ...input, commandId: "" },
      { ...input, expectedRevision: undefined },
      { ...input, extra: 1 },
    ]
      .map((invalid) => parameters.safeParse(invalid).success)
      .forEach((accepted) => {
        expect(accepted).toBe(false);
      });
  });

  it("returns the Session no longer archived, under its own receipt", () => {
    expect(result.parse(restored)).toEqual(restored);
    [
      { ...restored, session: { ...restored.session, archivedAt: at } },
      { ...restored, receipt: { ...restored.receipt, method: "session.pin" } },
      {
        ...restored,
        receipt: {
          ...restored.receipt,
          target: { id: "session_02", type: "session" },
        },
      },
      { ...restored, method: "session.archive" },
    ]
      .map((invalid) => result.safeParse(invalid).success)
      .forEach((accepted) => {
        expect(accepted).toBe(false);
      });
  });

  it("is a reversible, revision-guarded Node request with a receipt", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "session.unarchive",
        parameters: input,
      }).method,
    ).toBe("session.unarchive");
    const operation = MAIA_FEATURE_OPERATIONS.find(
      ({ method }) => method === "session.unarchive",
    );
    expect(operation?.policy).toMatchObject({
      receipt: "required",
      risk: "reversible",
    });
    expect(operation?.projections).toMatchObject({ cli: true, paired: true });
  });
});
