import { Buffer } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { MAX_TERMINAL_RESPONSE_BYTES } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import { nodeDatabaseInternals } from "../../storage/database/index.js";
import { makeLiveTerminalOutput } from "../live/index.js";
import { liveTerminalCommandRequestDigest } from "../storage/commands/index.js";

import { decorateTerminalEvents, executeTerminalRequest } from "./requests.js";

const actorId = "actor_local_user";

const pathsIn = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

const openDatabase = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-terminal-requests-"))),
    (directory) =>
      Effect.promise(() => rm(directory, { force: true, recursive: true })),
  );
  return yield* Effect.acquireRelease(
    nodeDatabaseInternals.acquireAtVersion(
      pathsIn(root),
      nodeDatabaseInternals.latestSchemaVersion,
    ),
    (database) => Effect.orDie(database.release),
  );
});

const registerWorkspace = Effect.fn(function* (
  database: Effect.Success<typeof openDatabase>,
) {
  const parameters = {
    commandId: "command_terminal_project",
    expectedRevision: "0" as const,
    name: "Terminal",
    rootPath: "/repositories/terminal",
  };
  const registered = yield* database.registerProject({
    actorId,
    inspected: {
      branch: "main",
      dirty: false,
      gitCommonDirectory: "/repositories/terminal/.git",
      gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
      headRevision: "a".repeat(40),
      rootIdentity: { device: 1n, inode: 1n },
      rootPath: parameters.rootPath,
    },
    parameters,
    requestDigest: projectWorkspaceRequestDigest({
      method: "project.register",
      parameters,
    }),
    verifyRepositoryIdentity: Effect.void,
  });
  return registered.workspace.id;
});

it.effect(
  "creates one durable terminal and replays the persisted result for the same command",
  () =>
    Effect.gen(function* () {
      const database = yield* openDatabase;
      const workspaceId = yield* registerWorkspace(database);
      const create = {
        method: "terminal.create",
        parameters: {
          commandId: "command_terminal",
          expectedRevision: "0",
          workspaceId,
        },
      } as const;
      const first = yield* executeTerminalRequest(database, create);
      if (first.method !== "terminal.create" || !("accepted" in first))
        throw new Error("Unexpected terminal result.");
      expect(first).toMatchObject({ accepted: false, delivery: "new" });
      const replay = yield* executeTerminalRequest(database, create);
      expect(replay).toEqual({ ...first, delivery: "duplicate" });
      expect(
        yield* executeTerminalRequest(database, {
          method: "terminal.list",
          parameters: { afterCursor: "0", limit: 10, workspaceId },
        }),
      ).toMatchObject({ items: [{ id: first.terminal.id }] });
      expect(
        yield* executeTerminalRequest(database, {
          method: "terminal.show",
          parameters: { terminalId: first.terminal.id },
        }),
      ).toMatchObject({ terminal: { id: first.terminal.id } });
    }).pipe(Effect.scoped),
);

it.effect(
  "rejects a reused command identity with different terminal input",
  () =>
    Effect.gen(function* () {
      const database = yield* openDatabase;
      const workspaceId = yield* registerWorkspace(database);
      yield* executeTerminalRequest(database, {
        method: "terminal.create",
        parameters: {
          commandId: "command_terminal",
          expectedRevision: "0",
          workspaceId,
        },
      });
      const failure = yield* Effect.flip(
        executeTerminalRequest(database, {
          method: "terminal.create",
          parameters: {
            commandId: "command_terminal",
            expectedRevision: "0",
            workspaceId: "workspace_other",
          },
        }),
      );
      expect(failure.code).toBe("storage_conflict");
    }).pipe(Effect.scoped),
);

it.effect("reports an unknown terminal as a typed not-found failure", () =>
  Effect.gen(function* () {
    const database = yield* openDatabase;
    const failure = yield* Effect.flip(
      executeTerminalRequest(database, {
        method: "terminal.show",
        parameters: { terminalId: "terminal_missing" },
      }),
    );
    expect(failure.code).toBe("resource_not_found");
  }).pipe(Effect.scoped),
);

