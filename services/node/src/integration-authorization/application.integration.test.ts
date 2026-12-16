import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { readSessionHistory } from "../discovery/sessions/index.js";
import { makeCodexThreadStore } from "../discovery/sources/index.js";
import { authorizedCodexExecutable } from "../harness/codex/index.js";
import {
  executeNodeSnapshotRequest,
  type NodeSnapshotRequestServices,
} from "../node-snapshot/index.js";
import type { ResolvedProfilePaths } from "../runtime/index.js";
import { processResourceManagerRevokeCodexAuthorization } from "../runtime/process/resource/contract/index.js";
import {
  makeTestProcessResourceManager,
  withCodexIntegrationAuthorization,
} from "../runtime/process/resource/index.js";
import {
  applyCodexIntegrationAuthorization,
  createCodexIntegrationPlan,
  dispatchCodexIntegrationPermit,
  issueCodexIntegrationPermit,
  startCodexIntegrationPermit,
} from "../runtime/process/resource/integration-authorization/index.js";
import { nodeDatabaseInternals } from "../storage/database/index.js";
import { configureDatabase } from "../storage/schema/index.js";
import { scopedDirectory } from "../testing/database-files.js";

import {
  codexIntegrationApplication,
  removeVendorIntegration,
} from "./application.js";

/** One Node's files under its own root, as a separate profile keeps them. */
const pathsIn = (root: string): ResolvedProfilePaths => {
  mkdirSync(join(root, "state"), { recursive: true });
  return {
    connectionDescriptorPath: join(root, "connection.json"),
    credentialPath: join(root, "auth.token"),
    databasePath: join(root, "state", "maia.sqlite"),
    endpointAddress: join(root, "node.sock"),
    lockPath: join(root, "instance.lock"),
    observabilityPath: join(root, "events.ndjson"),
    profile: "test",
    runtimeDirectory: root,
    stateDirectory: join(root, "state"),
    transport: "unix",
  };
};

const withRaw = <TValue>(
  path: string,
  use: (database: DatabaseSync) => TValue,
): TValue => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  try {
    return use(database);
  } finally {
    database.close();
  }
};

const policy = {
  adapterVersion: "codex-0.147.0",
  sandboxPolicyRevision: "sandbox-v1",
  vouchPolicyRevision: "vouch-v1",
} as const;

/** Approves a Codex binary at `executablePath`, as plan and apply record it. */
const approveCodex = (
  database: DatabaseSync,
  input: {
    readonly at: string;
    readonly executablePath: string;
    readonly id: string;
  },
) => {
  createCodexIntegrationPlan(database, {
    commandId: `command_plan_${input.id}`,
    planId: `plan_${input.id}`,
    recordedAt: input.at,
    requestDigest: `digest_plan_${input.id}`,
    target: {
      ...policy,
      executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
      executablePath: input.executablePath,
      executableSha256: "a".repeat(64),
      ownerKinds: ["codex-probe", "codex-session"],
    },
  });
  applyCodexIntegrationAuthorization(database, {
    commandId: `command_apply_${input.id}`,
    planId: `plan_${input.id}`,
    policy,
    recordedAt: input.at.replace(/\.000Z$/u, ".500Z"),
    requestDigest: `digest_apply_${input.id}`,
  });
};

/**
 * Node A at the moment of its snapshot: Codex approved at A's path, and a
 * Codex process started under that approval and still running.
 */
const seedNodeA = (database: DatabaseSync) => {
  approveCodex(database, {
    at: "2024-08-16T10:00:01.000Z",
    executablePath: "/node-a/bin/codex",
    id: "node_a",
  });
  const issued = issueCodexIntegrationPermit(database, {
    commandId: "command_issue_a",
    fenceId: "fence_a",
    ownerKind: "codex-session",
    policy,
    recordedAt: "2024-08-16T10:00:03.000Z",
    requestDigest: "digest_issue_a",
    scopeCommandId: "scope_issue_a",
  });
  const permit = { permitId: issued.permit.id, policy, revision: "1" };
  dispatchCodexIntegrationPermit(database, {
    ...permit,
    commandId: "command_dispatch_a",
    recordedAt: "2024-08-16T10:00:03.100Z",
    requestDigest: "digest_dispatch_a",
  });
  startCodexIntegrationPermit(database, {
    ...permit,
    commandId: "command_start_a",
    processTreeId: "process_a",
    recordedAt: "2024-08-16T10:00:03.200Z",
    requestDigest: "digest_start_a",
  });
};

const servicesOf = (
  database: NodeSnapshotRequestServices["database"],
): NodeSnapshotRequestServices => ({
  database,
  maiaVersion: "0.1.0-test",
  profile: "test",
});

const acquire = (paths: ResolvedProfilePaths) =>
  nodeDatabaseInternals.acquireAtVersion(
    paths,
    nodeDatabaseInternals.latestSchemaVersion,
  );

