import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
import { TestClock } from "effect/testing";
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
const nil: null = JSON.parse("null");
const SHOW = { method: "node.update.show", parameters: {} } as const;
const CHECK = { method: "node.update.check", parameters: {} } as const;
const POLICY_GET = {
  method: "node.update.policy.get",
  parameters: {},
} as const;
const policySet = (
  commandId: string,
  revision: string,
  value: "automatic" | "manual" | "notify",
) =>
  ({
    method: "node.update.policy.set",
    parameters: { commandId, revision, value },
  }) as const;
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
  /** Makes the channel name `version`, which the next updater run resolves. */
  readonly release: (version: string) => void;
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
            maiaVersion: OLD,
            profile: PROFILE,
          };
          const moved: string[] = [];
          let channel = TARGET;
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
            resolve: () => Effect.succeed(channel),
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
            release: (version) => {
              channel = version;
            },
            request: (request) => executeNodeUpdateRequest(services, request),
            services,
            tick: runUpdate({
              config: {
                nodes: [{ local: true, name: "a", profile: PROFILE }],
                soakMinutes: 60,
              },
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

/** The policy file: one word, beside the updater's state. */
const policyPath = (node: Node): string =>
  join(dirname(node.files.state), "update-policy");

const policyFileExists = (node: Node) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
    fileSystem.exists(policyPath(node)),
  );

const eventsOf = (database: DatabaseSync, eventType: string): number => {
  const row = database
    .prepare("SELECT count(*) AS count FROM domain_events WHERE event_type = ?")
    .get(eventType);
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

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

const applyPreview = (commandId = "command_apply", node = "a") =>
  ({
    method: "node.update.apply.preview",
    parameters: { commandId, node },
  }) as const;

/** A confirmation no preview issued: well formed, and refused for lack of a proof it can match. */
const FORGED_APPLY = {
  method: "node.update.apply.confirm",
  parameters: {
    commandId: "command_apply_forged",
    from: OLD,
    inputDigest: "0".repeat(64),
    node: "a",
    proof: "x".repeat(43),
    revision: "0",
    to: TARGET,
    validUntil: "2026-11-24T10:00:30.000Z",
  },
} as const;

/** The file an update confirmation creates to wake the updater, beside its state. */
const doorbellPath = (node: Node): string =>
  join(dirname(node.files.state), "update-requested");

const doorbellExists = (node: Node) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
    fileSystem.exists(doorbellPath(node)),
  );

/** The confirmation a preview of an update of Node a hands the person. */
const applyConfirmationOf = (node: Node, commandId = "command_apply") =>
  Effect.gen(function* () {
    const preview = yield* node.request(applyPreview(commandId));
    if (preview.method !== "node.update.apply.preview")
      return yield* Effect.die(new Error("A preview was expected."));
    const { method: _method, ...parameters } = preview;
    return { method: "node.update.apply.confirm", parameters } as const;
  });

/**
 * Node a recorded on the release it runs, the channel on a newer one and a
 * manual policy that leaves the install to a person: what a person asks to
 * update from.
 */
const awaitingUpdate = (node: Node) =>
  Effect.gen(function* () {
    node.release(OLD);
    yield* node.tick;
    node.release(TARGET);
    yield* node.request(policySet("command_policy_a", "0", "manual"));
    yield* node.tick;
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
          CHECK,
          POLICY_GET,
          policySet("command_policy", "0", "manual"),
          PAUSE,
          RESUME,
          PREVIEW,
          yield* confirmationOf(node),
          applyPreview(),
          FORGED_APPLY,
        ] as const;
        const refusals = yield* Effect.forEach(requests, (request) =>
          executeNodeUpdateRequest(node.services, request, ATTACHMENT).pipe(
            Effect.flip,
          ),
        );
        expect(refusals.map(({ code }) => code)).toEqual(
          Array.from({ length: requests.length }).fill("authentication_failed"),
        );
        expect(yield* node.request(SHOW)).toMatchObject({
          paused: false,
          revision: "0",
        });
        expect(receiptsOf(node.database, "node.update.pause")).toBe(0);
        expect(receiptsOf(node.database, "node.update.policy.set")).toBe(0);
        expect(yield* node.request(POLICY_GET)).toMatchObject({
          revision: "0",
          value: "automatic",
        });
        expect(yield* policyFileExists(node)).toBe(false);
        expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(0);
        expect(yield* doorbellExists(node)).toBe(false);
      }),
    );
  });
});

