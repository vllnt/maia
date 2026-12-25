import { it } from "@effect/vitest";
import type { ConnectionExecutor } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { ACTOR, openSetup, signedIn } from "../testing/setup-services.js";
import { writeFake } from "../testing/vendor-fakes.js";

import { confirmSystemConnections, previewSystemConnections } from "./setup.js";
import {
  approvedServices,
  CODEX,
  codexUpkeep,
  found,
  refusalCode,
} from "./testing/upkeep-fixture.js";
import { confirmUpkeep, previewUpkeep, type UpkeepServices } from "./upkeep.js";

const policyChange = (
  commandId: string,
  policy: "auto" | "notify" | "off",
  executor: ConnectionExecutor = CODEX,
) => ({ commandId, executor, policy });

describe("harness upkeep", () => {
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
});
