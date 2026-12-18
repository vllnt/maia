import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, Layer, Redacted, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { makeGatewayFileSecretStore } from "../connection/index.js";
import {
  declareCapabilities,
  makeExecutorRegistry,
} from "../harness/registry/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  SecretStore,
  secretStoreLayer,
  triggerSecretRef,
} from "../secret-store/index.js";
import { makeSessionTestDatabase } from "../testing/database.js";
import { makeMemorySecretStore } from "../testing/memory-secret-store.js";
import { signingSecret } from "../testing/routine-trigger.js";

import { executeRoutineRequest } from "./application.js";
import { makeRoutineDatabaseOperations } from "./database-operations.js";

const at = "2026-10-03T10:00:00.000Z";

it.effect(
  "a routine preview naming an unregistered executor fails with the registry's error",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const database = makeSessionTestDatabase();
      database
        .prepare(
          `INSERT INTO connections(connection_id, name, executor, config_root_kind,
             config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
           VALUES ('connection_gateway', 'gateway', 'codex-cli', 'maia-managed',
             '/private/gateway', 'enabled', 2, 1, ?, ?)`,
        )
        .run(at, at);
      database
        .prepare(
          "INSERT INTO connection_gateways(connection_id, base_url, created_at) VALUES ('connection_gateway', 'https://gateway.example.com', ?)",
        )
        .run(at);
      const operations = makeRoutineDatabaseOperations(
        database,
        yield* Semaphore.make(1),
      );
      const executors = yield* makeExecutorRegistry([
        {
          capabilities: declareCapabilities({ turnStart: true }),
          id: "test-known",
          runtime: "runtime",
        },
      ]);
      const preview = (executor: string) =>
        executeRoutineRequest(
          { database: operations, executors },
          {
            method: "routine.create.preview",
            parameters: {
              commandId: `command_routine_${executor}`,
              name: "Digest",
              schedule: { expression: "*/15 * * * *", timezone: "UTC" },
              template: {
                connectionId: "connection_gateway",
                executor,
                projectId: "project_01",
                prompt: "Go.",
              },
            },
          },
        );
      expect(yield* Effect.flip(preview("test-missing"))).toMatchObject({
        code: "command_not_implemented",
        message: "The test-missing executor is not registered on this node.",
      });
      expect((yield* preview("test-known")).method).toBe(
        "routine.create.preview",
      );
    }),
);

it.effect(
  "a routine preview naming a bare executor the Node cannot launch fails before anyone confirms it",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const database = makeSessionTestDatabase();
      const operations = makeRoutineDatabaseOperations(
        database,
        yield* Semaphore.make(1),
      );
      const executors = yield* makeExecutorRegistry([
        {
          capabilities: declareCapabilities({ turnStart: true }),
          id: "test-launchable",
          runtime: "runtime",
        },
        {
          capabilities: declareCapabilities({ turnStart: true }),
          id: "test-declared",
        },
      ]);
      const preview = (executor: string) =>
        executeRoutineRequest(
          { database: operations, executors },
          {
            method: "routine.create.preview",
            parameters: {
              commandId: `command_routine_bare_${executor}`,
              name: "Digest",
              schedule: { expression: "*/15 * * * *", timezone: "UTC" },
              template: { executor, projectId: "project_01", prompt: "Go." },
            },
          },
        );
      expect(yield* Effect.flip(preview("test-declared"))).toMatchObject({
        code: "command_not_implemented",
        message: "The test-declared executor has no runtime on this node.",
      });
      expect(yield* Effect.flip(preview("test-unknown"))).toMatchObject({
        code: "command_not_implemented",
        message: "The test-unknown executor is not registered on this node.",
      });
      expect((yield* preview("test-launchable")).method).toBe(
        "routine.create.preview",
      );
    }),
);

