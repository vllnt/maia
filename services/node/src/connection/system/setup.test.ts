import { rename, rm, symlink, writeFile } from "node:fs/promises";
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
  approve,
  confirmSystemConnections,
  detectSystemConnections,
  previewSystemConnections,
} from "./setup.js";
import { confirmationOf } from "./testing/confirmation.js";

// A hang guard: each test runs fake vendor CLIs as real processes and opens
// SQLite; 1.2-2.4 s at load 12-15 on 12 CPUs, past 5 s at load 30.
vi.setConfig({ testTimeout: 15_000 });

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
