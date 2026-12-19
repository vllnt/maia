import {
  chmod,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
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
  approve,
  confirmSystemConnections,
  detectSystemConnections,
  previewSystemConnections,
} from "./setup.js";

// A hang guard: each test runs fake vendor CLIs as real processes and opens
// SQLite; 1.2-2.4 s at load 12-15 on 12 CPUs, past 5 s at load 30.
vi.setConfig({ testTimeout: 15_000 });

/** What a confirmation repeats from its preview, the previewed cap and flag included. */
const confirmationOf = (preview: {
  readonly commandId: string;
  readonly includeIntegrations?: boolean;
  readonly inputDigest: string;
  readonly maxConcurrentSessions?: number;
  readonly proof: string;
}) => ({
  commandId: preview.commandId,
  ...(preview.includeIntegrations === undefined
    ? {}
    : { includeIntegrations: preview.includeIntegrations }),
  inputDigest: preview.inputDigest,
  ...(preview.maxConcurrentSessions === undefined
    ? {}
    : { maxConcurrentSessions: preview.maxConcurrentSessions }),
  proof: preview.proof,
});

describe("detection of the maia a Session runs", () => {
  it.effect("rides along only when the request asks", () =>
    Effect.gen(function* () {
      const fakes = yield* signedIn("signed-in");
      const services = yield* openSetup(fakes);
      const maia = join(fakes.bin, "maia");
      yield* Effect.promise(() =>
        writeFile(maia, "#!/bin/sh\nexit 126\n", { mode: 0o755 }),
      );
      expect(yield* detectSystemConnections(services)).not.toHaveProperty(
        "sessionCli",
      );
      const detected = yield* detectSystemConnections(services, {
        sessionCli: true,
      });
      expect(detected.sessionCli).toEqual({ path: maia, state: "broken" });
      expect(connectionDetectResultSchema.parse(detected)).toEqual(detected);
    }).pipe(Effect.scoped),
  );
});

