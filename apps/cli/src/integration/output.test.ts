import assert from "node:assert/strict";
import test from "node:test";

import type {
  IntegrationRemoveCodexResult,
  IntegrationStatusCodexResult,
} from "@maiaos/sdk";

import { formatIntegrationRemove, formatIntegrationStatus } from "./output.js";

const authorizationIdentity = {
  adapterVersion: "codex-adapter-v1",
  executableSha256: "a".repeat(64),
  ownerKinds: ["codex-probe", "codex-session"],
  planDigest: "b".repeat(64),
  planId: "plan_codex_01",
  revision: "2",
  sandboxPolicyRevision: "sandbox-v1",
  vouchPolicyRevision: "vouch-v1",
} as const;

const removal = {
  delivery: "new",
  integration: "codex",
  invalidatedIssuedPermits: 0,
  method: "integration.remove.codex",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_remove",
    createdAt: "2026-08-16T12:00:00.000Z",
    eventCursor: "1",
    method: "integration.remove.codex",
    receiptId: "receipt_remove",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "authorization_1", type: "integration-authorization" },
    updatedAt: "2026-08-16T12:00:00.000Z",
  },
  releaseQualified: false,
  remainingUnsettledPermits: 0,
  schemaVersion: 1,
} as const;

const fenced: IntegrationRemoveCodexResult = {
  ...removal,
  authorization: { ...authorizationIdentity, state: "cleanup_unknown" },
  outcome: "cleanup_unknown",
};

const revoked: IntegrationRemoveCodexResult = {
  ...removal,
  authorization: { ...authorizationIdentity, state: "revoked" },
  outcome: "revoked",
};

void test("a remove that settles cleanup_unknown names the restart that lifts the fence", () => {
  assert.equal(
    formatIntegrationRemove({
      command: "integration.remove",
      result: fenced,
    }),
    "codex\tcleanup_unknown\t2\nnext: end any leftover codex or maia-process-host process, restart the Node, then maia integration remove codex once more, plan and apply\n",
  );
  assert.equal(
    formatIntegrationRemove({
      command: "integration.remove",
      result: revoked,
    }),
    "codex\trevoked\t2\n",
  );
});

const fencedStatus: IntegrationStatusCodexResult = {
  integration: "codex",
  items: [
    {
      activeUnsettledPermits: 0,
      authorization: { ...authorizationIdentity, state: "cleanup_unknown" },
      authorizationAvailable: true,
      nextAction: "inspect_cleanup_unknown",
      revokingUnsettledPermits: 0,
    },
  ],
  method: "integration.status.codex",
  releaseQualified: false,
  schemaVersion: 1,
};

void test("a fenced status names the remove, then the restart if it settles cleanup_unknown again", () => {
  assert.equal(
    formatIntegrationStatus({
      command: "integration.status",
      result: fencedStatus,
    }),
    "codex\tcleanup_unknown\t2\tinspect_cleanup_unknown\nnext: end any leftover codex or maia-process-host process, then maia integration remove codex; if it settles cleanup_unknown again, restart the Node and remove once more; then plan and apply\n",
  );
});