it.effect(
  "decorates authorized live terminal replies matching (terminalId, generation), omits legacy rows, and trims oldest live blocks under 768 KiB",
  () =>
    Effect.gen(function* () {
      const database = yield* openDatabase;
      const workspaceId = yield* registerWorkspace(database);
      const legacy = yield* executeTerminalRequest(database, {
        method: "terminal.create",
        parameters: {
          commandId: "command_legacy_term",
          expectedRevision: "0",
          workspaceId,
        },
      });
      if (legacy.method !== "terminal.create") throw new Error("unexpected");

      const liveParameters = {
        columns: 80,
        commandId: "command_live_term",
        expectedRevision: "0" as const,
        mode: "interactive" as const,
        rows: 24,
        workspaceId,
      };
      const prepared = yield* database.prepareLiveTerminalCreate({
        parameters: liveParameters,
        requestDigest: liveTerminalCommandRequestDigest(
          "terminal.create",
          liveParameters,
        ),
      });
      const liveId = prepared.mutation.terminalId;
      const output = yield* makeLiveTerminalOutput();
      yield* output.open(liveId, 1, 0n);
      yield* output.append({
        bytes: Buffer.from(
          "\u001B]7;file:///tmp/demo\u0007\u001B]133;A\u0007\u001B]133;B\u0007\u001B]133;C\u0007hi\u001B]133;D;0\u0007",
          "utf8",
        ),
        generation: 1,
        terminalId: liveId,
      });

      const shown = yield* executeTerminalRequest(
        database,
        { method: "terminal.show", parameters: { terminalId: liveId } },
        output.liveMetadata,
      );
      if (shown.method !== "terminal.show") throw new Error("unexpected");
      expect(shown.live).toMatchObject({
        block: { cwd: "/tmp/demo", exitCode: 0, startCursor: "1" },
        generation: 1,
        terminalId: liveId,
      });

      if (!("terminal" in legacy)) throw new Error("expected legacy terminal");
      const legacyShown = yield* executeTerminalRequest(
        database,
        {
          method: "terminal.show",
          parameters: { terminalId: legacy.terminal.id },
        },
        output.liveMetadata,
      );
      if (legacyShown.method !== "terminal.show") throw new Error("unexpected");
      expect(legacyShown.live).toBeUndefined();

      const listed = yield* executeTerminalRequest(
        database,
        {
          method: "terminal.list",
          parameters: { afterCursor: "0", limit: 10, workspaceId },
        },
        output.liveMetadata,
      );
      if (listed.method !== "terminal.list") throw new Error("unexpected");
      expect(listed.live).toHaveLength(1);
      expect(listed.live?.[0]?.terminalId).toBe(liveId);

      // live snapshot is independent of --after and omits legacy terminals.
      const events = yield* executeTerminalRequest(
        database,
        {
          method: "terminal.events.list",
          parameters: {
            afterTerminalCursor: "0",
            limit: 10,
            terminalId: liveId,
          },
        },
        output.liveMetadata,
      );
      if (events.method !== "terminal.events.list")
        throw new Error("unexpected");
      expect(events.live?.events).toHaveLength(1);

      // Near 768 KiB byte cap: keeps durable items whole and drops oldest live blocks with truncated: true.
      const liveCap = (
        shown.terminal as Extract<
          typeof shown.terminal,
          { readonly generation: number }
        >
      ).capability;
      const bigBase64 = Buffer.alloc(32 * 1024, 0x61).toString("base64");
      const durableItems = Array.from({ length: 17 }, (_, index) => ({
        bytesBase64: bigBase64,
        capability: liveCap,
        cursor: String(index + 1),
        recordedAt: "2026-08-12T00:00:00.000Z",
        schemaVersion: "maia.terminal-observer-event/v1alpha1" as const,
        terminalGeneration: 1,
        terminalId: liveId,
        type: "output" as const,
      }));
      const largeBlocks = Array.from({ length: 256 }, (_, index) => ({
        cwd: `/${String(index).padStart(4, "0")}/${"x".repeat(500)}`,
        endCursor: String(index + 1),
        endedAt: "2026-08-12T00:00:01.000Z",
        exitCode: index % 256,
        id: `blk_1_${String(index + 1)}_0`,
        startCursor: String(index + 1),
        startedAt: "2026-08-12T00:00:00.000Z",
        type: "block" as const,
      }));
      const clipped = decorateTerminalEvents(
        {
          headTerminalCursor: "17",
          items: durableItems,
          method: "terminal.events.list",
          terminalId: liveId,
        },
        1,
        {
          liveEvents: () => ({ events: largeBlocks, generation: 1 }),
          liveSummary: () => {
            return;
          },
        },
      );
      if (clipped.method !== "terminal.events.list")
        throw new Error("unexpected");
      expect(clipped.items).toHaveLength(17);
      expect(clipped.live?.truncated).toBe(true);
      expect(clipped.live?.events.length).toBeGreaterThan(0);
      expect(clipped.live?.events.length).toBeLessThan(largeBlocks.length);
      expect(clipped.live?.events.at(-1)).toEqual(largeBlocks.at(-1));
      expect(
        Buffer.byteLength(JSON.stringify(clipped), "utf8"),
      ).toBeLessThanOrEqual(MAX_TERMINAL_RESPONSE_BYTES);
    }).pipe(Effect.scoped),
);
