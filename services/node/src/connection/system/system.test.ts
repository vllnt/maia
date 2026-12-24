import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";

import { it } from "@effect/vitest";
import {
  connectionDetectResultSchema,
  connectionSystemPreviewResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, vi } from "vitest";

import { ACTOR, openSetup, signedIn } from "../testing/setup-services.js";
import {
  vendorFakes,
  writeFake,
  writeHomeFile,
} from "../testing/vendor-fakes.js";

import {
  confirmSystemConnections,
  detectSystemConnections,
  previewSystemConnections,
} from "./setup.js";
import { confirmationOf } from "./testing/confirmation.js";

// A hang guard: each test runs fake vendor CLIs as real processes and opens
// SQLite; 1.2-2.4 s at load 12-15 on 12 CPUs, past 5 s at load 30.
vi.setConfig({ testTimeout: 15_000 });

describe("maia setup", () => {
  it.effect(
    "adopts a Claude endpoint the CLI's settings name with a helper, never running the helper or keeping a key",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        yield* writeFake(fakes, "claude", { state: "signed-out" });
        const ran = join(fakes.records, "helper-ran");
        yield* writeHomeFile(
          fakes,
          ["print-key"],
          `#!/bin/sh\ntouch '${ran}'\necho fixture-helper-output\n`,
        );
        yield* Effect.promise(() =>
          chmod(join(fakes.home, "print-key"), 0o755),
        );
        yield* writeHomeFile(
          fakes,
          [".claude", "settings.json"],
          JSON.stringify({
            apiKeyHelper: `${join(fakes.home, "print-key")} fixture-helper-secret`,
            env: {
              ["ANTHROPIC_AUTH_TOKEN"]: "fixture-token-secret",
              ["ANTHROPIC_BASE_URL"]: "https://proxy.example.test:8317/v1",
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
            connection: {
              action: "create",
              maxConcurrentSessions: 2,
              name: "claude",
            },
            endpoint: {
              credential: "helper",
              hint: "maia login gateway --name <name> --base-url https://proxy.example.test:8317 --api-key-stdin",
              host: "proxy.example.test:8317",
            },
            executable: {
              action: "approve",
              path: expect.stringMatching(/\/claude$/u),
              version: "2.1.287",
            },
            executor: "claude-code",
          },
          { auth: "unknown", executor: "codex-cli", reason: "missing" },
        ]);
        expect(
          connectionSystemPreviewResultSchema.parse(
            JSON.parse(JSON.stringify(preview)),
          ),
        ).toEqual(preview);
        const previewed = yield* detectSystemConnections(services);
        expect(previewed.executors[0].connection).toBeUndefined();

        const confirmed = yield* confirmSystemConnections(
          services,
          ACTOR,
          confirmationOf(preview),
        );
        const [adopted] = confirmed.items;
        expect(adopted?.connection).toMatchObject({
          configRoot: { kind: "system-default" },
          endpoint: {
            credential: "cli-config",
            host: "proxy.example.test:8317",
          },
          executor: "claude-code",
          name: "claude",
        });
        expect(Object.keys(adopted?.connection ?? {}).toSorted()).toEqual([
          "configRoot",
          "connectionId",
          "createdAt",
          "endpoint",
          "executor",
          "limitedUntil",
          "maxConcurrentSessions",
          "name",
          "revision",
          "schemaVersion",
          "state",
          "updatedAt",
        ]);
        expect(adopted?.connectionReceipt?.method).toBe("connection.create");
        const shown = yield* services.database.readConnection(
          adopted?.connection.connectionId ?? "",
        );
        expect(shown.endpoint).toEqual(adopted?.connection.endpoint);
        const detected = yield* detectSystemConnections(services);
        expect(detected.executors[0]).toMatchObject({
          connection: { name: "claude", state: "enabled" },
        });
        expect(
          JSON.stringify([previewed, preview, confirmed, shown, detected]),
        ).not.toMatch(/fixture-(?:helper|token)-(?:secret|output)|print-key/u);
        expect(
          yield* Effect.promise(() =>
            readFile(ran, "utf8").then(
              () => "ran",
              () => "never ran",
            ),
          ),
        ).toBe("never ran");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "records the host of a Codex provider the CLI's config names with an auth command",
    () =>
      Effect.gen(function* () {
        const fakes = yield* signedIn("signed-out");
        yield* writeHomeFile(
          fakes,
          [".codex", "config.toml"],
          'model_provider = "proxy"\n[model_providers.proxy]\nbase_url = "https://proxy.example.test/v1"\n[model_providers.proxy.auth]\ncommand = "/bin/false"\nargs = ["fixture-helper-secret"]\n',
        );
        const services = yield* openSetup(fakes);
        const preview = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_setup_codex",
        });
        expect(preview.items[1]).toMatchObject({
          auth: "custom-endpoint",
          connection: { action: "create", name: "codex" },
          endpoint: { credential: "helper", host: "proxy.example.test" },
        });
        const confirmed = yield* confirmSystemConnections(
          services,
          ACTOR,
          confirmationOf(preview),
        );
        expect(confirmed.items[0]?.connection).toMatchObject({
          configRoot: { kind: "system-default" },
          endpoint: { credential: "cli-config", host: "proxy.example.test" },
          executor: "codex-cli",
        });
        expect(JSON.stringify(confirmed)).not.toMatch(
          /fixture-helper-secret|\/bin\/false/u,
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses an endpoint confirmation once the CLI's settings changed, and keeps an endpoint without a helper unreadable",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        yield* writeFake(fakes, "claude", { state: "signed-in" });
        const settings = (helper: boolean) =>
          writeHomeFile(
            fakes,
            [".claude", "settings.json"],
            JSON.stringify({
              ...(helper ? { apiKeyHelper: "/bin/false" } : {}),
              env: { ["ANTHROPIC_BASE_URL"]: "https://proxy.example.test" },
            }),
          );
        yield* settings(true);
        const services = yield* openSetup(fakes);
        const preview = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_setup",
        });
        expect(preview.items[0]).toMatchObject({
          connection: { action: "create" },
          endpoint: { credential: "helper", host: "proxy.example.test" },
        });
        yield* settings(false);
        const stale = yield* Effect.flip(
          confirmSystemConnections(services, ACTOR, confirmationOf(preview)),
        );
        expect(stale).toMatchObject({
          code: "storage_conflict",
          retryable: false,
        });
        expect(stale.message).toContain("changed since the preview");
        const detected = yield* detectSystemConnections(services);
        expect(detected.executors[0]).toMatchObject({ auth: "unknown" });
        expect(detected.executors[0].connection).toBeUndefined();
        expect(detected.executors[0].endpoint).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.effect("skips signed-out, missing and unnamed CLIs", () =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      const services = yield* openSetup(fakes);
      const detected = yield* detectSystemConnections(services);
      expect(connectionDetectResultSchema.parse(detected).executors).toEqual(
        detected.executors,
      );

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
        'model_provider = "proxy"\n[model_providers.proxy]\nbase_url = "https://proxy.example.test/v1"\n[model_providers.proxy.auth]\ncommand = "/bin/false"\n',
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