describe("update requests to install a release now", () => {
  it("previews the update of a Node: the release it runs and the release found, and writes nothing", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* awaitingUpdate(node);
        expect(yield* node.request(applyPreview())).toMatchObject({
          commandId: "command_apply",
          from: OLD,
          method: "node.update.apply.preview",
          node: "a",
          revision: "0",
          to: TARGET,
        });
        expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(0);
        expect(yield* node.request(CHECK)).toMatchObject({ requested: nil });
        expect(yield* doorbellExists(node)).toBe(false);
      }),
    );
  });

  type Refusal = {
    readonly code: "resource_not_found" | "storage_conflict";
    readonly message: RegExp;
    readonly name: string;
    readonly node: string;
    readonly setup: (
      node: Node,
    ) => Effect.Effect<unknown, unknown, FileSystem.FileSystem>;
  };

  const REFUSALS: readonly Refusal[] = [
    {
      code: "storage_conflict",
      message: /has not recorded a release yet/u,
      name: "no release is recorded",
      node: "a",
      setup: () => Effect.void,
    },
    {
      code: "storage_conflict",
      message: /Node a already runs 1\.0\.0-canary\.9\./u,
      name: "the Node already runs the release",
      node: "a",
      setup: (node) => node.tick,
    },
    {
      code: "resource_not_found",
      message: /no record of a Node named b/u,
      name: "the Node is not in the updater's records",
      node: "b",
      setup: awaitingUpdate,
    },
    {
      code: "storage_conflict",
      message: /Updates are paused; resume updates first\./u,
      name: "updates are paused",
      node: "a",
      setup: (node) =>
        Effect.gen(function* () {
          yield* awaitingUpdate(node);
          yield* node.request(PAUSE);
        }),
    },
    {
      code: "storage_conflict",
      message: /policy file cannot be read/u,
      name: "the policy file is unreadable",
      node: "a",
      setup: (node) =>
        Effect.gen(function* () {
          yield* awaitingUpdate(node);
          const fileSystem = yield* FileSystem.FileSystem;
          yield* fileSystem.writeFileString(policyPath(node), "sometimes");
        }),
    },
  ];

  it.each(REFUSALS)(
    "refuses to preview when $name, with a reason, and writes nothing",
    async ({ code, message, node: name, setup }) => {
      await withNode((node) =>
        Effect.gen(function* () {
          yield* setup(node);
          const error = yield* node
            .request(applyPreview("command_apply", name))
            .pipe(Effect.flip);
          expect(error).toMatchObject({ code });
          expect(error.message).toMatch(message);
          expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(
            0,
          );
          expect(yield* doorbellExists(node)).toBe(false);
        }),
      );
    },
  );

  it("writes the request, one receipt and one event on a confirmation, and rings the doorbell", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* awaitingUpdate(node);
        const confirmation = yield* applyConfirmationOf(node);
        expect(confirmation.parameters).toMatchObject({
          commandId: "command_apply",
          from: OLD,
          node: "a",
          to: TARGET,
        });
        const confirmed = yield* node.request(confirmation);
        expect(confirmed).toMatchObject({
          from: OLD,
          method: "node.update.apply.confirm",
          node: "a",
          replayed: false,
          revision: "1",
          to: TARGET,
        });
        expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(1);
        expect(eventsOf(node.database, "node.update.apply-requested")).toBe(1);
        expect(yield* node.request(CHECK)).toMatchObject({
          node: "a",
          requested: { at: expect.stringMatching(ISO), version: TARGET },
        });
        expect(yield* doorbellExists(node)).toBe(true);
      }),
    );
  });

  it("is carried out by the next run under a manual policy, which then ends the request", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* awaitingUpdate(node);
        expect(node.moved).toEqual([]);
        yield* node.request(yield* applyConfirmationOf(node));
        const report = yield* node.tick;
        expect(report.nodes.map(({ outcome }) => outcome)).toEqual(["updated"]);
        expect(node.moved).toEqual(["install a"]);
        expect(yield* node.request(CHECK)).toMatchObject({
          requested: nil,
        });
        expect(yield* node.request(SHOW)).toMatchObject({
          nodes: [{ name: "a", version: TARGET }],
        });
      }),
    );
  });

  it("replays a retried confirmation as the same receipt and rings nothing again", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* awaitingUpdate(node);
        const confirmation = yield* applyConfirmationOf(node);
        const first = yield* node.request(confirmation);
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.remove(doorbellPath(node));
        const again = yield* node.request(confirmation);
        expect(again).toMatchObject({
          receiptId: "receiptId" in first ? first.receiptId : "",
          replayed: true,
          revision: "1",
        });
        expect(yield* doorbellExists(node)).toBe(false);
        expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(1);
        expect(eventsOf(node.database, "node.update.apply-requested")).toBe(1);
      }),
    );
  });

  it("refuses a confirmation that does not match a preview, and writes nothing", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* awaitingUpdate(node);
        const confirmation = yield* applyConfirmationOf(node);
        const refusals = yield* Effect.forEach(
          [
            { ...confirmation.parameters, proof: "x".repeat(43) },
            { ...confirmation.parameters, to: "1.0.0-canary.10" },
            { ...confirmation.parameters, from: TARGET },
            { ...confirmation.parameters, inputDigest: "0".repeat(64) },
          ],
          (parameters) =>
            node
              .request({ method: confirmation.method, parameters })
              .pipe(Effect.flip),
        );
        expect(refusals.map(({ code }) => code)).toEqual(
          Array.from({ length: refusals.length }).fill("storage_conflict"),
        );
        expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(0);
        expect(yield* node.request(CHECK)).toMatchObject({ requested: nil });
        expect(yield* doorbellExists(node)).toBe(false);
        const report = yield* node.tick;
        expect(report.nodes.map(({ outcome }) => outcome)).toEqual([
          "available",
        ]);
        expect(node.moved).toEqual([]);
      }),
    );
  });

  it("refuses a confirmation that a newer one has outdated, and changes nothing", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* awaitingUpdate(node);
        const first = yield* applyConfirmationOf(node, "command_apply_a");
        const second = yield* applyConfirmationOf(node, "command_apply_b");
        expect(yield* node.request(first)).toMatchObject({
          replayed: false,
          revision: "1",
        });
        const asked = yield* node.request(CHECK);
        const error = yield* node.request(second).pipe(Effect.flip);
        expect(error).toMatchObject({ code: "storage_conflict" });
        expect(error.message).toMatch(/preview it again/u);
        expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(1);
        expect(eventsOf(node.database, "node.update.apply-requested")).toBe(1);
        expect(yield* node.request(CHECK)).toEqual(asked);
      }),
    );
  });

  it("refuses an expired preview, and writes nothing", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* awaitingUpdate(node);
        const error = yield* Effect.gen(function* () {
          const confirmation = yield* applyConfirmationOf(node);
          yield* TestClock.adjust("31 seconds");
          return yield* node.request(confirmation).pipe(Effect.flip);
        }).pipe(Effect.provide(TestClock.layer()));
        expect(error).toMatchObject({ code: "storage_conflict" });
        expect(error.message).toMatch(/has expired/u);
        expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(0);
        expect(yield* node.request(CHECK)).toMatchObject({ requested: nil });
        expect(yield* doorbellExists(node)).toBe(false);
      }),
    );
  });

  it("refuses to confirm once updates are paused, then accepts the same confirmation after a resume", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* awaitingUpdate(node);
        const confirmation = yield* applyConfirmationOf(node);
        yield* node.request(PAUSE);
        const error = yield* node.request(confirmation).pipe(Effect.flip);
        expect(error).toMatchObject({ code: "storage_conflict" });
        expect(error.message).toMatch(/resume updates first/u);
        expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(0);
        expect(yield* node.request(CHECK)).toMatchObject({ requested: nil });
        expect(yield* doorbellExists(node)).toBe(false);
        yield* node.request(RESUME);
        expect(yield* node.request(confirmation)).toMatchObject({
          replayed: false,
        });
        expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(1);
      }),
    );
  });

  it("refuses to confirm after the channel named another release, and writes nothing", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* awaitingUpdate(node);
        const confirmation = yield* applyConfirmationOf(node);
        node.release("1.0.0-canary.10");
        yield* node.tick;
        const error = yield* node.request(confirmation).pipe(Effect.flip);
        expect(error).toMatchObject({ code: "storage_conflict" });
        expect(error.message).toMatch(/preview the update again/u);
        expect(receiptsOf(node.database, "node.update.apply.confirm")).toBe(0);
        expect(yield* node.request(CHECK)).toMatchObject({ requested: nil });
      }),
    );
  });
});

