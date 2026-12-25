import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { openSetup, signedIn } from "../testing/setup-services.js";
import { writeFake } from "../testing/vendor-fakes.js";

import type { UpdateAvailability } from "./availability/index.js";
import { detectSystemConnections, type SystemSetupServices } from "./setup.js";
import {
  approvedServices,
  CODEX,
  codexUpkeep,
  found,
  refusalCode,
  registryAnswering,
} from "./testing/upkeep-fixture.js";
import { refreshUpkeep, type UpkeepServices } from "./upkeep.js";

/** The fields a client from before the upkeep facts decodes; its strict reader rejects any other. */
const OLDER_READER_FIELDS = new Set([
  "accountKind",
  "auth",
  "binary",
  "connection",
  "endpoint",
  "executableApproved",
  "executor",
  "workerPrompt",
]);

describe("harness upkeep", () => {
  it.effect(
    "reports a found CLI with the default policy before any approval",
    () =>
      Effect.gen(function* () {
        const fakes = yield* signedIn("signed-in");
        const services: SystemSetupServices = {
          ...(yield* openSetup(fakes)),
          availability: registryAnswering(found("0.164.0")),
        };
        expect(yield* codexUpkeep(services)).toEqual({
          available: found("0.164.0")[CODEX],
          policy: "notify",
        });
      }).pipe(Effect.scoped),
  );

  it.effect("keeps the upkeep facts from a client that does not ask", () =>
    Effect.gen(function* () {
      const { services } = yield* approvedServices(found("0.164.0"));
      const plain = yield* detectSystemConnections(services);
      expect(plain.executors[1].binary.found).toBe(true);
      expect(
        plain.executors
          .flatMap((item) => Object.keys(item))
          .filter((key) => !OLDER_READER_FIELDS.has(key)),
      ).toEqual([]);
      const asked = yield* detectSystemConnections(services, { upkeep: true });
      expect(asked.executors[1].upkeep).toMatchObject({
        proposal: { kind: "update-available" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "proposes the vendor's own update once a newer version is known",
    () =>
      Effect.gen(function* () {
        const { services } = yield* approvedServices(found("0.164.0"));
        expect(yield* codexUpkeep(services)).toEqual({
          approved: { launchable: "yes", version: "0.160.0" },
          available: found("0.164.0")[CODEX],
          policy: "notify",
          proposal: { command: "codex update", kind: "update-available" },
        });
      }).pipe(Effect.scoped),
  );

  it.effect("proposes the release that follows an installed prerelease", () =>
    Effect.gen(function* () {
      const { services } = yield* approvedServices(
        found("0.164.0"),
        "codex-cli 0.164.0-beta.1",
      );
      expect((yield* codexUpkeep(services))?.proposal).toEqual({
        command: "codex update",
        kind: "update-available",
      });
    }).pipe(Effect.scoped),
  );

  // A hang guard: 3.7–4.4 s at load 10.5; 3× the slowest, rounded up.
  it.effect(
    "proposes nothing for the same, an older or an unknown version",
    () =>
      Effect.gen(function* () {
        yield* Effect.forEach(
          [found("0.160.0"), found("0.159.9"), {}],
          (answer) =>
            Effect.gen(function* () {
              const { services } = yield* approvedServices(answer);
              expect((yield* codexUpkeep(services))?.proposal).toBeUndefined();
            }),
        );
      }).pipe(Effect.scoped),
    15_000,
  );

  it.effect(
    "proposes approving a build that replaced the approved one, and cannot say if the approved one starts",
    () =>
      Effect.gen(function* () {
        const { fakes, services } = yield* approvedServices(found("0.164.0"));
        expect((yield* codexUpkeep(services))?.approved).toEqual({
          launchable: "yes",
          version: "0.160.0",
        });
        yield* writeFake(fakes, "codex", {
          state: "signed-in",
          version: "codex-cli 0.161.0",
        });
        const replaced = yield* codexUpkeep(services);
        expect(replaced?.approved).toEqual({ launchable: "unknown" });
        expect(replaced).toMatchObject({
          proposal: {
            command: "maia integration plan codex",
            kind: "approve-installed",
          },
        });
      }).pipe(Effect.scoped),
  );

  it.effect("refreshes through the registry when the Node has one", () =>
    Effect.gen(function* () {
      const { services } = yield* approvedServices();
      const withRegistry = {
        ...services,
        availability: registryAnswering(found("0.164.0")),
      };
      expect(yield* refreshUpkeep(withRegistry)).toEqual({
        executors: [
          { executor: "claude-code", refreshed: false },
          {
            available: found("0.164.0")[CODEX],
            executor: CODEX,
            refreshed: true,
          },
        ],
        method: "connection.upkeep.refresh",
      });
      const unanswered: UpdateAvailability = {
        cached: Effect.succeed(found("0.163.0")),
        refresh: Effect.succeed({}),
      };
      expect(
        yield* refreshUpkeep({ ...services, availability: unanswered }),
      ).toEqual({
        executors: [
          { executor: "claude-code", refreshed: false },
          {
            available: found("0.163.0")[CODEX],
            executor: CODEX,
            refreshed: false,
          },
        ],
        method: "connection.upkeep.refresh",
      });
      const without: UpkeepServices = { database: services.database };
      expect(yield* refusalCode(refreshUpkeep(without))).toBe(
        "command_not_implemented",
      );
    }).pipe(Effect.scoped),
  );
});