describe("setup of pi", () => {
  const withPi = Effect.gen(function* () {
    const fakes = yield* signedIn("signed-out");
    const pi = join(fakes.bin, "pi");
    yield* Effect.promise(() =>
      writeFile(pi, "#!/bin/sh\nexit 0\n", { mode: 0o755 }),
    );
    return { pi, services: yield* openSetup(fakes) };
  });

  it.effect("detects pi on the PATH and approves it through setup", () =>
    Effect.gen(function* () {
      const { pi, services } = yield* withPi;
      expect(yield* detectSystemConnections(services)).not.toHaveProperty(
        "integrations",
      );
      const detected = yield* detectSystemConnections(services, {
        includeIntegrations: true,
      });
      expect(detected.integrations).toEqual([
        {
          binary: { found: true, onNodePath: true, path: pi },
          executableApproved: false,
          executor: "pi",
        },
      ]);
      expect(connectionDetectResultSchema.parse(detected)).toEqual(detected);

      const preview = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup_pi",
        includeIntegrations: true,
      });
      expect(preview.integrations).toEqual([
        { executable: { action: "approve", path: pi }, executor: "pi" },
      ]);
      expect(connectionSystemPreviewResultSchema.parse(preview)).toEqual(
        preview,
      );
      expect(preview.includeIntegrations).toBe(true);
      const confirmation = confirmationOf(preview);
      const confirmed = yield* confirmSystemConnections(
        services,
        ACTOR,
        confirmation,
      );
      expect(
        confirmed.integrations?.map((item) => [
          item.executor,
          item.approvalReceipt?.method,
        ]),
      ).toEqual([["pi", "integration.apply.pi"]]);
      expect(confirmed.items.map((item) => item.executor)).toEqual([
        "codex-cli",
      ]);
      expect(
        yield* confirmSystemConnections(services, ACTOR, confirmation),
      ).toEqual({ ...confirmed, delivery: "duplicate" });

      const after = yield* detectSystemConnections(services, {
        includeIntegrations: true,
      });
      expect(after.integrations?.[0].executableApproved).toBe(true);
      const again = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup_pi_again",
        includeIntegrations: true,
      });
      expect(again.integrations?.[0].executable?.action).toBe("existing");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses to approve a pi replaced or retargeted after the preview",
    () =>
      Effect.gen(function* () {
        const changes = {
          overwritten: (pi: string) =>
            writeFile(pi, "#!/bin/sh\necho replaced after preview\nexit 0\n", {
              mode: 0o755,
            }),
          retargeted: async (pi: string) => {
            const other = `${pi}-v2`;
            await writeFile(other, "#!/bin/sh\necho v2\nexit 0\n", {
              mode: 0o755,
            });
            await rm(pi);
            await symlink(other, pi);
          },
        };
        const outcomes = yield* Effect.forEach(
          Object.entries(changes),
          ([name, change]) =>
            Effect.gen(function* () {
              const { pi, services } = yield* withPi;
              if (name === "retargeted") {
                yield* Effect.promise(async () => {
                  await rename(pi, `${pi}-v1`);
                  await symlink(`${pi}-v1`, pi);
                });
              }
              const preview = yield* previewSystemConnections(services, ACTOR, {
                commandId: `command_setup_pi_${name}`,
                includeIntegrations: true,
              });
              const planned = preview.integrations?.[0].executable?.action;
              yield* Effect.promise(() => change(pi));
              const refused = yield* Effect.flip(
                confirmSystemConnections(
                  services,
                  ACTOR,
                  confirmationOf(preview),
                ),
              );
              const after = yield* detectSystemConnections(services, {
                includeIntegrations: true,
              });
              return [
                name,
                planned,
                refused.code,
                after.integrations?.[0].executableApproved,
              ];
            }),
        );
        expect(outcomes).toEqual([
          ["overwritten", "approve", "storage_conflict", false],
          ["retargeted", "approve", "storage_conflict", false],
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("approves no pi whose hash no preview bound", () =>
    Effect.gen(function* () {
      const { services } = yield* withPi;
      const refused = yield* Effect.flip(
        approve(services, "command_direct_pi", "pi"),
      );
      const after = yield* detectSystemConnections(services, {
        includeIntegrations: true,
      });
      expect([
        refused.code,
        after.integrations?.[0].executableApproved,
      ]).toEqual(["storage_conflict", false]);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves pi out unless asked, and skips a missing pi", () =>
    Effect.gen(function* () {
      const { services } = yield* withPi;
      const plain = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_setup_plain",
      });
      expect(plain).not.toHaveProperty("integrations");
      const confirmedPlain = yield* confirmSystemConnections(
        services,
        ACTOR,
        confirmationOf(plain),
      );
      expect(confirmedPlain).not.toHaveProperty("integrations");

      const missing = yield* openSetup(yield* signedIn("signed-out"));
      const preview = yield* previewSystemConnections(missing, ACTOR, {
        commandId: "command_setup_no_pi",
        includeIntegrations: true,
      });
      expect(preview.integrations).toEqual([
        { executor: "pi", reason: "missing" },
      ]);
      const confirmed = yield* confirmSystemConnections(
        missing,
        ACTOR,
        confirmationOf(preview),
      );
      expect(confirmed.integrations).toEqual([]);

      // A retry with another opt-in than the confirmation's gets no replay;
      // an absent flag and false ask the same.
      const absent = {
        commandId: preview.commandId,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      };
      const mismatched = [
        [services, { ...confirmationOf(plain), includeIntegrations: true }],
        [missing, absent],
        [missing, { ...confirmationOf(preview), includeIntegrations: false }],
      ] as const;
      const failures = yield* Effect.forEach(mismatched, ([setup, retry]) =>
        Effect.flip(confirmSystemConnections(setup, ACTOR, retry)),
      );
      expect(
        failures.map((failure) => [
          failure.code,
          failure.message.includes("includeIntegrations"),
        ]),
      ).toEqual([
        ["storage_conflict", true],
        ["storage_conflict", true],
        ["storage_conflict", true],
      ]);
      const replays = yield* Effect.forEach(
        [
          [services, { ...confirmationOf(plain), includeIntegrations: false }],
          [missing, confirmationOf(preview)],
        ] as const,
        ([setup, retry]) => confirmSystemConnections(setup, ACTOR, retry),
      );
      expect(replays).toEqual([
        { ...confirmedPlain, delivery: "duplicate" },
        { ...confirmed, delivery: "duplicate" },
      ]);
    }).pipe(Effect.scoped),
  );
});

describe("replay of a confirmed setup", () => {
  it.effect(
    "a stored result that no longer parses fails as internal_error before the opt-in is compared",
    () =>
      Effect.gen(function* () {
        const services = yield* openSetup(yield* signedIn("signed-out"));
        const plain = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_setup_bad_row",
        });
        const binding = {
          actorId: ACTOR,
          commandId: plain.commandId,
          inputDigest: plain.inputDigest,
          proof: plain.proof,
        };
        yield* services.database.systemSetup.claimPreview(binding);
        yield* services.database.systemSetup.recordResult(plain.proof, "{}");
        const failure = yield* Effect.flip(
          confirmSystemConnections(services, ACTOR, {
            ...confirmationOf(plain),
            includeIntegrations: true,
          }),
        );
        expect(failure.code).toBe("internal_error");
      }).pipe(Effect.scoped),
  );
});

describe("maia setup", () => {
  it.effect(
    "uses the Node account default in setup planning and confirmation",
    () =>
      Effect.gen(function* () {
        const base = yield* openSetup(yield* signedIn("signed-out"));
        const services = {
          ...base,
          database: { ...base.database, defaultAccountSessions: 64 },
        };
        const preview = yield* previewSystemConnections(services, ACTOR, {
          commandId: "command_default_cap",
        });
        expect(preview.items[1].connection).toMatchObject({
          maxConcurrentSessions: 64,
        });
        const confirmed = yield* confirmSystemConnections(
          services,
          ACTOR,
          confirmationOf(preview),
        );
        expect(confirmed.items[0]?.connection.maxConcurrentSessions).toBe(64);
      }).pipe(Effect.scoped),
  );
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
