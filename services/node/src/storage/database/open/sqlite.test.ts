import { access } from "node:fs/promises";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { NodeDatabase } from "../index.js";
import { makePaths } from "../testing/database-fixture.js";

describe("NodeDatabase", () => {
  it("preloads the built-in SQLite runtime without creating profile state", async () => {
    const paths = await makePaths();
    await Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* NodeDatabase;
        yield* Effect.all([database.preload, database.preload], {
          concurrency: 2,
          discard: true,
        });
      }).pipe(Effect.provide(NodeDatabase.layer)),
    );
    await expect(access(paths.databasePath)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