/** A routine, then the requests that create a trigger on it; the store stays empty until the confirmation. */
const triggerFixture = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(at));
  const database = makeSessionTestDatabase();
  const operations = makeRoutineDatabaseOperations(
    database,
    yield* Semaphore.make(1),
  );
  const base = {
    commandId: "command_routine",
    name: "Digest",
    schedule: { expression: "*/15 * * * *", timezone: "UTC" },
    template: {
      executor: "claude-code",
      projectId: "project_01",
      prompt: "Go.",
    },
  } as const;
  const previewed = yield* operations.executeRoutineRequest(
    "actor_local_user",
    {
      method: "routine.create.preview",
      parameters: base,
    },
  );
  if (previewed.method !== "routine.create.preview") throw new Error("p");
  const created = yield* operations.executeRoutineRequest("actor_local_user", {
    method: "routine.create.confirm",
    parameters: {
      ...base,
      inputDigest: previewed.inputDigest,
      proof: previewed.proof,
    },
  });
  if (created.method !== "routine.create.confirm") throw new Error("c");
  const intent = {
    commandId: "command_trigger",
    filters: [],
    ratePerMinute: 6,
    routineId: created.routine.id,
  };
  return {
    confirm: (
      preview: { inputDigest: string; proof: string },
      secret: string,
    ) =>
      ({
        method: "routine.trigger.create.confirm",
        parameters: {
          ...intent,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          signingSecret: secret,
        },
      }) as const,
    database,
    intent,
    operations,
  };
});

const triggerRows = (database: {
  prepare: (sql: string) => { get: () => unknown };
}) =>
  database
    .prepare(
      "SELECT (SELECT COUNT(*) FROM routine_triggers) AS triggers, (SELECT COUNT(*) FROM routine_previews) AS previews",
    )
    .get();

it.effect(
  "a Node with no secret store refuses a trigger before any preview or record exists",
  () =>
    Effect.gen(function* () {
      const { confirm, database, intent, operations } = yield* triggerFixture;
      const before = triggerRows(database);
      const preview = yield* Effect.flip(
        executeRoutineRequest(
          { database: operations },
          {
            method: "routine.trigger.create.preview",
            parameters: intent,
          },
        ),
      );
      const confirmation = yield* Effect.flip(
        executeRoutineRequest(
          { database: operations },
          confirm(
            { inputDigest: `sha256:${"a".repeat(64)}`, proof: "p".repeat(43) },
            signingSecret,
          ),
        ),
      );
      expect(preview).toMatchObject({ code: "command_not_implemented" });
      expect(confirmation).toMatchObject({ code: "command_not_implemented" });
      expect(JSON.stringify([preview, confirmation])).not.toContain(
        signingSecret,
      );
      expect(triggerRows(database)).toEqual(before);
    }),
);

it.effect(
  "a secret over the store's limit is refused before any record exists and is never echoed",
  () =>
    Effect.gen(function* () {
      const { confirm, database, intent, operations } = yield* triggerFixture;
      const secrets = makeMemorySecretStore();
      const preview = yield* executeRoutineRequest(
        { database: operations, secrets },
        {
          method: "routine.trigger.create.preview",
          parameters: intent,
        },
      );
      if (preview.method !== "routine.trigger.create.preview")
        throw new Error("p");
      const before = triggerRows(database);
      const oversized = "s".repeat(secrets.maximumBytes + 1);
      const error = yield* Effect.flip(
        executeRoutineRequest(
          { database: operations, secrets },
          confirm(preview, oversized),
        ),
      );
      expect(error).toMatchObject({ code: "configuration_invalid" });
      expect(JSON.stringify(error)).not.toContain(oversized);
      expect(triggerRows(database)).toEqual(before);
    }),
);

it.effect(
  "a confirmed trigger keeps its secret in the store under the trigger's name, and a retry never replaces it",
  () =>
    Effect.gen(function* () {
      const { confirm, intent, operations } = yield* triggerFixture;
      const secrets = makeMemorySecretStore();
      const preview = yield* executeRoutineRequest(
        { database: operations, secrets },
        {
          method: "routine.trigger.create.preview",
          parameters: intent,
        },
      );
      if (preview.method !== "routine.trigger.create.preview")
        throw new Error("p");
      const created = yield* executeRoutineRequest(
        { database: operations, secrets },
        confirm(preview, signingSecret),
      );
      if (created.method !== "routine.trigger.create.confirm")
        throw new Error("c");
      expect(JSON.stringify(created)).not.toContain(signingSecret);
      const stored = yield* secrets.get(triggerSecretRef(created.trigger.id));
      expect(Redacted.value(stored)).toBe(signingSecret);
      const retried = yield* executeRoutineRequest(
        { database: operations, secrets },
        confirm(preview, "Y".repeat(40)),
      );
      expect(retried).toMatchObject({ delivery: "duplicate" });
      expect(
        Redacted.value(
          yield* secrets.get(triggerSecretRef(created.trigger.id)),
        ),
      ).toBe(signingSecret);
    }),
);

