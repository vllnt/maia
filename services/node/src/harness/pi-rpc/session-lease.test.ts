import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import type {
  ProviderCredentialLease,
  ProviderCredentialLeaseAuthority,
} from "../../provider/lease-authority.js";
import type { PiManagedSessionActivationInput } from "../pi-managed/index.js";

import { piRpcFailure } from "./contract/index.js";
import {
  hydratePiRpcProviderAuth,
  releasePiRpcProviderLeaseAfterCleanup,
} from "./session-lease.js";

const roots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...roots].map(async (root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const nullValue = JSON.parse("null") as null;

const lease = (sessionId: string): ProviderCredentialLease => ({
  acquiredAt: "2026-01-01T00:00:00.000Z",
  credentialId: "credential_test",
  expiresAt: "2026-01-01T00:05:00.000Z",
  fencingEpoch: 1,
  leaseId: "lease_test",
  model: "openai-codex/gpt-5.6-luna",
  operationDigest: `sha256:${"a".repeat(64)}`,
  operationId: "operation_test",
  ownerKind: "pi-managed-session",
  poolId: "openai-codex",
  providerId: "openai-codex",
  reason: nullValue,
  revision: 1,
  sessionId,
  state: "active",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const fakeLeases = (calls: string[]): ProviderCredentialLeaseAuthority => ({
  acquire: (input) =>
    Effect.sync(() => {
      calls.push(`acquire:${input.sessionId}`);
      return lease(input.sessionId);
    }),
  activeCredentialIds: () => Effect.succeed(new Set<string>()),
  hydrate: (input) =>
    Effect.sync(() => {
      calls.push(`hydrate:${input.leaseId}`);
      return {
        access: "test-access",
        accountId: "test-account",
        expires: 1_700_000_000_000,
        refresh: "test-refresh",
        type: "oauth" as const,
      };
    }),
  reconcile: Effect.succeed(0),
  release: (input) =>
    Effect.sync(() => {
      calls.push(`release:${input.leaseId}`);
      return { ...lease(input.sessionId), state: "released" as const };
    }),
});

const activation = (root: string): PiManagedSessionActivationInput => ({
  activationAttemptId: "launching:lease",
  commandId: "command_lease",
  nodePrivateRoot: root,
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  provider: {
    model: "openai-codex/gpt-5.6-luna",
    poolId: "openai-codex",
    providerId: "openai-codex",
  },
  request: { kind: "start" },
  sessionId: "session_lease",
  turns: {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.sync((): undefined => undefined),
    onCompleted: () => Effect.void,
    onFailed: () => Effect.void,
    onInterrupted: () => Effect.void,
    onStarted: () => Effect.void,
  },
  workingDirectory: root,
  workspaceId: "workspace_lease",
});

describe("Pi RPC provider leases", () => {
  it("releases the lease after clean conversation cleanup", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-pi-rpc-lease-"));
    roots.add(root);
    const agentDirectory = join(root, "agent");
    await mkdir(agentDirectory, { mode: 0o700 });
    await chmod(agentDirectory, 0o700);
    const calls: string[] = [];
    const authority = fakeLeases(calls);
    const held = await Effect.runPromise(
      hydratePiRpcProviderAuth({
        activation: activation(root),
        agentDirectory,
        providerLeases: authority,
      }),
    );
    await Effect.runPromise(
      releasePiRpcProviderLeaseAfterCleanup(
        authority,
        held,
        Effect.succeed({ state: "clean" }),
      ),
    );
    expect(calls).toEqual([
      "acquire:session_lease",
      "hydrate:lease_test",
      "release:lease_test",
    ]);
  });

  it("preserves the lease when cleanup is uncertain", async () => {
    const calls: string[] = [];
    const authority = fakeLeases(calls);
    await Effect.runPromise(
      releasePiRpcProviderLeaseAfterCleanup(
        authority,
        lease("session_lease"),
        Effect.succeed({
          failure: piRpcFailure("cleanup_unknown", "cleanup unknown"),
          state: "cleanup_unknown",
        }),
      ),
    );
    expect(calls).toEqual([]);
  });
});
