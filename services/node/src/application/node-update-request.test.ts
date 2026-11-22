import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  type Scope,
  Semaphore,
} from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeUpdateDatabaseOperations } from "../node-update/index.js";
import { assertNotPaused } from "../remote/install/index.js";
import {
  defaultUpdaterFiles,
  lockPathOf,
  runUpdate,
  type UpdateOperations,
  withUpdateLock,
} from "../remote/update/index.js";
import { makeSessionTestDatabase } from "../testing/database.js";

import {
  executeNodeUpdateRequest,
  type NodeUpdateRequestServices,
} from "./node-update-request.js";

const PROFILE = "test";
const ATTACHMENT = new Uint8Array([1]);
const OLD = "1.0.0-canary.8";
const TARGET = "1.0.0-canary.9";
const SHOW = { method: "node.update.show", parameters: {} } as const;
const PAUSE = {
  method: "node.update.pause",
  parameters: { commandId: "command_pause", reason: "demo freeze" },
} as const;
const RESUME = {
  method: "node.update.resume",
  parameters: { commandId: "command_resume" },
} as const;
const PREVIEW = {
  method: "node.update.rollback.preview",
  parameters: { commandId: "command_rollback", node: "a" },
} as const;

type Request = Parameters<typeof executeNodeUpdateRequest>[1];

type Node = {
  readonly database: DatabaseSync;
  readonly files: Effect.Success<typeof defaultUpdaterFiles>;
  /** The Nodes the updater installed and rolled back, in order. */
  readonly moved: string[];
  readonly request: (
    request: Request,
  ) => ReturnType<typeof executeNodeUpdateRequest>;
  readonly services: Required<NodeUpdateRequestServices>;
  /** One updater run over Node a, reading the real pause flag and state file. */
  readonly tick: Effect.Effect<
    Effect.Success<ReturnType<typeof runUpdate>>,
    unknown,
    FileSystem.FileSystem
  >;
};

const withNode = async (
  use: (
    node: Node,
  ) => Effect.Effect<unknown, unknown, FileSystem.FileSystem | Scope.Scope>,
) => {
  const home = await mkdtemp(join(tmpdir(), "maia-node-update-"));
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const database = makeSessionTestDatabase();
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              database.close();
            }),
          );
          const files = yield* defaultUpdaterFiles;
          const stored = makeNodeUpdateDatabaseOperations(
            database,
            yield* Semaphore.make(1),
          );
          const services = {
            database: stored,
            host: Layer.succeed(
              FileSystem.FileSystem,
              yield* FileSystem.FileSystem,
            ),
            profile: PROFILE,
          };
          const moved: string[] = [];
          let running = OLD;
          const operations: UpdateOperations<FileSystem.FileSystem> = {
            assertNotPaused: assertNotPaused(files.pause),
            crashes: () => Effect.succeed([]),
            install: (node) => {
              moved.push(`install ${node.name}`);
              running = TARGET;
              return Effect.succeed({ instanceId: "instance-200" });
            },
            installedVersion: () => Effect.succeed(running),
            ready: () => Effect.succeed({ instanceId: "instance-100" }),
            resolve: () => Effect.succeed(TARGET),
            rollBackCrashed: (node) => {
              moved.push(`rollback ${node.name}`);
              running = OLD;
              return Effect.succeed({
                from: `${TARGET}-aaaaaaaaaaaa`,
                to: `${OLD}-bbbbbbbbbbbb`,
              });
            },
            stage: () => Effect.succeed("/staged/maia-node.release.json"),
          };
          yield* use({
            database,
            files,
            moved,
            request: (request) => executeNodeUpdateRequest(services, request),
            services,
            tick: runUpdate({
              config: { nodes: [{ local: true, name: "a" }], soakMinutes: 60 },
              operations,
              stateFile: files.state,
            }),
          });
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeFileSystem.layer,
            ConfigProvider.layer(
              ConfigProvider.fromEnv({ env: { ["HOME"]: home } }),
            ),
          ),
        ),
        Effect.timeout("20 seconds"),
      ),
    );
  } finally {
    await rm(home, { force: true, recursive: true });
  }
};

