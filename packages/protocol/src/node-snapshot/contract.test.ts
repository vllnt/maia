import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  NODE_SNAPSHOT_FEATURE,
  NODE_SNAPSHOT_FORMAT,
  nodeSnapshotCreateParametersSchema,
  nodeSnapshotCreateResultSchema,
  nodeSnapshotManifestSchema,
  nodeSnapshotRestoreConfirmParametersSchema,
  nodeSnapshotRestoreConfirmResultSchema,
  nodeSnapshotRestorePreviewParametersSchema,
  nodeSnapshotRestorePreviewResultSchema,
} from "./index.js";

const manifest = {
  counts: { sessions: 2, workspaces: 0 },
  createdAt: "2026-12-08T10:00:00.000Z",
  excluded: ["secret-values"],
  format: NODE_SNAPSHOT_FORMAT,
  nodeVersion: "0.1.0-canary.240",
  payload: { bytes: 8192, digest: `sha256:${"a".repeat(64)}` },
  schemaVersion: 146,
};

const created = {
  bytes: 8500,
  manifest,
  method: "node.snapshot.create",
  path: "/backups/node.maia-snapshot",
};

const confirmation = {
  commandId: "command_restore_01",
  digest: manifest.payload.digest,
  inputDigest: "b".repeat(64),
  proof: "p".repeat(43),
  revision: "0",
  validUntil: "2026-12-08T10:05:00.000Z",
};

const preview = {
  ...confirmation,
  current: {
    counts: { sessions: 5 },
    nodeVersion: "0.1.0-canary.241",
    schemaVersion: 147,
  },
  liveSessions: [],
  manifest,
  method: "node.snapshot.restore.preview",
  migrates: true,
  path: "/backups/node.maia-snapshot",
};

const staged = {
  digest: manifest.payload.digest,
  method: "node.snapshot.restore.confirm",
  path: "/backups/node.maia-snapshot",
  receiptId: `receipt_${"c".repeat(32)}`,
  replayed: false,
  secretsToReEnter: [{ id: "deploy-token", name: "value", scope: "named" }],
  state: "staged",
};

describe("node snapshot contract", () => {
  it("creates a snapshot at an absolute path and returns its manifest with one digest", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "node.snapshot.create",
        parameters: { path: "/backups/node.maia-snapshot" },
      }),
    ).toEqual({
      method: "node.snapshot.create",
      parameters: { path: "/backups/node.maia-snapshot" },
    });
    expect(nodeSnapshotCreateResultSchema.parse(created)).toEqual(created);
    expect(localNodeSuccessResultSchema.parse(created)).toEqual(created);
  });

  it("previews a restore of a snapshot file and names what it would replace", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "node.snapshot.restore.preview",
        parameters: {
          commandId: confirmation.commandId,
          path: "/backups/node.maia-snapshot",
        },
      }).method,
    ).toBe("node.snapshot.restore.preview");
    expect(
      nodeSnapshotRestorePreviewParametersSchema.safeParse({
        path: "/backups/node.maia-snapshot",
      }).success,
    ).toBe(false);
    expect(nodeSnapshotRestorePreviewResultSchema.parse(preview)).toEqual(
      preview,
    );
    expect(localNodeSuccessResultSchema.parse(preview)).toEqual(preview);
  });

  it("confirms a restore with the preview's confirmation and answers its staged receipt", () => {
    const parameters = { ...confirmation, path: preview.path };
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "node.snapshot.restore.confirm",
        parameters,
      }),
    ).toEqual({ method: "node.snapshot.restore.confirm", parameters });
    expect(nodeSnapshotRestoreConfirmResultSchema.parse(staged)).toEqual(
      staged,
    );
    expect(localNodeSuccessResultSchema.parse(staged)).toEqual(staged);
    const applied = {
      ...staged,
      replaced: "/state/snapshot-restore/replaced-20261209T020000000Z",
      replayed: true,
      state: "applied",
    };
    expect(nodeSnapshotRestoreConfirmResultSchema.parse(applied)).toEqual(
      applied,
    );
    [
      { proof: "short" },
      { digest: "a".repeat(64) },
      { path: "relative.maia-snapshot" },
      { secretValue: "x" },
    ].forEach((patch) => {
      expect(
        nodeSnapshotRestoreConfirmParametersSchema.safeParse({
          ...parameters,
          ...patch,
        }).success,
      ).toBe(false);
    });
    ["elsewhere", "store"].forEach((scope) => {
      expect(
        nodeSnapshotRestoreConfirmResultSchema.safeParse({
          ...staged,
          secretsToReEnter: [{ id: "x", name: "value", scope }],
        }).success,
      ).toBe(false);
    });
  });

  it("refuses a relative or empty path and any extra parameter", () => {
    [
      { path: "node.maia-snapshot" },
      { path: "" },
      { path: "/" },
      { path: "/a\0b" },
      {},
    ].forEach((parameters) => {
      expect(
        nodeSnapshotCreateParametersSchema.safeParse(parameters).success,
      ).toBe(false);
      expect(
        nodeSnapshotRestorePreviewParametersSchema.safeParse(parameters)
          .success,
      ).toBe(false);
    });
  });

  it("refuses a manifest of another format, a bare digest or a negative count", () => {
    [
      { format: "maia.node-snapshot/v2" },
      { payload: { bytes: 1, digest: "a".repeat(64) } },
      { payload: { bytes: -1, digest: manifest.payload.digest } },
      { counts: { sessions: -1 } },
      { counts: { "Sessions; DROP": 1 } },
      { excluded: ["database"] },
      { schemaVersion: 0 },
    ].forEach((patch) => {
      expect(
        nodeSnapshotManifestSchema.safeParse({ ...manifest, ...patch }).success,
      ).toBe(false);
    });
  });

  it("keeps every operation for the operator, and only the restore confirmation consequential with a receipt", () => {
    expect(
      NODE_SNAPSHOT_FEATURE.operations.map(
        ({ method, policy, projections }) => [
          method,
          policy.risk,
          policy.receipt,
          projections.paired,
          projections.coordinator,
          projections.agent.access,
        ],
      ),
    ).toEqual([
      [
        "node.snapshot.create",
        "reversible",
        "none",
        false,
        false,
        "human-only",
      ],
      [
        "node.snapshot.restore.preview",
        "read",
        "none",
        false,
        false,
        "human-only",
      ],
      [
        "node.snapshot.restore.confirm",
        "consequential",
        "required",
        false,
        false,
        "human-only",
      ],
    ]);
  });
});
