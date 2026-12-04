import { it } from "@effect/vitest";
import type { ConnectionExecutor } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { ACTOR, openSetup, signedIn } from "../testing/setup-services.js";
import { writeFake } from "../testing/vendor-fakes.js";

import type { Availability, UpdateAvailability } from "./availability.js";
import {
  confirmSystemConnections,
  detectSystemConnections,
  previewSystemConnections,
  type SystemSetupServices,
} from "./setup.js";
import {
  confirmUpkeep,
  previewUpkeep,
  refreshUpkeep,
  type UpkeepServices,
} from "./upkeep.js";
import { isNewer } from "./upkeep-facts.js";

const CODEX = "codex-cli" satisfies ConnectionExecutor;

const found = (version: string): Availability => ({
  [CODEX]: {
    checkedAt: "2026-10-23T00:00:00.000Z",
    source: "npm-registry",
    version,
  },
});

const registryAnswering = (answer: Availability): UpdateAvailability => ({
  cached: Effect.succeed(answer),
  refresh: Effect.succeed(answer),
});

/** Setup approved both fake CLIs, as `maia setup` leaves a Node. */
const approvedServices = (
  answer: Availability = {},
  codexVersion = "codex-cli 0.160.0",
) =>
  Effect.gen(function* () {
    const fakes = yield* signedIn("signed-in");
    yield* writeFake(fakes, "codex", {
      state: "signed-in",
      version: codexVersion,
    });
    const services: SystemSetupServices = {
      ...(yield* openSetup(fakes)),
      availability: registryAnswering(answer),
    };
    const preview = yield* previewSystemConnections(services, ACTOR, {
      commandId: "command_setup",
    });
    yield* confirmSystemConnections(services, ACTOR, preview);
    return { fakes, services };
  });

const codexUpkeep = (services: SystemSetupServices) =>
  Effect.map(
    detectSystemConnections(services, { upkeep: true }),
    (detected) => {
      const [, codex] = detected.executors;
      return codex.upkeep;
    },
  );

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

const policyChange = (
  commandId: string,
  policy: "auto" | "notify" | "off",
  executor: ConnectionExecutor = CODEX,
) => ({ commandId, executor, policy });

