import { createHash } from "node:crypto";

import { makeMigratedTestDatabase } from "../../../../testing/database/index.js";
import {
  applyPiRpcIntegrationAuthorization,
  createPiRpcIntegrationPlan,
  type PiRpcArtifactManifestEntry,
  type PiRpcIntegrationPlanTarget,
} from "../index.js";

/** A migrated test store, as `makeMigratedTestDatabase` opens it. */
type TestDatabase = ReturnType<typeof makeMigratedTestDatabase>;

export const databases: TestDatabase[] = [];
export const recordedAt = "2026-08-17T18:00:00.000Z";
export const later = (milliseconds: number): string =>
  new Date(Date.parse(recordedAt) + milliseconds).toISOString();
export const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const makeDatabase = (): TestDatabase => {
  const database = makeMigratedTestDatabase(recordedAt);
  databases.push(database);
  return database;
};

export const manifestEntries = (): readonly PiRpcArtifactManifestEntry[] => [
  {
    byteCount: 20,
    executable: false,
    ordinal: 0,
    relativePath: "dist/cli.js",
    sha256: digest("entry"),
  },
  {
    byteCount: 30,
    executable: false,
    ordinal: 1,
    relativePath: "package.json",
    sha256: digest("package"),
  },
];

export const canonicalManifest = (
  entries: readonly PiRpcArtifactManifestEntry[],
) =>
  JSON.stringify(
    entries.map((entry) => ({
      byteCount: entry.byteCount,
      executable: entry.executable,
      relativePath: entry.relativePath,
      sha256: entry.sha256,
    })),
  );

/** The fixed identities of the test package, its entry and its interpreter. */
const fixedIdentities = {
  entryIdentity: { device: 17, inode: 18, sizeBytes: 20 },
  interpreterIdentity: { device: 19, inode: 20, sizeBytes: 1000 },
  packageRootIdentity: { device: 17, inode: 16 },
} as const;

export const target = (): PiRpcIntegrationPlanTarget => {
  const entries = manifestEntries();
  const canonical = canonicalManifest(entries);
  return {
    adapterVersion: "pi-rpc-v1",
    artifact: {
      ...fixedIdentities,
      closureSha256: digest(canonical),
      entries,
      entryPath: "/opt/pi/dist/cli.js",
      entrySha256: entries[0]?.sha256 ?? digest("entry"),
      excludedBinEntryCount: 8,
      fileCount: entries.length,
      interpreterArchitecture: "arm64",
      interpreterPath: "/opt/node/bin/node",
      interpreterSha256: digest("node"),
      interpreterVersion: "24.24.0",
      manifestBytes: Buffer.byteLength(canonical),
      packageManifestSha256: entries[1]?.sha256 ?? digest("package"),
      packageName: "@earendil-works/pi-coding-agent",
      packageRootPath: "/opt/pi",
      packageVersion: "0.84.2",
      totalBytes: 50,
    },
    conversationPolicyRevision: "adr-009-pi-rpc-conversation-v1",
    ownerKinds: ["pi-rpc-probe"],
    vouchPolicyRevision: "adr-009-pi-rpc-vouch-v1",
  };
};

export const makePlan = (database: TestDatabase) =>
  createPiRpcIntegrationPlan(database, {
    commandId: "plan_command_01",
    planId: "plan_pi_rpc_01",
    recordedAt,
    requestDigest: digest("plan request"),
    target: target(),
  });

export const policy = {
  adapterVersion: "pi-rpc-v1",
  conversationPolicyRevision: "adr-009-pi-rpc-conversation-v1",
  vouchPolicyRevision: "adr-009-pi-rpc-vouch-v1",
} as const;

export const applyPlan = (database: TestDatabase) =>
  applyPiRpcIntegrationAuthorization(database, {
    commandId: "apply_command_01",
    planId: "plan_pi_rpc_01",
    policy,
    recordedAt: later(1000),
    requestDigest: digest("apply request"),
  });

export const permitIdentity = (
  plan: ReturnType<typeof makePlan>["plan"],
  authorization: ReturnType<typeof applyPlan>["authorization"],
) => ({
  authorizationRevision: authorization.revision,
  closureSha256: plan.target.artifact.closureSha256,
  entrySha256: plan.target.artifact.entrySha256,
  interpreterSha256: plan.target.artifact.interpreterSha256,
  policy,
});
