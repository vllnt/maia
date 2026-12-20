import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { LATEST_SCHEMA_VERSION } from "../../storage/schema/index.js";
import { migratedTo, scopedDirectory } from "../../testing/database-files.js";
import {
  olderSchema,
  prepareProfile,
  run,
  VERSION,
} from "../../testing/state-check-cli.js";

layer(NodeFileSystem.layer)("maia-node state check", (it) => {
  it.effect("prints a readable line per profile without --json", () =>
    Effect.gen(function* () {
      const root = yield* scopedDirectory;
      yield* prepareProfile(root, migratedTo(olderSchema));

      const result = yield* run(root, ["state", "check"]);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(
        `Maia Node ${VERSION} reads schema ${String(LATEST_SCHEMA_VERSION)}.\n` +
          `default: migrates (schema ${String(olderSchema)}), readable after a migration, which this build applies on start\n`,
      );
    }),
  );
});
