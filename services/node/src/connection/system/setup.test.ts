import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import {
  connectionDetectResultSchema,
  connectionSystemPreviewResultSchema,
} from "@maiaos/protocol";
import { Effect, Layer } from "effect";
import { describe, expect } from "vitest";

import { CODEX_WORKER_PROMPT_ARGUMENTS } from "../../harness/codex/index.js";
import { InstalledHarnessScanner } from "../../harness/installed/index.js";
import {
  executeIntegrationAuthorizationRequest,
  type IntegrationAuthorizationApplication,
} from "../../integration-authorization/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import { unavailableProcessResourceManagerHealth } from "../../runtime/process/resource/index.js";
import { nodeDatabaseInternals } from "../../storage/database/index.js";

import {
  confirmSystemConnections,
  detectSystemConnections,
  previewSystemConnections,
  type SystemSetupServices,
} from "./setup.js";
import {
  type VendorFakes,
  vendorFakes,
  writeFake,
  writeHomeFile,
} from "./testing/vendor-fakes.js";
import { makeVendorCliService } from "./vendor-cli.js";

const ACTOR = "actor_local_user";

const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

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

/** Approval snapshots a native `claude`; detection runs the shell fake. */
const nativeClaude = (fakes: VendorFakes) =>
  Effect.promise(async () => {
    const directory = join(fakes.root, "native");
    await mkdir(directory);
    await writeFile(
      join(directory, "claude"),
      Buffer.concat([Buffer.from("cffaedfe", "hex"), Buffer.from("claude")]),
      { mode: 0o755 },
    );
    return directory;
  });

const neverSpawns: IntegrationAuthorizationApplication["manager"] = {
  activeCount: Effect.succeed(0),
  health: Effect.succeed(unavailableProcessResourceManagerHealth),
  refresh: Effect.void,
  spawn: () => Effect.die("Setup never spawns through the manager."),
};

/**
 * A real Node database, integration application and vendor CLI reader over
 * the fakes. Claude approval snapshots a native fake (`claude: false` leaves
 * it out); Codex approval resolves the fake detection runs.
 */
const openSetup = (
  fakes: VendorFakes,
  options: { readonly claude?: false } = {},
) =>
  Effect.gen(function* () {
    const database = yield* Effect.acquireRelease(
      nodeDatabaseInternals.acquireAtVersion(
        pathsIn(fakes.root),
        nodeDatabaseInternals.latestSchemaVersion,
      ),
      (resource) => Effect.orDie(resource.release),
    );
    const application: IntegrationAuthorizationApplication = {
      ...(options.claude === false
        ? {}
        : {
            claudeCode: {
              pathValue: yield* nativeClaude(fakes),
              stateDirectory: fakes.root,
            },
          }),
      database,
      installedHarnesses: yield* InstalledHarnessScanner.pipe(
        Effect.provide(InstalledHarnessScanner.layerFromStartupPath(fakes.bin)),
      ),
      manager: neverSpawns,
    };
    const services: SystemSetupServices = {
      database,
      integration: (request, commandId) =>
        executeIntegrationAuthorizationRequest(application, request, commandId),
      vendorCli: yield* makeVendorCliService({
        codexWorkerPromptArguments: CODEX_WORKER_PROMPT_ARGUMENTS,
        environment: {
          ["HOME"]: fakes.home,
          ["PATH"]: `${fakes.bin}:/usr/bin:/bin`,
        },
      }).pipe(Effect.provide(platform)),
    };
    return services;
  });

/** What a confirmation repeats from its preview, the previewed cap included. */
const confirmationOf = (preview: {
  readonly commandId: string;
  readonly inputDigest: string;
  readonly maxConcurrentSessions?: number;
  readonly proof: string;
}) => ({
  commandId: preview.commandId,
  inputDigest: preview.inputDigest,
  ...(preview.maxConcurrentSessions === undefined
    ? {}
    : { maxConcurrentSessions: preview.maxConcurrentSessions }),
  proof: preview.proof,
});

const signedIn = (claude: "signed-in" | "signed-out") =>
  Effect.gen(function* () {
    const fakes = yield* vendorFakes;
    yield* writeFake(fakes, "claude", { state: claude });
    yield* writeFake(fakes, "codex", { state: "signed-in" });
    return fakes;
  });

