import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Option } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { sleep, times, whilst } from "../../testing/timing.ts";

import {
  readState,
  readStateSync,
  type ServingState,
  statePath,
  writeState,
} from "./state.ts";

const blue: ServingState = {
  color: "blue",
  previous: "",
  release: "/releases/one",
  version: "1.0.0",
};

const green: ServingState = {
  color: "green",
  previous: "/releases/one",
  release: "/releases/two",
  version: "2.0.0",
};

describe("the serving state", () => {
  let root = "";
  let path = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "maia-web-state-"));
    path = statePath(root);
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it("reads none while nothing ever swapped in", async () => {
    expect(readStateSync(path)).toBeUndefined();
    expect(Option.isNone(await Effect.runPromise(readState(path)))).toBe(true);
  });

  it("writes a state that both readers give back", async () => {
    await Effect.runPromise(writeState(path, blue));
    expect(readStateSync(path)).toStrictEqual(blue);
    expect(await Effect.runPromise(readState(path))).toStrictEqual(
      Option.some(blue),
    );
  });

  it("keeps the file private and leaves no temporary file behind", async () => {
    await Effect.runPromise(writeState(path, blue));
    await Effect.runPromise(writeState(path, green));
    const info = await stat(path);
    expect(info.mode % 0o1000).toBe(0o600);
    expect(await readdir(root)).toStrictEqual(["upstream.json"]);
  });

  it("fails the swap's read on a file of the wrong shape, and reads none for the proxy", async () => {
    await writeFile(path, '{"color":"red"}');
    expect(readStateSync(path)).toBeUndefined();
    const outcome = await Effect.runPromise(
      Effect.flip(readState(path)).pipe(Effect.map((error) => error._tag)),
    );
    expect(outcome).toBe("StateError");
  });

  it("never shows a reader a part of a state while the writer replaces it", async () => {
    await Effect.runPromise(writeState(path, blue));
    let torn = 0;
    let writing = true;
    const writer = times(400, (round) =>
      Effect.runPromise(writeState(path, round % 2 === 0 ? green : blue)),
    ).then(() => {
      writing = false;
    });
    await whilst(
      () => writing,
      async () => {
        if (readStateSync(path) === undefined) torn += 1;
        await sleep(0);
      },
    );
    await writer;
    expect(torn).toBe(0);
  });
});