const receiptsOf = (database: DatabaseSync, method: string): number => {
  const row = database
    .prepare("SELECT count(*) AS count FROM command_receipts WHERE method = ?")
    .get(method);
  return Number(row?.count);
};

/** The confirmation a preview of Node a hands the person. */
const confirmationOf = (node: Node) =>
  Effect.gen(function* () {
    const preview = yield* node.request(PREVIEW);
    if (preview.method !== "node.update.rollback.preview")
      return yield* Effect.die(new Error("A preview was expected."));
    const { method: _method, ...parameters } = preview;
    return { method: "node.update.rollback.confirm", parameters } as const;
  });

describe("update requests", () => {
  it("shows an updater that has recorded nothing", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        expect(yield* node.request(SHOW)).toEqual({
          method: "node.update.show",
          nodes: [],
          paused: false,
          revision: "0",
        });
      }),
    );
  });

  it("stops the next update on a pause and lets the one after a resume run: 0 of 1, then 1 of 1", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        const paused = yield* node.request(PAUSE);
        expect(paused).toMatchObject({
          method: "node.update.pause",
          paused: true,
          reason: "demo freeze",
          replayed: false,
          revision: "1",
        });
        expect(yield* node.request(SHOW)).toMatchObject({
          paused: true,
          reason: "demo freeze",
          revision: "1",
        });
        expect(yield* node.tick).toEqual({ nodes: [], paused: true });
        expect(node.moved).toEqual([]);
        expect(yield* node.request(RESUME)).toMatchObject({
          paused: false,
          replayed: false,
          revision: "2",
        });
        const report = yield* node.tick;
        expect(report.nodes.map(({ outcome }) => outcome)).toEqual(["updated"]);
        expect(node.moved).toEqual(["install a"]);
        expect(receiptsOf(node.database, "node.update.pause")).toBe(1);
        expect(receiptsOf(node.database, "node.update.resume")).toBe(1);
      }),
    );
  });

  it("replays a retried pause as the same receipt and applies nothing again", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        const first = yield* node.request(PAUSE);
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.remove(node.files.pause);
        const again = yield* node.request(PAUSE);
        expect(again).toMatchObject({ replayed: true });
        expect(again).toMatchObject({
          receiptId: "receiptId" in first ? first.receiptId : "",
        });
        expect(yield* fileSystem.exists(node.files.pause)).toBe(false);
        expect(receiptsOf(node.database, "node.update.pause")).toBe(1);
      }),
    );
  });

  it("writes one receipt for a confirmed rollback, which the next run carries out even while paused", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* node.tick;
        expect(node.moved).toEqual(["install a"]);
        const confirmation = yield* confirmationOf(node);
        expect(confirmation.parameters).toMatchObject({
          commandId: "command_rollback",
          from: TARGET,
          node: "a",
        });
        expect(receiptsOf(node.database, "node.update.rollback.confirm")).toBe(
          0,
        );
        const confirmed = yield* node.request(confirmation);
        expect(confirmed).toMatchObject({
          from: TARGET,
          method: "node.update.rollback.confirm",
          node: "a",
          replayed: false,
          revision: "1",
        });
        expect(receiptsOf(node.database, "node.update.rollback.confirm")).toBe(
          1,
        );
        expect(yield* node.request(SHOW)).toMatchObject({
          nodes: [{ name: "a", rollbackRequested: true, version: TARGET }],
        });
        yield* node.request(PAUSE);
        const report = yield* node.tick;
        expect(report.paused).toBe(false);
        expect(report.nodes.map(({ outcome }) => outcome)).toEqual(["held"]);
        expect(node.moved).toEqual(["install a", "rollback a"]);
        const shown = yield* node.request(SHOW);
        expect(shown).toMatchObject({
          nodes: [{ failed: TARGET, name: "a", version: OLD }],
          paused: true,
        });
        expect(JSON.stringify(shown)).not.toContain("rollbackRequested");
        expect(receiptsOf(node.database, "node.update.rollback.confirm")).toBe(
          1,
        );
      }),
    );
  });

  it("replays a retried rollback confirmation as the same receipt, even after the rollback ran", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* node.tick;
        const confirmation = yield* confirmationOf(node);
        const first = yield* node.request(confirmation);
        yield* node.tick;
        expect(node.moved).toEqual(["install a", "rollback a"]);
        const again = yield* node.request(confirmation);
        expect(again).toMatchObject({
          receiptId: "receiptId" in first ? first.receiptId : "",
          replayed: true,
        });
        expect(node.moved).toEqual(["install a", "rollback a"]);
        expect(receiptsOf(node.database, "node.update.rollback.confirm")).toBe(
          1,
        );
      }),
    );
  });

  it("refuses a rollback confirmation that does not match a preview, and records nothing", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* node.tick;
        const confirmation = yield* confirmationOf(node);
        const refusals = yield* Effect.forEach(
          [
            { ...confirmation.parameters, proof: "x".repeat(43) },
            { ...confirmation.parameters, from: OLD },
            { ...confirmation.parameters, inputDigest: "0".repeat(64) },
          ],
          (parameters) =>
            node
              .request({ method: confirmation.method, parameters })
              .pipe(Effect.flip),
        );
        expect(refusals.map(({ code }) => code)).toEqual([
          "storage_conflict",
          "storage_conflict",
          "storage_conflict",
        ]);
        expect(receiptsOf(node.database, "node.update.rollback.confirm")).toBe(
          0,
        );
        expect(yield* node.request(SHOW)).toMatchObject({
          nodes: [{ name: "a", version: TARGET }],
        });
        expect(JSON.stringify(yield* node.request(SHOW))).not.toContain(
          "rollbackRequested",
        );
        yield* node.tick;
        expect(node.moved).toEqual(["install a"]);
      }),
    );
  });

  it("refuses to preview a rollback of a Node the updater does not know", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        const error = yield* node.request(PREVIEW).pipe(Effect.flip);
        expect(error).toMatchObject({ code: "resource_not_found" });
      }),
    );
  });

  it("records no receipt and keeps the confirmation usable when an update run holds the lock", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* node.tick;
        const confirmation = yield* confirmationOf(node);
        const refused = yield* withUpdateLock(
          lockPathOf(node.files.state),
          node.request(confirmation).pipe(Effect.flip),
        );
        expect(refused).toMatchObject({ code: "storage_conflict" });
        expect(receiptsOf(node.database, "node.update.rollback.confirm")).toBe(
          0,
        );
        expect(yield* node.request(confirmation)).toMatchObject({
          replayed: false,
        });
        expect(receiptsOf(node.database, "node.update.rollback.confirm")).toBe(
          1,
        );
      }),
    );
  });

  it("refuses every operation to a request that carries an Invocation attachment, and changes nothing", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* node.tick;
        const requests = [
          SHOW,
          PAUSE,
          RESUME,
          PREVIEW,
          yield* confirmationOf(node),
        ] as const;
        const refusals = yield* Effect.forEach(requests, (request) =>
          executeNodeUpdateRequest(node.services, request, ATTACHMENT).pipe(
            Effect.flip,
          ),
        );
        expect(refusals.map(({ code }) => code)).toEqual(
          Array.from({ length: 5 }).fill("authentication_failed"),
        );
        expect(yield* node.request(SHOW)).toMatchObject({
          paused: false,
          revision: "0",
        });
        expect(receiptsOf(node.database, "node.update.pause")).toBe(0);
      }),
    );
  });
});