describe("maia setup", () => {
  it.effect("previews, confirms and replays the use of an installed CLI", () =>
    Effect.gen(function* () {
      const services = yield* openSetup(yield* signedIn("signed-out"));
      const preview = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup",
        maxConcurrentSessions: 6,
      });
      expect(preview.items).toEqual([
        { auth: "none", executor: "claude-code", reason: "signed-out" },
        {
          auth: "vendor-login",
          connection: {
            action: "create",
            maxConcurrentSessions: 6,
            name: "codex",
          },
          executable: {
            action: "approve",
            path: expect.stringMatching(/\/bin\/codex$/u),
            version: "0.160.0",
          },
          executor: "codex-cli",
        },
      ]);
      expect(preview.maxConcurrentSessions).toBe(6);
      const confirmation = confirmationOf(preview);
      const confirmed = yield* confirmSystemConnections(
        services,
        ACTOR,
        confirmation,
      );
      expect(confirmed.delivery).toBe("new");
      expect(
        confirmed.items.map((item) => [
          item.executor,
          item.connection.name,
          item.connection.configRoot,
          item.connection.maxConcurrentSessions,
          item.connectionReceipt?.method,
          item.approvalReceipt?.method,
        ]),
      ).toEqual([
        [
          "codex-cli",
          "codex",
          { kind: "system-default" },
          6,
          "connection.create",
          "integration.apply.codex",
        ],
      ]);
      expect(
        yield* confirmSystemConnections(services, ACTOR, confirmation),
      ).toEqual({
        ...confirmed,
        delivery: "duplicate",
      });

      const detected = yield* detectSystemConnections(services);
      expect(detected.executors[1]).toMatchObject({
        connection: { name: "codex", state: "enabled" },
        executableApproved: true,
      });
      const again = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup_again",
      });
      expect([
        again.items[1].connection,
        again.items[1].executable?.action,
      ]).toEqual([
        {
          action: "existing",
          connectionId: confirmed.items[0]?.connection.connectionId,
          maxConcurrentSessions: 6,
          name: "codex",
        },
        "existing",
      ]);
      expect(again.maxConcurrentSessions).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("plans and confirms without the worker prompt renders", () =>
    Effect.gen(function* () {
      const fakes = yield* signedIn("signed-out");
      const services = yield* openSetup(fakes);
      const renders = Effect.promise(() =>
        readFile(join(fakes.records, "codex.arguments"), "utf8"),
      ).pipe(
        Effect.map(
          (text) =>
            text
              .split("\n")
              .filter((line) => line.startsWith("debug prompt-input")).length,
        ),
      );
      const preview = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup_fast",
      });
      yield* confirmSystemConnections(services, ACTOR, confirmationOf(preview));
      expect(yield* renders).toBe(0);
      const detected = yield* detectSystemConnections(services);
      expect(detected.executors[1].workerPrompt).toBe("ok");
      expect(yield* renders).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("approves again a CLI that changed since its approval", () =>
    Effect.gen(function* () {
      const fakes = yield* signedIn("signed-out");
      const services = yield* openSetup(fakes);
      const preview = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup",
      });
      yield* confirmSystemConnections(services, ACTOR, confirmationOf(preview));
      yield* writeFake(fakes, "codex", {
        state: "signed-in",
        version: "codex-cli 0.161.0",
      });
      const detected = yield* detectSystemConnections(services);
      expect(detected.executors[1].executableApproved).toBe(false);
      const update = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_update",
      });
      expect(update.items[1]).toMatchObject({
        connection: { action: "existing", name: "codex" },
        executable: { action: "approve", version: "0.161.0" },
      });
      const confirmed = yield* confirmSystemConnections(
        services,
        ACTOR,
        confirmationOf(update),
      );
      expect(confirmed.items[0]?.approvalReceipt?.method).toBe(
        "integration.apply.codex",
      );
      expect(confirmed.items[0]?.connectionReceipt).toBeUndefined();
      expect(
        (yield* detectSystemConnections(services)).executors[1]
          .executableApproved,
      ).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps one CLI's setup when the other's approval fails, and never runs a proof twice",
    () =>
      Effect.gen(function* () {
        const services = yield* openSetup(yield* signedIn("signed-in"), {
          claude: false,
        });
        const preview = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_setup",
        });
        expect(preview.items.map((item) => item.executable?.action)).toEqual([
          "approve",
          "approve",
        ]);
        const failed = yield* Effect.flip(
          confirmSystemConnections(services, ACTOR, confirmationOf(preview)),
        );
        expect(failed.code).toBe("resource_not_found");
        const detected = yield* detectSystemConnections(services);
        expect(detected.executors.map((item) => item.connection?.name)).toEqual(
          [undefined, "codex"],
        );
        const again = yield* Effect.flip(
          confirmSystemConnections(services, ACTOR, confirmationOf(preview)),
        );
        expect(again).toMatchObject({
          code: "storage_conflict",
          retryable: false,
        });
        expect(again.message).toContain("Another confirmation");
      }).pipe(Effect.scoped),
  );

  it.effect("refuses a confirmation for another actor, command or digest", () =>
    Effect.gen(function* () {
      const services = yield* openSetup(yield* signedIn("signed-in"));
      const preview = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup",
      });
      const valid = confirmationOf(preview);
      const refusals = yield* Effect.forEach(
        [
          { actor: "actor_other", parameters: valid },
          {
            actor: ACTOR,
            parameters: { ...valid, commandId: "command_other" },
          },
          {
            actor: ACTOR,
            parameters: { ...valid, inputDigest: `sha256:${"0".repeat(64)}` },
          },
          { actor: ACTOR, parameters: { ...valid, proof: "b".repeat(43) } },
        ],
        ({ actor, parameters }) =>
          Effect.flip(confirmSystemConnections(services, actor, parameters)),
      );
      expect(refusals.map((error) => error.code)).toEqual([
        "storage_conflict",
        "storage_conflict",
        "storage_conflict",
        "storage_conflict",
      ]);
      const detected = yield* detectSystemConnections(services);
      expect(detected.executors.map((item) => item.connection)).toEqual([
        undefined,
        undefined,
      ]);
      const capped = yield* Effect.flip(
        confirmSystemConnections(services, ACTOR, {
          ...valid,
          maxConcurrentSessions: 9,
        }),
      );
      expect(capped.message).toContain("changed since the preview");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a confirmation after a CLI changed since the preview",
    () =>
      Effect.gen(function* () {
        const fakes = yield* signedIn("signed-in");
        const services = yield* openSetup(fakes);
        const preview = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_setup",
        });
        yield* writeFake(fakes, "codex", {
          state: "signed-in",
          version: "codex-cli 0.161.0",
        });
        const changed = yield* Effect.flip(
          confirmSystemConnections(services, ACTOR, confirmationOf(preview)),
        );
        expect(changed).toMatchObject({
          code: "storage_conflict",
          retryable: false,
        });
        expect(changed.message).toContain("changed since the preview");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "skips signed-out, missing, settings-endpoint and unnamed CLIs",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        yield* writeFake(fakes, "claude", { state: "signed-in" });
        yield* writeHomeFile(
          fakes,
          [".claude", "settings.json"],
          JSON.stringify({
            apiKeyHelper: "/bin/false fixture-helper-secret",
            env: {
              ["ANTHROPIC_AUTH_TOKEN"]: "fixture-token-secret",
              ["ANTHROPIC_BASE_URL"]: "https://proxy.example.host26",
            },
          }),
        );
        const services = yield* openSetup(fakes);
        const preview = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_setup",
        });
        expect(preview.items).toEqual([
          {
            auth: "custom-endpoint",
            endpoint: {
              credential: "helper",
              hint: "maia login gateway --name <name> --base-url https://proxy.example.host26 --api-key-stdin",
              host: "proxy.example.host26",
            },
            executor: "claude-code",
            reason: "settings-endpoint",
          },
          { auth: "unknown", executor: "codex-cli", reason: "missing" },
        ]);
        const detected = yield* detectSystemConnections(services);
        expect(
          connectionDetectResultSchema.parse(detected).executors[0].endpoint,
        ).toEqual(preview.items[0].endpoint);
        expect(
          connectionSystemPreviewResultSchema.parse(
            JSON.parse(JSON.stringify(preview)),
          ),
        ).toEqual(preview);
        expect(JSON.stringify([detected, preview])).not.toMatch(
          /fixture-(?:helper|token)-secret/u,
        );
        const confirmed = yield* confirmSystemConnections(
          services,
          ACTOR,
          confirmationOf(preview),
        );
        expect(confirmed.items).toEqual([]);

        yield* writeFake(fakes, "codex", { state: "signed-out" });
        const signedOut = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_setup_signed_out",
        });
        expect(signedOut.items[1]).toEqual({
          auth: "none",
          executor: "codex-cli",
          reason: "signed-out",
        });

        yield* writeFake(fakes, "codex", { state: "signed-out" });
        yield* writeHomeFile(
          fakes,
          [".codex", "config.toml"],
          'model_provider = "proxy"\n[model_providers.proxy]\nbase_url = "https://proxy.example.host26/v1"\n[model_providers.proxy.auth]\ncommand = "/bin/false"\n',
        );
        yield* Effect.forEach(["codex", "codex-system"], (name, index) =>
          services.database.executeConnectionRequest(ACTOR, {
            method: "connection.create",
            parameters: {
              commandId: `command_taken_${String(index)}`,
              configRootKind: "maia-managed",
              executor: "codex-cli",
              name,
            },
          }),
        );
        const taken = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_setup_taken",
        });
        expect(taken.items[1]).toMatchObject({
          auth: "custom-endpoint",
          reason: "name-taken",
        });
      }).pipe(Effect.scoped),
  );
});
