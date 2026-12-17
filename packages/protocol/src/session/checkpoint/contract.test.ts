import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import { localNodeRequestPayloadSchema } from "../../local-node/index.js";

import {
  MAX_REWIND_PREVIEW_FILES,
  SESSION_CHECKPOINTS_KEPT,
  sessionCheckpointListResultSchema as listed,
  sessionCheckpointRewindConfirmParametersSchema as confirmation,
  sessionCheckpointRewindConfirmResultSchema as rewound,
  sessionCheckpointRewindPreviewResultSchema as previewed,
} from "./contract.js";

const at = "2026-12-16T12:00:00.000Z";
const commit = "a".repeat(40);
const tree = "b".repeat(40);
const turn = {
  createdAt: at,
  id: "1",
  kind: "turn",
  revision: commit,
  turnId: "turn_01",
} as const;
const confirm = {
  checkpointId: "1",
  checkpointRevision: commit,
  commandId: "command_rewind",
  expectedRevision: "4",
  inputDigest: "c".repeat(64),
  proof: "p".repeat(43),
  sessionId: "session_01",
  validUntil: at,
  worktreeTree: tree,
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_rewind",
  createdAt: at,
  eventCursor: "9",
  method: "session.checkpoint.rewind.confirm",
  receiptId: "receipt_rewind",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "session_01", type: "session" },
  updatedAt: at,
} as const;

const accepts = (schema: typeof listed | typeof previewed, value: unknown) =>
  schema.safeParse(value).success;

const list = (checkpoints: readonly unknown[]) => ({
  checkpoints,
  method: "session.checkpoint.list",
  sessionId: "session_01",
});

const exposure = (method: string) =>
  MAIA_FEATURE_OPERATIONS.find((entry) => entry.method === method)?.projections;

describe("session checkpoint contract", () => {
  it("lists turn checkpoints with their turn and rewind checkpoints without one, up to the kept number", () => {
    const rewind = { createdAt: at, id: "2", kind: "rewind", revision: commit };
    expect(accepts(listed, list([turn, rewind]))).toBe(true);
    [
      list([{ ...turn, turnId: undefined }]),
      list([{ ...rewind, turnId: "turn_01" }]),
      list([{ ...turn, id: "0" }]),
      list([{ ...turn, revision: "HEAD" }]),
      list(
        Array.from({ length: SESSION_CHECKPOINTS_KEPT + 1 }, (_, index) => ({
          ...turn,
          id: String(index + 1),
        })),
      ),
    ].forEach((invalid) => {
      expect(accepts(listed, invalid)).toBe(false);
    });
  });

  it("previews the changed files, bounded, with a total covering them", () => {
    const preview = {
      ...confirm,
      changes: [{ change: "modified", path: "src/index.ts" }],
      method: "session.checkpoint.rewind.preview",
      totalChanges: 1,
      unsaved: ["src/index.ts"],
    };
    expect(accepts(previewed, preview)).toBe(true);
    expect(accepts(previewed, { ...preview, totalChanges: 0 })).toBe(false);
    expect(
      accepts(previewed, {
        ...preview,
        changes: Array.from({ length: MAX_REWIND_PREVIEW_FILES + 1 }, () => ({
          change: "added",
          path: "a",
        })),
        totalChanges: MAX_REWIND_PREVIEW_FILES + 1,
      }),
    ).toBe(false);
  });

  it("confirms with the preview's checkpoint, tree, revision and proof, and answers a matching receipt", () => {
    expect(confirmation.parse(confirm)).toEqual(confirm);
    expect(
      confirmation.safeParse({ ...confirm, worktreeTree: undefined }).success,
    ).toBe(false);
    const result = {
      checkpointId: "1",
      delivery: "new",
      kept: "2",
      method: "session.checkpoint.rewind.confirm",
      receipt,
      sessionId: "session_01",
    };
    expect(rewound.safeParse(result).success).toBe(true);
    expect(
      rewound.safeParse({ ...result, sessionId: "session_02" }).success,
    ).toBe(false);
  });

  it("routes all three through the Node request schema, a person alone rewinding", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.checkpoint.rewind.confirm",
        parameters: confirm,
      }).success,
    ).toBe(true);
    expect(exposure("session.checkpoint.list")?.coordinator).toMatchObject({
      readOnly: true,
    });
    expect(
      [
        "session.checkpoint.rewind.preview",
        "session.checkpoint.rewind.confirm",
      ].map((method) => [
        exposure(method)?.agent.access,
        exposure(method)?.coordinator,
      ]),
    ).toEqual([
      ["human-only", false],
      ["human-only", false],
    ]);
  });
});
