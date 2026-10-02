import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { describe, expect } from "vitest";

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

/** A real Node database, integration application and vendor CLI reader over the fakes. */
const openSetup = (fakes: VendorFakes) =>
  Effect.gen(function* () {
    const database = yield* Effect.acquireRelease(
      nodeDatabaseInternals.acquireAtVersion(
        pathsIn(fakes.root),
        nodeDatabaseInternals.latestSchemaVersion,
      ),
      (resource) => Effect.orDie(resource.release),
    );
    const application: IntegrationAuthorizationApplication = {
      claudeCode: {
        pathValue: yield* nativeClaude(fakes),
        stateDirectory: fakes.root,
      },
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
        environment: {
          ["HOME"]: fakes.home,
          ["PATH"]: `${fakes.bin}:/usr/bin:/bin`,
        },
      }).pipe(Effect.provide(platform)),
    };
    return services;
  });

const twoSignedIn = Effect.gen(function* () {
  const fakes = yield* vendorFakes;
  yield* writeFake(fakes, "claude", { state: "signed-in" });
  yield* writeFake(fakes, "codex", { state: "signed-in" });
  return { fakes, services: yield* openSetup(fakes) };
});

describe("maia setup", () => {
  it.effect("previews, confirms and replays the use of both CLIs", () =>
    Effect.gen(function* () {
      const { services } = yield* twoSignedIn;
      const preview = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup",
        maxConcurrentSessions: 6,
      });
      expect(
        preview.items.map((item) => [item.connection, item.executable?.action]),
      ).toEqual([
        [
          { action: "create", maxConcurrentSessions: 6, name: "claude" },
          "approve",
        ],
        [
          { action: "create", maxConcurrentSessions: 6, name: "codex" },
          "approve",
        ],
      ]);
      const confirmation = {
        commandId: "command_setup",
        inputDigest: preview.inputDigest,
        maxConcurrentSessions: 6,
        proof: preview.proof,
      };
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
          "claude-code",
          "claude",
          { kind: "system-default" },
          6,
          "connection.create",
          "integration.apply.claude-code",
        ],
        [
          "codex-cli",
          "codex",
          { kind: "system-default" },
          6,
          "connection.create",
          "integration.apply.codex",
        ],
      ]);
      const replayed = yield* confirmSystemConnections(
        services,
        ACTOR,
        confirmation,
      );
      expect(replayed).toEqual({ ...confirmed, delivery: "duplicate" });

      const detected = yield* detectSystemConnections(services);
      expect(
        detected.executors.map((item) => [
          item.connection?.name,
          item.executableApproved,
        ]),
      ).toEqual([
        ["claude", true],
        ["codex", true],
      ]);
      const again = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup_again",
      });
      expect(
        again.items.map((item) => [
          item.connection?.action,
          item.executable?.action,
        ]),
      ).toEqual([
        ["existing", "existing"],
        ["existing", "existing"],
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a confirmation for another actor, command or digest", () =>
    Effect.gen(function* () {
      const { services } = yield* twoSignedIn;
      const preview = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup",
      });
      const valid = {
        commandId: "command_setup",
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      };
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
          { actor: ACTOR, parameters: { ...valid, maxConcurrentSessions: 9 } },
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
        "storage_conflict",
      ]);
      const detected = yield* detectSystemConnections(services);
      expect(detected.executors.map((item) => item.connection)).toEqual([
        undefined,
        undefined,
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a confirmation after a CLI changed since the preview",
    () =>
      Effect.gen(function* () {
        const { fakes, services } = yield* twoSignedIn;
        const preview = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_setup",
        });
        yield* writeFake(fakes, "codex", {
          state: "signed-in",
          version: "codex-cli 0.161.0",
        });
        const changed = yield* Effect.flip(
          confirmSystemConnections(services, ACTOR, {
            commandId: "command_setup",
            inputDigest: preview.inputDigest,
            proof: preview.proof,
          }),
        );
        expect(changed).toMatchObject({
          code: "storage_conflict",
          retryable: true,
        });
        expect(changed.message).toContain("changed since the preview");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "skips signed-out, missing and settings-endpoint CLIs and creates nothing for them",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        yield* writeFake(fakes, "claude", { state: "signed-in" });
        yield* writeHomeFile(
          fakes,
          [".claude", "settings.json"],
          JSON.stringify({
            apiKeyHelper: "/bin/false",
            env: { ["ANTHROPIC_BASE_URL"]: "https://proxy.example.host26" },
          }),
        );
        const services = yield* openSetup(fakes);
        const preview = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_setup",
        });
        expect(preview.items).toEqual([
          {
            auth: "custom-endpoint",
            endpoint: { credential: "helper", host: "proxy.example.host26" },
            executor: "claude-code",
            reason: "settings-endpoint",
          },
          { auth: "unknown", executor: "codex-cli", reason: "missing" },
        ]);
        const confirmed = yield* confirmSystemConnections(services, ACTOR, {
          commandId: "command_setup",
          inputDigest: preview.inputDigest,
          proof: preview.proof,
        });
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
      }).pipe(Effect.scoped),
  );
});