/** Snapshots Node A and restores it onto Node B, through B's next start. */
const restoreAOntoB = (root: string) =>
  Effect.gen(function* () {
    const pathsA = pathsIn(join(root, "a"));
    const pathsB = pathsIn(join(root, "b"));
    const path = join(root, "node-a.maia-snapshot");
    const nodeA = yield* acquire(pathsA);
    withRaw(pathsA.databasePath, seedNodeA);
    yield* executeNodeSnapshotRequest(servicesOf(nodeA), {
      method: "node.snapshot.create",
      parameters: { path },
    });
    yield* nodeA.release;
    const nodeB = yield* acquire(pathsB);
    const previewed = yield* executeNodeSnapshotRequest(servicesOf(nodeB), {
      method: "node.snapshot.restore.preview",
      parameters: { commandId: "command_restore_b", path },
    });
    if (previewed.method !== "node.snapshot.restore.preview")
      throw new TypeError("expected a preview");
    const { commandId, digest, inputDigest, proof, revision, validUntil } =
      previewed;
    yield* executeNodeSnapshotRequest(servicesOf(nodeB), {
      method: "node.snapshot.restore.confirm",
      parameters: {
        commandId,
        digest,
        inputDigest,
        path,
        proof,
        revision,
        validUntil,
      },
    });
    yield* nodeB.release;
    return pathsB;
  });

/**
 * A stand-in `codex app-server` holding one thread with one user message:
 * it answers `initialize` and `thread/read`, which a legacy thread's history
 * read sends.
 */
const STAND_IN_CODEX = `
const thread = { createdAt: 0, cwd: "/", ephemeral: false, id: "thread_restored", preview: "", source: "cli", status: { type: "notLoaded" }, updatedAt: 1 };
const items = [{ content: [{ text: "Refactor the parser.", type: "text" }], type: "userMessage" }];
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    const result = method === "initialize"
      ? { userAgent: "maia_node/0.160.0 (test)" }
      : method === "thread/read"
        ? { thread: { ...thread, turns: params.includeTurns ? [{ id: "turn_1", items }] : [] } }
        : undefined;
    if (result !== undefined) process.stdout.write(JSON.stringify({ id, result }) + "\\n");
  }
});
`;

/**
 * A history read the way the Node composes one: Codex's thread store
 * launches the approved `codex app-server`, played here by the stand-in once
 * the approval lets the launch through.
 */
const historyOn = (
  root: string,
  database: Effect.Success<ReturnType<typeof acquire>>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const driver = join(root, "codex.mjs");
    yield* fileSystem.writeFileString(driver, STAND_IN_CODEX);
    const resolveApproved = authorizedCodexExecutable(() =>
      database.showCodexIntegrationAuthorization(),
    );
    const codex = makeCodexThreadStore({
      environment: Object.fromEntries([["PATH", process.env.PATH]]),
      fileSystem,
      maiaVersion: "0.0.0",
      manager: makeTestProcessResourceManager().manager,
      resolveExecutable: () =>
        resolveApproved().pipe(
          Effect.as({
            executable: process.execPath,
            prefixArguments: [driver],
          }),
        ),
      temporaryDirectory: join(root, "codex-tmp"),
    });
    return readSessionHistory(
      {
        claude: { messages: () => Effect.die("Claude is not read here.") },
        codex,
        database,
      },
      {
        limit: 10,
        target: {
          executor: "codex-cli",
          kind: "native",
          nativeId: "thread_restored",
        },
      },
    );
  });

describe("an approval restored onto another profile (F3)", () => {
  effectIt.effect(
    "fences Codex until a person approves it on this host, and the refusal names that step",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2099-01-01T00:00:00.000Z"));
        const root = yield* scopedDirectory;
        const pathsB = yield* restoreAOntoB(root);
        const nodeB = yield* acquire(pathsB);
        /** Node B's manager runs none of the trees Node A started. */
        const nodeBTrees = {
          ...makeTestProcessResourceManager().manager,
          [processResourceManagerRevokeCodexAuthorization]: () =>
            Effect.succeed({ matchedTrees: 0, state: "clean" as const }),
        };
        const manager = yield* withCodexIntegrationAuthorization({
          databasePath: pathsB.databasePath,
          enabled: true,
          manager: nodeBTrees,
        });
        const read = yield* historyOn(root, nodeB);

        const fenced = yield* Effect.flip(read);
        expect(
          (yield* nodeB.showCodexIntegrationAuthorization())?.authorization
            .state,
        ).toBe("cleanup_unknown");
        expect(fenced.message).toContain(
          "after a crash or a restore from another Node's snapshot. To approve it on this host again, run 'maia integration remove codex', then 'maia integration plan codex' and 'apply'.",
        );

        const removed = yield* removeVendorIntegration(
          {
            database: nodeB,
            installedHarnesses: { scan: () => Effect.succeed([]) },
            manager,
          },
          codexIntegrationApplication,
          {
            commandId: "command_remove_b",
            requestDigest: createHash("sha256")
              .update("integration.remove.codex command_remove_b")
              .digest("hex"),
          },
        );
        expect(removed.authorization.state).toBe("revoked");
        const unapproved = yield* Effect.flip(read);
        expect(unapproved.message).toBe(
          "Codex is not authorized on this node. Run 'maia integration plan codex' and 'apply'.",
        );

        withRaw(pathsB.databasePath, (database) => {
          approveCodex(database, {
            at: "2099-06-01T00:00:01.000Z",
            executablePath: "/node-b/bin/codex",
            id: "node_b",
          });
        });
        const history = yield* read;
        expect(history.messages.map(({ text }) => text)).toEqual([
          "Refactor the parser.",
        ]);
        yield* nodeB.release;
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );
});
