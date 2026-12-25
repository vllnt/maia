import type { ConnectionExecutor } from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import { ACTOR, openSetup, signedIn } from "../../testing/setup-services.js";
import { writeFake } from "../../testing/vendor-fakes.js";
import type {
  Availability,
  UpdateAvailability,
} from "../availability/index.js";
import {
  confirmSystemConnections,
  detectSystemConnections,
  previewSystemConnections,
  type SystemSetupServices,
} from "../setup.js";

export const CODEX = "codex-cli" satisfies ConnectionExecutor;

export const found = (version: string): Availability => ({
  [CODEX]: {
    checkedAt: "2026-10-23T00:00:00.000Z",
    source: "npm-registry",
    version,
  },
});

export const registryAnswering = (
  answer: Availability,
): UpdateAvailability => ({
  cached: Effect.succeed(answer),
  refresh: Effect.succeed(answer),
});

/** Setup approved both fake CLIs, as `maia setup` leaves a Node. */
export const approvedServices = (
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

export const codexUpkeep = (services: SystemSetupServices) =>
  Effect.map(
    detectSystemConnections(services, { upkeep: true }),
    (detected) => {
      const [, codex] = detected.executors;
      return codex.upkeep;
    },
  );

export const refusalCode = <TValue>(
  effect: Effect.Effect<TValue, NodeRuntimeError>,
) => Effect.map(Effect.flip(effect), (error) => error.code);