describe("update policy requests", () => {
  it("reads automatic when no policy file exists", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        expect(yield* node.request(POLICY_GET)).toEqual({
          method: "node.update.policy.get",
          revision: "0",
          value: "automatic",
        });
        expect(yield* policyFileExists(node)).toBe(false);
      }),
    );
  });

  it("sets the policy for its owner alone, reads it back and holds the next update run", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        const set = yield* node.request(
          policySet("command_policy_a", "0", "notify"),
        );
        expect(set).toMatchObject({
          method: "node.update.policy.set",
          replayed: false,
          revision: "1",
          value: "notify",
        });
        const fileSystem = yield* FileSystem.FileSystem;
        expect(yield* fileSystem.readFileString(policyPath(node))).toBe(
          "notify",
        );
        expect((yield* fileSystem.stat(policyPath(node))).mode & 0o777).toBe(
          0o600,
        );
        expect(yield* node.request(POLICY_GET)).toEqual({
          method: "node.update.policy.get",
          revision: "1",
          value: "notify",
        });
        expect(receiptsOf(node.database, "node.update.policy.set")).toBe(1);
        expect(eventsOf(node.database, "node.update.policy-set")).toBe(1);
        const report = yield* node.tick;
        expect(report.nodes.map(({ outcome }) => outcome)).toEqual([
          "available",
        ]);
        expect(node.moved).toEqual([]);
        yield* node.request(policySet("command_policy_b", "1", "automatic"));
        const next = yield* node.tick;
        expect(next.nodes.map(({ outcome }) => outcome)).toEqual(["updated"]);
        expect(node.moved).toEqual(["install a"]);
      }),
    );
  });

  it("replays a retried policy change as the same receipt and applies nothing again", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        const request = policySet("command_policy_a", "0", "manual");
        const first = yield* node.request(request);
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.remove(policyPath(node));
        const again = yield* node.request(request);
        expect(again).toMatchObject({
          receiptId: "receiptId" in first ? first.receiptId : "",
          replayed: true,
          revision: "1",
          value: "manual",
        });
        expect(yield* policyFileExists(node)).toBe(false);
        expect(receiptsOf(node.database, "node.update.policy.set")).toBe(1);
        expect(eventsOf(node.database, "node.update.policy-set")).toBe(1);
      }),
    );
  });

  it("refuses a change that read an older revision, and writes nothing", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* node.request(policySet("command_policy_a", "0", "notify"));
        const refusals = yield* Effect.forEach(
          [
            policySet("command_policy_b", "0", "manual"),
            policySet("command_policy_c", "7", "manual"),
          ],
          (request) => node.request(request).pipe(Effect.flip),
        );
        expect(refusals.map(({ code }) => code)).toEqual([
          "storage_conflict",
          "storage_conflict",
        ]);
        const fileSystem = yield* FileSystem.FileSystem;
        expect(yield* fileSystem.readFileString(policyPath(node))).toBe(
          "notify",
        );
        expect(receiptsOf(node.database, "node.update.policy.set")).toBe(1);
        expect(eventsOf(node.database, "node.update.policy-set")).toBe(1);
        expect(yield* node.request(POLICY_GET)).toMatchObject({
          revision: "1",
          value: "notify",
        });
      }),
    );
  });

  it("accepts the policy it already has as a new change with a receipt of its own", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* node.request(policySet("command_policy_a", "0", "notify"));
        expect(
          yield* node.request(policySet("command_policy_b", "1", "notify")),
        ).toMatchObject({ replayed: false, revision: "2", value: "notify" });
        expect(receiptsOf(node.database, "node.update.policy.set")).toBe(2);
      }),
    );
  });

  it("does not let a pause or a rollback stale a policy change, nor the other way round", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* node.tick;
        const confirmation = yield* confirmationOf(node);
        yield* node.request(PAUSE);
        yield* node.request(policySet("command_policy_a", "0", "manual"));
        expect(yield* node.request(confirmation)).toMatchObject({
          replayed: false,
        });
        expect(yield* node.request(SHOW)).toMatchObject({ revision: "1" });
        expect(yield* node.request(POLICY_GET)).toMatchObject({
          revision: "1",
        });
      }),
    );
  });

  it.each([
    { name: "an unknown word", text: "sometimes" },
    { name: "two words", text: "automatic notify" },
    { name: "an empty file", text: "" },
  ])("reads $name as manual and unreadable", async ({ text }) => {
    await withNode((node) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.makeDirectory(dirname(node.files.state), {
          recursive: true,
        });
        yield* fileSystem.writeFileString(policyPath(node), text);
        expect(yield* node.request(POLICY_GET)).toEqual({
          method: "node.update.policy.get",
          revision: "0",
          unreadable: true,
          value: "manual",
        });
        expect(yield* node.request(CHECK)).toMatchObject({
          policy: { revision: "0", unreadable: true, value: "manual" },
        });
        const held = yield* node.tick;
        expect(held.nodes.map(({ outcome }) => outcome)).toEqual(["available"]);
        expect(node.moved).toEqual([]);
        yield* node.request(policySet("command_policy_a", "0", "automatic"));
        expect(yield* node.request(POLICY_GET)).toEqual({
          method: "node.update.policy.get",
          revision: "1",
          value: "automatic",
        });
        const next = yield* node.tick;
        expect(next.nodes.map(({ outcome }) => outcome)).toEqual(["updated"]);
        expect(node.moved).toEqual(["install a"]);
      }),
    );
  });
});

