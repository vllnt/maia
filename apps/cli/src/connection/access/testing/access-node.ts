import type { MaiaTransport } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../../../index.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../../testing/scripted-node.js";

export const at = "2026-10-02T12:00:00.000Z";
export const expiresAt = "2026-10-02T12:00:30.000Z";
export const proof = "p".repeat(43);
export const inputDigest = `sha256:${"b".repeat(64)}`;
export const grantId = `grant_${"a".repeat(32)}`;
export const poolId = `pool_${"c".repeat(32)}`;
export const project = { id: "project_01", kind: "project" } as const;
export const container = { id: "container_01", kind: "workspace" } as const;
export const issued = {
  actorId: "actor_local_user",
  expiresAt,
  inputDigest,
  issuedAt: at,
  proof,
} as const;

export const grant = {
  connectionId: "connection_01",
  createdAt: at,
  grantId,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  scope: project,
  state: "active",
  updatedAt: at,
} as const;
export const grantChange = {
  commandId: "command_grant",
  connectionId: "connection_01",
  granted: true,
  scope: project,
} as const;
export const grantConfirmation = {
  ...grantChange,
  expectedRevision: "0",
  inputDigest,
  proof,
} as const;
export const grantPreviewed = {
  ...grantConfirmation,
  ...issued,
  method: "connection.grant.set.preview",
} as const;
export const receipt = (
  target: { id: string; type: string },
  method: string,
  commandId: string,
) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId,
    createdAt: at,
    eventCursor: "3",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target,
    updatedAt: at,
  }) as const;
export const grantConfirmed = {
  actorId: "actor_local_user",
  commandId: "command_grant",
  delivery: "new",
  expectedRevision: "0",
  grant,
  inputDigest,
  method: "connection.grant.set.confirm",
  receipt: receipt(
    { id: grantId, type: "connection_grant" },
    "connection.grant.set.confirm",
    "command_grant",
  ),
} as const;

export const pool = {
  createdAt: at,
  members: ["connection_01", "connection_02"],
  mode: "rotate",
  poolId,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  scope: container,
  updatedAt: at,
} as const;
export const poolChange = {
  commandId: "command_pool",
  members: ["connection_01", "connection_02"],
  mode: "rotate",
  scope: container,
} as const;
export const poolConfirmation = {
  ...poolChange,
  expectedRevision: "0",
  inputDigest,
  proof,
} as const;
export const poolPreviewed = {
  ...poolConfirmation,
  ...issued,
  method: "connection.pool.set.preview",
} as const;
export const poolConfirmed = {
  actorId: "actor_local_user",
  commandId: "command_pool",
  delivery: "new",
  expectedRevision: "0",
  inputDigest,
  method: "connection.pool.set.confirm",
  pool,
  receipt: receipt(
    { id: poolId, type: "connection_pool" },
    "connection.pool.set.confirm",
    "command_pool",
  ),
} as const;

/** The CLI over a scripted Node that records request payloads; stdin is `input` as JSON. */
export const fixture = (
  transport: (requests: unknown[]) => MaiaTransport,
  input: unknown,
) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.sync(() => JSON.stringify(input)),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const dependencies = scriptedDependencies(
    scriptedConnector(scriptedConnection(transport(requests))),
  );
  const cli = makeCli(dependencies);
  return {
    dependencies,
    io,
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr,
    stdout,
  };
};

export const answering = (answer: ScriptedAnswer, input?: unknown) =>
  fixture((requests) => scriptedTransport(() => answer, requests), input);