it.effect(
  "a retry after a stop between the journal and the secret stores the secret",
  () =>
    Effect.gen(function* () {
      const { confirm, intent, operations } = yield* triggerFixture;
      const secrets = makeMemorySecretStore();
      const preview = yield* executeRoutineRequest(
        { database: operations, secrets },
        {
          method: "routine.trigger.create.preview",
          parameters: intent,
        },
      );
      if (preview.method !== "routine.trigger.create.preview")
        throw new Error("p");
      // The first attempt journaled the trigger and stopped before the store held its secret.
      const journaled = yield* operations.executeRoutineRequest(
        "actor_local_user",
        confirm(preview, signingSecret),
      );
      if (journaled.method !== "routine.trigger.create.confirm")
        throw new Error("j");
      expect(
        yield* Effect.flip(secrets.get(triggerSecretRef(journaled.trigger.id))),
      ).toBeDefined();
      const retried = yield* executeRoutineRequest(
        { database: operations, secrets },
        confirm(preview, signingSecret),
      );
      expect(retried).toMatchObject({ delivery: "duplicate" });
      expect(
        Redacted.value(
          yield* secrets.get(triggerSecretRef(journaled.trigger.id)),
        ),
      ).toBe(signingSecret);
    }),
);

/** A fresh state directory, removed when the test's scope closes. */
const stateDirectory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-trigger-store-"))),
  (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
);

/**
 * The store a default Linux profile selects: no marker and no
 * `node.secret_store`, so owner-private files, on a host whose systemd-creds
 * cannot open, as a headless host without systemd 256 or later.
 */
const defaultLinuxStore = (state: string) =>
  makeGatewayFileSecretStore(
    join(state, "accounts"),
    join(state, "trigger-secrets"),
  ).pipe(
    Effect.flatMap((local) =>
      SecretStore.pipe(
        Effect.provide(
          secretStoreLayer({
            accountsDirectory: join(state, "accounts"),
            keychainPath: join(state, "login.keychain-db"),
            local,
            managed: {
              keychain: () =>
                Effect.fail(
                  makeNodeRuntimeError("configuration_invalid", "no keychain"),
                ),
              systemdCreds: () =>
                Effect.fail(
                  makeNodeRuntimeError("configuration_invalid", "too old"),
                ),
            },
            platform: "linux",
            stateDirectory: state,
          }),
        ),
      ),
    ),
    Effect.provide(Layer.merge(NodeFileSystem.layer, NodeCrypto.layer)),
  );

it.effect(
  "a default Linux profile confirms a trigger and keeps its secret in an owner-only file",
  () =>
    Effect.gen(function* () {
      const { confirm, intent, operations } = yield* triggerFixture;
      const state = yield* stateDirectory;
      const secrets = yield* defaultLinuxStore(state);
      const preview = yield* executeRoutineRequest(
        { database: operations, secrets },
        { method: "routine.trigger.create.preview", parameters: intent },
      );
      if (preview.method !== "routine.trigger.create.preview")
        throw new Error("p");

      const created = yield* executeRoutineRequest(
        { database: operations, secrets },
        confirm(preview, signingSecret),
      );

      if (created.method !== "routine.trigger.create.confirm")
        throw new Error("c");
      expect(JSON.stringify(created)).not.toContain(signingSecret);
      expect(
        Redacted.value(
          yield* secrets.get(triggerSecretRef(created.trigger.id)),
        ),
      ).toBe(signingSecret);
      const file = join(
        state,
        "trigger-secrets",
        created.trigger.id,
        "signing-secret",
      );
      const modes = yield* Effect.promise(() =>
        Promise.all([
          stat(dirname(dirname(file))),
          stat(dirname(file)),
          stat(file),
        ]),
      );
      expect(modes.map(({ mode }) => mode & 0o777)).toEqual([
        0o700, 0o700, 0o600,
      ]);
    }).pipe(Effect.scoped),
);

