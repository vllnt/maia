import { Deferred, Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import { piRpcIntegrationRuntimePolicy } from "../../integration-authorization/pi-rpc-application.js";
import { makeNodeRuntimeError } from "../../runtime/errors.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/contract.js";
import type { NodeDatabaseResource } from "../../storage/database/node-database.js";
import type { InstalledHarnessScannerService } from "../installed/index.js";

import type { PiRpcAuthorizationProjection } from "./authorization/index.js";
import type {
  PiRpcBoundPathIdentity,
  PiRpcFilesystemIdentity,
  ResolvedPiRpcArtifact,
} from "./contract/index.js";
import { PI_RPC_NO_MODEL_HANDSHAKE_TIMEOUT_MILLISECONDS } from "./probe.js";
import {
  authorizationMatchesPiRpcArtifact,
  issueAndDispatchPiRpcProbePermit,
  makePiRpcProbePermitLifecycle,
  type PiRpcProbeIdentity,
  type PiRpcRuntimeProbeApplication,
  projectPiRpcArtifactAuthorization,
  settlePiRpcProbePermitOnce,
} from "./runtime-probe.js";

const sha256 = "a".repeat(64);
const identity: PiRpcProbeIdentity = {
  fenceId: "fence_pi_rpc_probe_test",
  permitId: "permit_pi_rpc_probe_test",
  runtimeSessionId: "session_pi_rpc_probe_test",
  seed: sha256,
};

const authorization: PiRpcAuthorizationProjection = {
  adapterVersion: piRpcIntegrationRuntimePolicy.adapterVersion,
  artifact: {
    closureSha256: sha256,
    entryIdentity: { device: 1, inode: 2, sizeBytes: 3 },
    entryPath: "/private/pi/dist/cli.js",
    entrySha256: sha256,
    excludedBinEntryCount: 0,
    fileCount: 2,
    interpreterArchitecture: "arm64",
    interpreterIdentity: { device: 1, inode: 3, sizeBytes: 4 },
    interpreterPath: "/private/node",
    interpreterSha256: sha256,
    interpreterVersion: "24.19.0",
    manifestBytes: 256,
    packageManifestSha256: sha256,
    packageName: "@earendil-works/pi-coding-agent",
    packageRootIdentity: { device: 1, inode: 4 },
    packageRootPath: "/private/pi",
    packageVersion: "0.84.2",
    totalBytes: 1024,
  },
  conversationPolicyRevision:
    piRpcIntegrationRuntimePolicy.conversationPolicyRevision,
  ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
  planDigest: sha256,
  planId: "plan_pi_rpc_test",
  revision: "1",
  state: "active",
  vouchPolicyRevision: piRpcIntegrationRuntimePolicy.vouchPolicyRevision,
};

const pathIdentity = (input: {
  readonly inode: bigint;
  readonly path: string;
  readonly size: bigint;
  readonly type: PiRpcFilesystemIdentity["type"];
}): PiRpcBoundPathIdentity => {
  const identity: PiRpcFilesystemIdentity = {
    changedAtNanoseconds: 1n,
    device: 1n,
    inode: input.inode,
    linkCount: 1n,
    mode: input.type === "directory" ? 0o4_0700 : 0o10_0700,
    modifiedAtNanoseconds: 1n,
    size: input.size,
    type: input.type,
  };
  return {
    nofollow: { identity, path: input.path },
    realpath: { identity, path: input.path },
  };
};

const resolvedArtifact: ResolvedPiRpcArtifact = {
  closureSha256: sha256,
  entries: [
    {
      byteCount: 256,
      executable: false,
      ordinal: 0,
      relativePath: "package.json",
      sha256,
    },
  ],
  entryPath: authorization.artifact.entryPath,
  entryPhysicalIdentity: pathIdentity({
    inode: 2n,
    path: authorization.artifact.entryPath,
    size: 3n,
    type: "file",
  }),
  entrySha256: sha256,
  excludedBinEntryCount: 0,
  fileCount: 2,
  interpreterPath: authorization.artifact.interpreterPath,
  interpreterPhysicalIdentity: pathIdentity({
    inode: 3n,
    path: authorization.artifact.interpreterPath,
    size: 4n,
    type: "file",
  }),
  interpreterSha256: sha256,
  interpreterVersion: "24.19.0",
  manifestBytes: 256,
  packageClosureSha256: sha256,
  packageName: "@earendil-works/pi-coding-agent",
  packageRootPath: authorization.artifact.packageRootPath,
  packageRootPhysicalIdentity: pathIdentity({
    inode: 4n,
    path: authorization.artifact.packageRootPath,
    size: 1024n,
    type: "directory",
  }),
  packageVersion: "0.84.2",
  totalBytes: 1024,
};

const inaccessibleManager = {} as ProcessResourceManagerService;
const inaccessibleScanner = {} as InstalledHarnessScannerService;

const applicationWith = (
  database: Partial<NodeDatabaseResource>,
): PiRpcRuntimeProbeApplication => ({
  database: database as NodeDatabaseResource,
  installedHarnesses: inaccessibleScanner,
  manager: inaccessibleManager,
});

type PermitCommandResult = Effect.Success<
  ReturnType<NodeDatabaseResource["issuePiRpcIntegrationPermit"]>
>;

const permitCommandResult = (
  delivery: "duplicate" | "new" = "new",
): PermitCommandResult => ({
  delivery,
  permit: {
    adapterVersion: authorization.adapterVersion,
    authorizationRevision: authorization.revision,
    closureSha256: authorization.artifact.closureSha256,
    conversationPolicyRevision: authorization.conversationPolicyRevision,
    entrySha256: authorization.artifact.entrySha256,
    expiresAt: "2026-08-17T12:00:02.000Z",
    fenceId: identity.fenceId,
    id: identity.permitId,
    interpreterSha256: authorization.artifact.interpreterSha256,
    issuedAt: "2026-08-17T12:00:00.000Z",
    ownerKind: "pi-rpc-probe",
    runtimeSessionId: identity.runtimeSessionId,
    scopeCommandId: "probe_request_test",
    state: "issued",
    vouchPolicyRevision: authorization.vouchPolicyRevision,
  },
  recordedAt: "2026-08-17T12:00:00.000Z",
});

const delivered = (delivery: "duplicate" | "new" = "new") =>
  Effect.succeed(permitCommandResult(delivery));

describe("Pi RPC public probe permit lifecycle", () => {
  it("keeps the no-model conversation handshake within two seconds", () => {
    expect(PI_RPC_NO_MODEL_HANDSHAKE_TIMEOUT_MILLISECONDS).toBe(1800);
    expect(PI_RPC_NO_MODEL_HANDSHAKE_TIMEOUT_MILLISECONDS).toBeLessThanOrEqual(
      2000,
    );
  });

  it("retries a failed settlement and serializes a racing settlement", async () => {
    let attempts = 0;
    const application = applicationWith({
      settlePiRpcIntegrationPermit: () => {
        attempts += 1;
        return attempts === 1
          ? Effect.fail(
              makeNodeRuntimeError(
                "storage_failed",
                "Injected first settlement failure.",
              ),
            )
          : delivered();
      },
    });
    const lifecycle = await Effect.runPromise(
      makePiRpcProbePermitLifecycle({
        application,
        authorization,
        identity,
      }),
    );

    const outcomes = await Effect.runPromise(
      Effect.all(
        [
          settlePiRpcProbePermitOnce(lifecycle, "failed").pipe(Effect.result),
          settlePiRpcProbePermitOnce(lifecycle, "completed").pipe(
            Effect.result,
          ),
        ],
        { concurrency: "unbounded" },
      ),
    );
    await Effect.runPromise(settlePiRpcProbePermitOnce(lifecycle, "completed"));

    expect(
      outcomes.filter((outcome) => outcome._tag === "Failure"),
    ).toHaveLength(1);
    expect(attempts).toBe(2);
  });

  it("finishes durable dispatch when interrupted after durable issue", async () => {
    const observation = await Effect.runPromise(
      Effect.gen(function* () {
        const issueStarted = yield* Deferred.make<true>();
        const releaseIssue = yield* Deferred.make<true>();
        const dispatched = yield* Deferred.make<true>();
        let settlementCount = 0;
        const application = applicationWith({
          dispatchPiRpcIntegrationPermit: () =>
            Deferred.succeed(dispatched, true).pipe(
              Effect.as(permitCommandResult()),
            ),
          issuePiRpcIntegrationPermit: () =>
            Deferred.succeed(issueStarted, true).pipe(
              Effect.andThen(Deferred.await(releaseIssue)),
              Effect.as(permitCommandResult()),
            ),
          settlePiRpcIntegrationPermit: () => {
            settlementCount += 1;
            return delivered();
          },
        });
        const fiber = yield* Effect.forkChild(
          issueAndDispatchPiRpcProbePermit({
            application,
            authorization,
            identity,
            scopeCommandId: "probe_request_test",
          }),
        );
        yield* Deferred.await(issueStarted);
        const interruption = yield* Effect.forkChild(Fiber.interrupt(fiber));
        yield* Deferred.succeed(releaseIssue, true);
        yield* Deferred.await(dispatched);
        yield* Fiber.join(interruption);
        return {
          exit: yield* Fiber.await(fiber),
          settlementCount,
        };
      }),
    );

    expect(observation.exit._tag).toBe("Failure");
    expect(observation.settlementCount).toBe(1);
  });

  it("denies duplicate issue delivery before dispatch or launch", async () => {
    let dispatchCount = 0;
    const application = applicationWith({
      dispatchPiRpcIntegrationPermit: () => {
        dispatchCount += 1;
        return delivered();
      },
      issuePiRpcIntegrationPermit: () => delivered("duplicate"),
    });

    const failure = await Effect.runPromise(
      issueAndDispatchPiRpcProbePermit({
        application,
        authorization,
        identity,
        scopeCommandId: "probe_request_duplicate",
      }).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      code: "storage_conflict",
      retryable: true,
    });
    expect(failure.message).toContain("duplicate process launch is denied");
    expect(dispatchCount).toBe(0);
  });
});

describe("Pi RPC public probe artifact authorization", () => {
  it("matches the exact persisted artifact projection without directory size", () => {
    const projected = projectPiRpcArtifactAuthorization(resolvedArtifact);
    const active: PiRpcAuthorizationProjection = {
      ...authorization,
      artifact: projected as PiRpcAuthorizationProjection["artifact"],
    };

    expect(projected.packageRootIdentity).toEqual({ device: 1, inode: 4 });
    expect(projected.packageRootIdentity).not.toHaveProperty("sizeBytes");
    expect(authorizationMatchesPiRpcArtifact(active, resolvedArtifact)).toBe(
      true,
    );
  });
});
