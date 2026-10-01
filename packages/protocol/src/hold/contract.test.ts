import { describe, expect, it } from "vitest";

import { receiptListParametersSchema } from "../command-receipt/contract.js";
import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/registry.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/contract.js";
import { LOCAL_NODE_METHOD_EXPOSURE } from "../local-node/methods.js";

import {
  holdListParametersSchema,
  holdListResultSchema,
  holdPlaceConfirmParametersSchema,
  holdPlaceConfirmResultSchema,
  holdPlacePreviewParametersSchema,
  holdPlacePreviewResultSchema,
  holdReleaseConfirmParametersSchema,
  holdReleaseConfirmResultSchema,
  holdReleasePreviewParametersSchema,
  holdReleasePreviewResultSchema,
  holdSchema,
  holdTargetSchema,
} from "./contract.js";
import {
  HOLD_ADMISSION_ERROR_CODE,
  MAX_HOLD_SESSIONS,
  MAX_HOLD_TARGETS,
} from "./effect-schema.js";

const at = "2026-10-01T00:00:00.000Z";
const later = "2026-10-01T00:05:00.000Z";
const holdId = `hold_${"a".repeat(32)}`;
const targets = [
  { id: "project_01", kind: "project" },
  { id: "connection_01", kind: "connection" },
] as const;
const hold = {
  createdAt: at,
  id: holdId,
  reason: "Credential leak suspected",
  revision: "1",
  running: "stop",
  schemaVersion: "maia.hold/v1",
  state: "active",
  targets,
  updatedAt: at,
} as const;
const released = {
  ...hold,
  revision: "2",
  state: "released",
  updatedAt: later,
};
const place = {
  commandId: "command_hold_01",
  reason: hold.reason,
  running: "stop",
  targets,
} as const;
const release = {
  commandId: "command_hold_release_01",
  expectedRevision: "1",
  holdId,
} as const;
const confirmation = {
  inputDigest: `sha256:${"b".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-10-01T00:00:30.000Z",
  issuedAt: at,
};
const session = {
  connectionId: "connection_01",
  projectId: "project_01",
  sessionId: "session_01",
  state: "running",
} as const;
const placePreview = {
  ...place,
  ...issued,
  holdId,
  method: "hold.place.preview",
  sessions: [session],
};
const releasePreview = {
  ...release,
  ...issued,
  method: "hold.release.preview",
  targets,
};
const receipt = {
  actorId: issued.actorId,
  aggregateRevision: "1",
  commandId: place.commandId,
  createdAt: at,
  eventCursor: "7",
  method: "hold.place.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: holdId, type: "hold" },
  updatedAt: at,
};
const placed = {
  actorId: issued.actorId,
  commandId: place.commandId,
  delivery: "new",
  hold,
  inputDigest: confirmation.inputDigest,
  method: "hold.place.confirm",
  receipt,
  stoppedSessionIds: ["session_01"],
};
const releasedResult = {
  actorId: issued.actorId,
  commandId: release.commandId,
  delivery: "new",
  expectedRevision: "1",
  hold: released,
  inputDigest: confirmation.inputDigest,
  method: "hold.release.confirm",
  receipt: {
    ...receipt,
    aggregateRevision: "2",
    commandId: release.commandId,
    createdAt: later,
    method: "hold.release.confirm",
    updatedAt: later,
  },
};
const list = { items: [hold], method: "hold.list", nextCursor: "cursor_01" };

const cases = [
  [
    "hold.list",
    { limit: 100, state: "active" },
    list,
    holdListParametersSchema,
    holdListResultSchema,
  ],
  [
    "hold.place.preview",
    place,
    placePreview,
    holdPlacePreviewParametersSchema,
    holdPlacePreviewResultSchema,
  ],
  [
    "hold.place.confirm",
    { ...place, ...confirmation },
    placed,
    holdPlaceConfirmParametersSchema,
    holdPlaceConfirmResultSchema,
  ],
  [
    "hold.release.preview",
    release,
    releasePreview,
    holdReleasePreviewParametersSchema,
    holdReleasePreviewResultSchema,
  ],
  [
    "hold.release.confirm",
    { ...release, ...confirmation },
    releasedResult,
    holdReleaseConfirmParametersSchema,
    holdReleaseConfirmResultSchema,
  ],
] as const;

describe("emergency hold contract", () => {
  it("registers five strict human-only operations and confirms-only receipt filters", () => {
    cases.forEach(([method, parameters, result, inputSchema, outputSchema]) => {
      expect(inputSchema.parse(parameters)).toEqual(parameters);
      expect(outputSchema.parse(result)).toEqual(result);
      expect(
        localNodeRequestPayloadSchema.parse({ method, parameters }),
      ).toEqual({ method, parameters });
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
      expect(
        inputSchema.safeParse({ ...parameters, actorId: "forged" }).success,
      ).toBe(false);
      expect(
        outputSchema.safeParse({ ...result, authority: true }).success,
      ).toBe(false);
      expect(LOCAL_NODE_METHOD_EXPOSURE[method]).toBe("human-only");
      expect(COORDINATOR_TOOL_OPERATIONS).not.toContain(method);
      expect(
        receiptListParametersSchema.safeParse({ limit: 1, method }).success,
      ).toBe(method.endsWith(".confirm"));
    });
    expect(HOLD_ADMISSION_ERROR_CODE).toBe("held");
  });

  it("names only exact Project or account targets, never all", () => {
    expect(holdTargetSchema.parse(targets[0])).toEqual(targets[0]);
    [
      { id: "all", kind: "node" },
      { id: "project_01", kind: "capability" },
      { id: "", kind: "project" },
      { id: "*", kind: "project" },
      { id: "project_01", kind: "project", scope: "all" },
    ].forEach((target) => {
      expect(holdTargetSchema.safeParse(target).success).toBe(false);
    });
    [
      [],
      [targets[0], targets[0]],
      Array.from({ length: MAX_HOLD_TARGETS + 1 }, (_, index) => ({
        id: `project_${String(index)}`,
        kind: "project",
      })),
    ].forEach((patch) => {
      expect(
        holdPlacePreviewParametersSchema.safeParse({ ...place, targets: patch })
          .success,
      ).toBe(false);
      expect(holdSchema.safeParse({ ...hold, targets: patch }).success).toBe(
        false,
      );
    });
    expect(
      holdPlacePreviewParametersSchema.safeParse({
        ...place,
        targets: Array.from({ length: MAX_HOLD_TARGETS }, (_, index) => ({
          id: `project_${String(index)}`,
          kind: "project",
        })),
      }).success,
    ).toBe(true);
  });

  it("requires a bounded reason and an explicit running mode", () => {
    expect(
      holdPlacePreviewParametersSchema.parse({ ...place, reason: "  Leak  " })
        .reason,
    ).toBe("Leak");
    ["", " ", "a".repeat(129), "a\u0000b", "a b"].forEach((reason) => {
      expect(
        holdPlacePreviewParametersSchema.safeParse({ ...place, reason })
          .success,
      ).toBe(false);
    });
    [undefined, "drain", "kill"].forEach((running) => {
      expect(
        holdPlacePreviewParametersSchema.safeParse({ ...place, running })
          .success,
      ).toBe(false);
    });
  });

  it("ties state to revision and keeps released holds as evidence", () => {
    expect(holdSchema.parse(released)).toEqual(released);
    [
      { revision: "2" },
      { state: "released" },
      { id: "hold_01" },
      { id: `hold_${"A".repeat(32)}` },
      { updatedAt: "2026-09-30T00:00:00.000Z" },
      { schemaVersion: "maia.hold/v2" },
    ].forEach((patch) => {
      expect(holdSchema.safeParse({ ...hold, ...patch }).success).toBe(false);
    });
  });

  it("bounds pages and preview Sessions", () => {
    [0, 101, 1.5].forEach((limit) => {
      expect(holdListParametersSchema.safeParse({ limit }).success).toBe(false);
    });
    expect(
      holdListParametersSchema.safeParse({ limit: 1, state: "all" }).success,
    ).toBe(false);
    expect(
      holdListResultSchema.safeParse({ ...list, items: [hold, hold] }).success,
    ).toBe(false);
    expect(
      holdPlacePreviewResultSchema.safeParse({
        ...placePreview,
        sessions: [session, session],
      }).success,
    ).toBe(false);
    expect(
      holdPlacePreviewResultSchema.safeParse({
        ...placePreview,
        sessions: [{ ...session, state: "idle" }],
      }).success,
    ).toBe(false);
    expect(
      holdPlacePreviewResultSchema.safeParse({
        ...placePreview,
        sessions: Array.from({ length: MAX_HOLD_SESSIONS + 1 }, (_, index) => ({
          ...session,
          sessionId: `session_${String(index)}`,
        })),
      }).success,
    ).toBe(false);
  });

  it("requires exact proof, digest and forward time-bound previews", () => {
    [
      { proof: "a".repeat(42) },
      { proof: "+".repeat(43) },
      { inputDigest: "a".repeat(64) },
      { inputDigest: `sha256:${"A".repeat(64)}` },
    ].forEach((patch) => {
      expect(
        holdPlaceConfirmParametersSchema.safeParse({
          ...place,
          ...confirmation,
          ...patch,
        }).success,
      ).toBe(false);
      expect(
        holdReleaseConfirmParametersSchema.safeParse({
          ...release,
          ...confirmation,
          ...patch,
        }).success,
      ).toBe(false);
    });
    [{ expiresAt: at }, { expiresAt: "2026-09-30T00:00:00.000Z" }].forEach(
      (patch) => {
        expect(
          holdPlacePreviewResultSchema.safeParse({ ...placePreview, ...patch })
            .success,
        ).toBe(false);
        expect(
          holdReleasePreviewResultSchema.safeParse({
            ...releasePreview,
            ...patch,
          }).success,
        ).toBe(false);
      },
    );
    expect(
      holdReleasePreviewParametersSchema.safeParse({
        ...release,
        expectedRevision: "0",
      }).success,
    ).toBe(false);
  });

  it("binds receipts, state and the stopped Sessions without returning proof", () => {
    [placed, releasedResult].forEach((output) => {
      expect(
        localNodeSuccessResultSchema.safeParse({
          ...output,
          delivery: "duplicate",
        }).success,
      ).toBe(true);
      expect(
        localNodeSuccessResultSchema.safeParse({
          ...output,
          proof: confirmation.proof,
        }).success,
      ).toBe(false);
      [
        { actorId: "other" },
        { commandId: "other" },
        { method: "session.stop" },
        { aggregateRevision: "3" },
        { target: { id: `hold_${"c".repeat(32)}`, type: "hold" } },
        { target: { id: holdId, type: "project" } },
        { createdAt: "2026-10-02T00:00:00.000Z" },
      ].forEach((patch) => {
        expect(
          localNodeSuccessResultSchema.safeParse({
            ...output,
            receipt: { ...output.receipt, ...patch },
          }).success,
        ).toBe(false);
      });
    });
    expect(
      holdPlaceConfirmResultSchema.safeParse({
        ...placed,
        hold: { ...hold, running: "keep" },
      }).success,
    ).toBe(false);
    expect(
      holdPlaceConfirmResultSchema.safeParse({
        ...placed,
        hold: { ...hold, running: "keep" },
        stoppedSessionIds: [],
      }).success,
    ).toBe(true);
    expect(
      holdPlaceConfirmResultSchema.safeParse({ ...placed, hold: released })
        .success,
    ).toBe(false);
    expect(
      holdReleaseConfirmResultSchema.safeParse({
        ...releasedResult,
        expectedRevision: "2",
      }).success,
    ).toBe(false);
    expect(
      holdReleaseConfirmResultSchema.safeParse({
        ...releasedResult,
        hold: { ...hold, updatedAt: later },
        receipt: { ...releasedResult.receipt, aggregateRevision: "1" },
      }).success,
    ).toBe(false);
  });
});
