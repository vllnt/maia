import assert from "node:assert/strict";
import test from "node:test";

import { formatSecretResult } from "./format.js";

const at = "2026-11-24T10:00:00.000Z";
const DIGEST = `sha256:${"b".repeat(64)}`;
const NAME = "deploy_key";

const preview = {
  actorId: "actor_local_user",
  expectedRevision: "0",
  expiresAt: "2026-11-24T10:05:00.000Z",
  inputDigest: DIGEST,
  issuedAt: at,
  method: "secret.set.preview",
  name: NAME,
} as const;

void test("a preview line names where a bound secret goes and which Sessions may use it", () => {
  const bound = {
    ...preview,
    header: "authorization",
    origin: "https://api.example.com",
  } as const;
  assert.equal(
    formatSecretResult({
      command: "secret.set.preview",
      result: {
        ...bound,
        projectId: "project_one",
        workspaceId: "workspace_one",
      },
    }),
    `${NAME}\tsent to https://api.example.com in authorization, used by Sessions of workspace_one in project_one\texpected revision 0\tvalid until 2026-11-24T10:05:00.000Z\n`,
  );
  assert.equal(
    formatSecretResult({ command: "secret.set.preview", result: bound }),
    `${NAME}\tsent to https://api.example.com in authorization, reaches no Session\texpected revision 0\tvalid until 2026-11-24T10:05:00.000Z\n`,
  );
});

void test("a preview line names the secret, its revision and its expiry", () => {
  assert.equal(
    formatSecretResult({
      command: "secret.set.preview",
      result: {
        actorId: "actor_local_user",
        expectedRevision: "0",
        expiresAt: "2026-11-24T10:05:00.000Z",
        inputDigest: DIGEST,
        issuedAt: at,
        method: "secret.set.preview",
        name: NAME,
      },
    }),
    `${NAME}\tsent nowhere, reaches no Session\texpected revision 0\tvalid until 2026-11-24T10:05:00.000Z\n`,
  );
});

void test("a confirmation line names the secret, its receipt and its delivery", () => {
  assert.equal(
    formatSecretResult({
      command: "secret.set.confirm",
      result: {
        commandId: "command_secret1",
        delivery: "new",
        inputDigest: DIGEST,
        method: "secret.set.confirm",
        name: NAME,
        receipt: {
          actorId: "actor_local_user",
          aggregateRevision: "1",
          commandId: "command_secret1",
          createdAt: at,
          eventCursor: "3",
          method: "secret.set.confirm",
          receiptId: "receipt_secret1",
          schemaVersion: 1,
          state: "succeeded",
          target: { id: NAME, type: "secret" },
          updatedAt: at,
        },
      },
    }),
    `${NAME}\tset\treceipt_secret1\tnew\n`,
  );
});
