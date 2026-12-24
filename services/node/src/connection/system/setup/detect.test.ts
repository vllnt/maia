import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { connectionDetectResultSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, vi } from "vitest";

import { openSetup, signedIn } from "../../testing/setup-services.js";

import { detectSystemConnections } from "./detect.js";

// A hang guard: each test runs fake vendor CLIs as real processes and opens
// SQLite; 1.2-2.4 s at load 12-15 on 12 CPUs, past 5 s at load 30.
vi.setConfig({ testTimeout: 15_000 });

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