describe("update check requests", () => {
  it("checks an updater that has run nothing: this Node's own version and no release", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        expect(yield* node.request(CHECK)).toEqual({
          available: nil,
          channel: "canary",
          checkedAt: nil,
          current: OLD,
          method: "node.update.check",
          node: nil,
          paused: nil,
          policy: { revision: "0", value: "automatic" },
          requested: nil,
          revision: "0",
          web: nil,
        });
      }),
    );
  });

  it("checks the web app the updater remembers, and says null before it remembers one", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        expect(yield* node.request(CHECK)).toMatchObject({ web: nil });
        yield* fileSystem.makeDirectory(dirname(node.files.state), {
          recursive: true,
        });
        yield* fileSystem.writeFileString(
          node.files.state,
          JSON.stringify({
            nodes: {},
            web: { live: { at: 1_795_000_000_000, version: OLD } },
          }),
        );
        expect(yield* node.request(CHECK)).toMatchObject({
          web: {
            failure: nil,
            live: { at: expect.stringMatching(ISO), version: OLD },
          },
        });
        yield* fileSystem.writeFileString(
          node.files.state,
          JSON.stringify({
            nodes: {},
            web: {
              failure: {
                at: 1_795_000_000_000,
                attempts: 3,
                text: "The swap program ended with status 1.",
                version: TARGET,
              },
            },
          }),
        );
        expect(yield* node.request(CHECK)).toMatchObject({
          web: {
            failure: {
              attempts: 3,
              text: "The swap program ended with status 1.",
              version: TARGET,
            },
            live: nil,
          },
        });
      }),
    );
  });

  it("checks what a manual policy leaves available, then names the Node once it installs", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* node.request(policySet("command_policy_a", "0", "manual"));
        yield* node.tick;
        const checked = yield* node.request(CHECK);
        expect(checked).toMatchObject({
          available: TARGET,
          channel: "canary",
          current: OLD,
          method: "node.update.check",
          node: nil,
          paused: nil,
          policy: { revision: "1", value: "manual" },
          requested: nil,
          revision: "0",
          web: nil,
        });
        expect(JSON.stringify(checked)).toMatch(
          /"checkedAt":"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"/u,
        );
        expect(node.moved).toEqual([]);
        yield* node.request(policySet("command_policy_b", "1", "automatic"));
        yield* node.tick;
        expect(yield* node.request(CHECK)).toMatchObject({
          node: "a",
          policy: { revision: "2", value: "automatic" },
        });
      }),
    );
  });

  it("reports the pause with its reason, with none, and no pause after a resume", async () => {
    await withNode((node) =>
      Effect.gen(function* () {
        yield* node.tick;
        yield* node.request(PAUSE);
        expect(yield* node.request(CHECK)).toMatchObject({
          paused: { reason: "demo freeze" },
          revision: "1",
        });
        yield* node.request(RESUME);
        expect(yield* node.request(CHECK)).toMatchObject({
          paused: nil,
          revision: "2",
        });
        yield* node.request({
          method: "node.update.pause",
          parameters: { commandId: "command_pause_bare" },
        });
        expect(yield* node.request(CHECK)).toMatchObject({
          paused: {},
          revision: "3",
        });
      }),
    );
  });
});
