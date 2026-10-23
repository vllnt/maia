import { layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import { platformLayer } from "../../testing/release-fixture.js";

import { FreeSpace, freeSpaceLayer } from "./free-space.js";

layer(platformLayer)("maia-node free space", (it) => {
  it.effect("reads the bytes the user can still write on a real folder", () =>
    Effect.gen(function* () {
      const directory = yield* FileSystem.FileSystem.use((fileSystem) =>
        fileSystem.makeTempDirectoryScoped({ prefix: "maia-space-" }),
      );

      const free = yield* FreeSpace.use((space) =>
        space.available(directory),
      ).pipe(Effect.provide(freeSpaceLayer));

      expect(Number.isSafeInteger(free)).toBe(true);
      expect(free).toBeGreaterThan(0);
    }),
  );

  it.effect("fails with a release_failed error for a missing path", () =>
    Effect.gen(function* () {
      const error = yield* FreeSpace.use((space) =>
        space.available("/maia-no-such-folder/x"),
      ).pipe(Effect.provide(freeSpaceLayer), Effect.flip);

      expect(error).toMatchObject({ code: "release_failed" });
    }),
  );
});