const refusalCode = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.map(Effect.flip(effect), (error) => error.code);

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

  it("orders versions by their precedence, prereleases included", () => {
    const newer = [
      ["1.2.3", "1.2.3-beta.1"],
      ["1.2.3-beta.2", "1.2.3-beta.1"],
      ["1.2.3-beta.10", "1.2.3-beta.2"],
      ["1.2.3-beta", "1.2.3-alpha"],
      ["1.2.3-beta.1", "1.2.3-beta"],
      ["1.2.3-alpha", "1.2.3-1"],
      ["1.2.4-rc.1", "1.2.3"],
      ["1.10.0", "1.9.9"],
      ["1.0.0-01a", "1.0.0-0"],
      ["1.0.0-a-b", "1.0.0-a"],
    ] as const;
    const notNewer = [
      ["1.2.3-beta.1", "1.2.3"],
      ["1.2.3", "1.2.3"],
      ["1.2.3-beta.1", "1.2.3-beta.1"],
      ["1.2.3-1", "1.2.3-alpha"],
      ["1.2.3+build.5", "1.2.3"],
      ["1.2.3", "1.2.3+build.5"],
      ["1.2.2", "1.2.3"],
      ["latest", "1.2.3"],
      ["1.2.3", "unknown"],
    ] as const;
    expect(newer.filter(([next, current]) => !isNewer(next, current))).toEqual(
      [],
    );
    expect(
      notNewer.filter(([next, current]) => isNewer(next, current)),
    ).toEqual([]);
  });

  it("compares every digit of a number, past what a float holds", () => {
    const big = "9007199254740992";
    const next = "9007199254740993";
    expect([
      isNewer(`1.0.0-${next}`, `1.0.0-${big}`),
      isNewer(`${next}.0.0`, `${big}.0.0`),
      isNewer(`1.${next}.0`, `1.${big}.0`),
      isNewer("1.0.0-10", "1.0.0-9"),
    ]).toEqual([true, true, true, true]);
    expect([
      isNewer(`1.0.0-${big}`, `1.0.0-${next}`),
      isNewer(`1.0.0-${big}`, `1.0.0-${big}`),
      isNewer(`${big}.0.0`, `${next}.0.0`),
    ]).toEqual([false, false, false]);
  });

  it("never proposes a version outside the SemVer grammar", () => {
    const malformed = [
      "01.0.0",
      "1.00.0",
      "1.0.00",
      "2.0.0garbage",
      "1.0",
      "1.0.0.1",
      "v1.0.0",
      "1.0.0-",
      "1.0.0-a..b",
      "1.0.0-02",
      "1.0.0+",
      "1.0.0+a..b",
    ];
    expect(malformed.filter((version) => isNewer(version, "0.9.0"))).toEqual(
      [],
    );
    expect(malformed.filter((version) => isNewer("9.0.0", version))).toEqual(
      [],
    );
    expect(isNewer("1.0.0-02", "1.0.0-1")).toBe(false);
    expect(isNewer("1.0.0-2", "1.0.0-01")).toBe(false);
  });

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

  it.effect(
    "changes the policy through preview, confirmation and a receipt",
    () =>
      Effect.gen(function* () {
        const { services } = yield* approvedServices(found("0.164.0"));
        const preview = yield* previewUpkeep(
          services,
          ACTOR,
          policyChange("command_off", "off"),
        );
        expect(preview).toMatchObject({
          actorId: ACTOR,
          current: "notify",
          policy: "off",
          policyRevision: 0,
        });
        const confirmed = yield* confirmUpkeep(services, ACTOR, {
          ...policyChange("command_off", "off"),
          inputDigest: preview.inputDigest,
          proof: preview.proof,
        });
        expect(confirmed).toMatchObject({
          actorId: ACTOR,
          delivery: "new",
          policy: "off",
          policyRevision: 1,
          receipt: { method: "connection.upkeep.confirm" },
        });
        expect(yield* codexUpkeep(services)).toEqual({
          approved: { launchable: "yes", version: "0.160.0" },
          available: found("0.164.0")[CODEX],
          policy: "off",
        });
        expect(
          yield* confirmUpkeep(services, ACTOR, {
            ...policyChange("command_off", "off"),
            inputDigest: preview.inputDigest,
            proof: preview.proof,
          }),
        ).toEqual({ ...confirmed, delivery: "duplicate" });
      }).pipe(Effect.scoped),
  );

  it.effect("reports the auto policy and keeps proposing the update", () =>
    Effect.gen(function* () {
      const { services } = yield* approvedServices(found("0.164.0"));
      const preview = yield* previewUpkeep(
        services,
        ACTOR,
        policyChange("command_auto", "auto"),
      );
      yield* confirmUpkeep(services, ACTOR, {
        ...policyChange("command_auto", "auto"),
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      });
      expect(yield* codexUpkeep(services)).toMatchObject({
        policy: "auto",
        proposal: { kind: "update-available" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a confirmation after another change took the policy revision",
    () =>
      Effect.gen(function* () {
        const { services } = yield* approvedServices();
        const first = yield* previewUpkeep(
          services,
          ACTOR,
          policyChange("command_first", "off"),
        );
        const second = yield* previewUpkeep(
          services,
          ACTOR,
          policyChange("command_second", "off"),
        );
        yield* confirmUpkeep(services, ACTOR, {
          ...policyChange("command_first", "off"),
          inputDigest: first.inputDigest,
          proof: first.proof,
        });
        expect(
          yield* refusalCode(
            confirmUpkeep(services, ACTOR, {
              ...policyChange("command_second", "off"),
              inputDigest: second.inputDigest,
              proof: second.proof,
            }),
          ),
        ).toBe("storage_conflict");
        expect((yield* codexUpkeep(services))?.policy).toBe("off");
      }).pipe(Effect.scoped),
  );

  it.effect("refuses a proof for another command, digest or actor", () =>
    Effect.gen(function* () {
      const { services } = yield* approvedServices();
      const preview = yield* previewUpkeep(
        services,
        ACTOR,
        policyChange("command_bound", "off"),
      );
      const confirmation = {
        ...policyChange("command_bound", "off"),
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      };
      const codes = yield* Effect.forEach(
        [
          ["actor_other", confirmation],
          [ACTOR, { ...confirmation, commandId: "command_other" }],
          [ACTOR, { ...confirmation, inputDigest: `sha256:${"0".repeat(64)}` }],
          [ACTOR, { ...confirmation, proof: "wrong-proof" }],
        ] as const,
        ([actor, change]) =>
          refusalCode(confirmUpkeep(services, actor, change)),
      );
      expect(codes).toEqual(
        Array.from({ length: 4 }, () => "storage_conflict"),
      );
      expect((yield* codexUpkeep(services))?.policy).toBe("notify");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the policy through a new approval", () =>
    Effect.gen(function* () {
      const { fakes, services } = yield* approvedServices();
      const preview = yield* previewUpkeep(
        services,
        ACTOR,
        policyChange("command_off", "off"),
      );
      yield* confirmUpkeep(services, ACTOR, {
        ...policyChange("command_off", "off"),
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      });
      yield* writeFake(fakes, "codex", {
        state: "signed-in",
        version: "codex-cli 0.161.0",
      });
      const update = yield* previewSystemConnections(services, ACTOR, {
        commandId: "command_update",
      });
      yield* confirmSystemConnections(services, ACTOR, update);
      expect(yield* codexUpkeep(services)).toMatchObject({
        approved: { launchable: "yes", version: "0.161.0" },
        policy: "off",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("has no policy to change until the CLI is approved", () =>
    Effect.gen(function* () {
      const services: UpkeepServices = yield* openSetup(
        yield* signedIn("signed-in"),
      );
      expect(
        yield* refusalCode(
          previewUpkeep(services, ACTOR, policyChange("command_off", "off")),
        ),
      ).toBe("resource_not_found");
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
