import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type {
  PiRpcIntegrationPlanRecord,
  PiRpcIntegrationPlanTarget,
} from "../harness/pi-rpc/authorization/index.js";

import {
  currentPiRpcPlanInterpreterVersion,
  piRpcIntegrationPlanMatchesCurrentTarget,
} from "./pi-rpc-application.js";

const sha256 = "a".repeat(64);

const currentTarget: PiRpcIntegrationPlanTarget = {
  adapterVersion: "pi-rpc-v1",
  artifact: {
    closureSha256: sha256,
    entries: [
      {
        byteCount: 32,
        executable: false,
        ordinal: 0,
        relativePath: "package.json",
        sha256,
      },
    ],
    entryIdentity: { device: 1, inode: 2, sizeBytes: 16 },
    entryPath: "/opt/pi/dist/cli.js",
    entrySha256: sha256,
    excludedBinEntryCount: 0,
    fileCount: 1,
    interpreterArchitecture: "arm64",
    interpreterIdentity: { device: 1, inode: 3, sizeBytes: 64 },
    interpreterPath: "/opt/node/bin/node",
    interpreterSha256: sha256,
    interpreterVersion: "24.24.0",
    manifestBytes: 128,
    packageManifestSha256: sha256,
    packageName: "@earendil-works/pi-coding-agent",
    packageRootIdentity: { device: 1, inode: 4 },
    packageRootPath: "/opt/pi",
    packageVersion: "0.84.2",
    totalBytes: 32,
  },
  conversationPolicyRevision: "adr-009-pi-rpc-conversation-v2",
  ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
  vouchPolicyRevision: "adr-009-pi-rpc-vouch-v1",
};

const reorderedArtifact: PiRpcIntegrationPlanRecord["target"]["artifact"] = {
  closureSha256: currentTarget.artifact.closureSha256,
  entryIdentity: currentTarget.artifact.entryIdentity,
  entryPath: currentTarget.artifact.entryPath,
  entrySha256: currentTarget.artifact.entrySha256,
  excludedBinEntryCount: currentTarget.artifact.excludedBinEntryCount,
  fileCount: currentTarget.artifact.fileCount,
  interpreterArchitecture: currentTarget.artifact.interpreterArchitecture,
  interpreterIdentity: currentTarget.artifact.interpreterIdentity,
  interpreterPath: currentTarget.artifact.interpreterPath,
  interpreterSha256: currentTarget.artifact.interpreterSha256,
  interpreterVersion: currentTarget.artifact.interpreterVersion,
  manifestBytes: currentTarget.artifact.manifestBytes,
  packageManifestSha256: currentTarget.artifact.packageManifestSha256,
  packageName: currentTarget.artifact.packageName,
  packageRootIdentity: currentTarget.artifact.packageRootIdentity,
  packageRootPath: currentTarget.artifact.packageRootPath,
  packageVersion: currentTarget.artifact.packageVersion,
  totalBytes: currentTarget.artifact.totalBytes,
};

const planWith = (
  artifact: PiRpcIntegrationPlanRecord["target"]["artifact"],
  ownerKinds: PiRpcIntegrationPlanRecord["target"]["ownerKinds"] = [
    "pi-rpc-probe",
    "pi-rpc-session",
  ],
): PiRpcIntegrationPlanRecord => ({
  createdAt: "2026-08-17T12:00:00.000Z",
  expiresAt: "2026-08-17T12:05:00.000Z",
  integration: "pi-rpc",
  planBytes: 1024,
  planDigest: sha256,
  planId: "plan_pi_rpc_structural_test",
  target: {
    adapter: "pi-rpc",
    adapterVersion: currentTarget.adapterVersion,
    artifact,
    conversationPolicyRevision: currentTarget.conversationPolicyRevision,
    ownerKinds,
    vouchPolicyRevision: currentTarget.vouchPolicyRevision,
  },
});

describe("Pi RPC integration plan current-target comparison", () => {
  it("accepts equivalent artifacts with reordered object properties", () => {
    expect(
      piRpcIntegrationPlanMatchesCurrentTarget(
        planWith(reorderedArtifact),
        currentTarget,
      ),
    ).toBe(true);
  });

  it("rejects a true nested numeric artifact mismatch", () => {
    expect(
      piRpcIntegrationPlanMatchesCurrentTarget(
        planWith({ ...reorderedArtifact, totalBytes: 33 }),
        currentTarget,
      ),
    ).toBe(false);
  });

  it("rejects owner-kind drift across the entire persisted target", () => {
    expect(
      piRpcIntegrationPlanMatchesCurrentTarget(
        planWith(reorderedArtifact, []),
        currentTarget,
      ),
    ).toBe(false);
  });
});

describe("Pi RPC integration plan Node.js version", () => {
  it("answers with the current pin", () => {
    expect(
      Effect.runSync(
        currentPiRpcPlanInterpreterVersion(planWith(reorderedArtifact)),
      ),
    ).toBe("24.24.0");
  });

  it("refuses a replayed plan an earlier release stored instead of relabelling it", () => {
    const replayed = planWith({
      ...reorderedArtifact,
      interpreterVersion: "24.22.1",
    });
    expect(
      Effect.runSync(Effect.flip(currentPiRpcPlanInterpreterVersion(replayed))),
    ).toMatchObject({
      code: "storage_conflict",
      message:
        "The replayed Pi RPC integration plan names another Node.js version; plan again with a new command.",
    });
  });
});