const precheckBody = {
  commandId: "command_routine_precheck",
  name: "Checked digest",
  precheck: { command: ["/bin/sh", "precheck.sh"], timeoutSeconds: 30 },
  schedule: { expression: "*/15 * * * *", timezone: "UTC" },
  template: { executor: "claude-code", projectId: "project_01", prompt: "Go." },
} as const;

/** A precheck reader whose script digest the test changes, as an edit of the script file does. */
const scriptReader = (script: { digest: string }) => ({
  digest: () => Effect.sync(() => script.digest),
});

const digestOf = (letter: string) => `sha256:${letter.repeat(64)}`;

const precheckStore = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(at));
  return makeRoutineDatabaseOperations(
    makeSessionTestDatabase(),
    yield* Semaphore.make(1),
  );
});

it.effect(
  "a create binds its precheck's script digest at the preview and keeps it on the routine",
  () =>
    Effect.gen(function* () {
      const operations = yield* precheckStore;
      const script = { digest: digestOf("a") };
      const services = {
        database: operations,
        routinePrecheck: scriptReader(script),
      };
      const previewed = yield* executeRoutineRequest(services, {
        method: "routine.create.preview",
        parameters: precheckBody,
      });
      if (previewed.method !== "routine.create.preview")
        return yield* Effect.die("preview");
      expect(previewed.precheckDigest).toBe(digestOf("a"));
      const created = yield* executeRoutineRequest(services, {
        method: "routine.create.confirm",
        parameters: {
          ...precheckBody,
          inputDigest: previewed.inputDigest,
          proof: previewed.proof,
        },
      });
      if (created.method !== "routine.create.confirm")
        return yield* Effect.die("confirm");
      const confirmed = { ...precheckBody.precheck, digest: digestOf("a") };
      expect(created.routine.precheck).toEqual(confirmed);
      const shown = yield* executeRoutineRequest(services, {
        method: "routine.show",
        parameters: { routineId: created.routine.id },
      });
      expect(shown).toMatchObject({ routine: { precheck: confirmed } });
    }),
);

it.effect(
  "a precheck script that changes between the preview and the confirmation invalidates the confirmation",
  () =>
    Effect.gen(function* () {
      const operations = yield* precheckStore;
      const script = { digest: digestOf("a") };
      const services = {
        database: operations,
        routinePrecheck: scriptReader(script),
      };
      const previewed = yield* executeRoutineRequest(services, {
        method: "routine.create.preview",
        parameters: precheckBody,
      });
      if (previewed.method !== "routine.create.preview")
        return yield* Effect.die("preview");
      script.digest = digestOf("b");
      const refused = yield* Effect.flip(
        executeRoutineRequest(services, {
          method: "routine.create.confirm",
          parameters: {
            ...precheckBody,
            inputDigest: previewed.inputDigest,
            proof: previewed.proof,
          },
        }),
      );
      expect(refused).toMatchObject({
        code: "storage_conflict",
        message: "The routine confirmation no longer matches its preview.",
      });
      expect(
        yield* executeRoutineRequest(services, {
          method: "routine.list",
          parameters: { limit: 10 },
        }),
      ).toMatchObject({ items: [] });
    }),
);

it.effect(
  "a precheck is refused on a Node without a contained script runner and on an event routine",
  () =>
    Effect.gen(function* () {
      const operations = yield* precheckStore;
      expect(
        yield* Effect.flip(
          executeRoutineRequest(
            { database: operations },
            { method: "routine.create.preview", parameters: precheckBody },
          ),
        ),
      ).toMatchObject({ code: "command_not_implemented" });
      expect(
        yield* Effect.flip(
          executeRoutineRequest(
            {
              database: operations,
              routinePrecheck: scriptReader({ digest: digestOf("a") }),
            },
            {
              method: "routine.create.preview",
              parameters: {
                ...precheckBody,
                schedule: { event: "session.status.changed" },
              },
            },
          ),
        ),
      ).toMatchObject({ code: "routine_schedule_invalid" });
    }),
);
