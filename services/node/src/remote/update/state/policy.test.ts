import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { platformLayer } from "../../testing/host.js";

import { policyPathOf, readPolicy, writePolicy } from "./policy.js";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-policy-"));
});

afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const file = (): string => join(directory, "update-policy");
const read = () => readPolicy(file()).pipe(Effect.provide(platformLayer));
const write = (text: string) => Effect.promise(() => writeFile(file(), text));

describe("update policy file", () => {
  it.effect("sits beside the update state", () =>
    Effect.sync(() => {
      expect(policyPathOf(join(directory, "update-state.json"))).toBe(file());
    }),
  );

  it.effect("reads no file as automatic", () =>
    Effect.gen(function* () {
      expect(yield* read()).toEqual({ policy: "automatic" });
    }),
  );

  it.effect.each([
    { policy: "automatic", text: "automatic" },
    { policy: "notify", text: "notify" },
    { policy: "manual", text: "manual" },
    { policy: "notify", text: "  notify\n" },
  ])("reads $policy from the text '$text'", ({ policy, text }) =>
    Effect.gen(function* () {
      yield* write(text);
      expect(yield* read()).toEqual({ policy });
    }),
  );

  it.effect.each([
    { name: "an unknown word", text: "sometimes" },
    { name: "a word in another case", text: "Notify" },
    { name: "two words", text: "automatic notify" },
    { name: "two lines", text: "notify\nmanual" },
    { name: "an empty file", text: "" },
    { name: "a policy with trailing text", text: "manual # for now" },
  ])("reads $name as manual and unreadable", ({ text }) =>
    Effect.gen(function* () {
      yield* write(text);
      expect(yield* read()).toEqual({ policy: "manual", unreadable: true });
    }),
  );

  it.effect("reads a file it cannot open as manual and unreadable", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => mkdir(file()));
      expect(yield* read()).toEqual({ policy: "manual", unreadable: true });
    }),
  );

  it.effect("writes for its owner alone and leaves no temporary file", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => process.umask(0)),
      () =>
        Effect.gen(function* () {
          yield* writePolicy(file(), "notify").pipe(
            Effect.provide(platformLayer),
          );
          expect(yield* Effect.promise(() => readFile(file(), "utf8"))).toBe(
            "notify",
          );
          const info = yield* Effect.promise(() => stat(file()));
          expect(info.mode & 0o777).toBe(0o600);
          expect(yield* Effect.promise(() => readdir(directory))).toEqual([
            "update-policy",
          ]);
          expect(yield* read()).toEqual({ policy: "notify" });
        }),
      (previous) => Effect.sync(() => process.umask(previous)),
    ),
  );

  it.effect(
    "removes its temporary file after a failed write, so the next write succeeds (SEC-18b)",
    () =>
      Effect.gen(function* () {
        yield* Effect.promise(() => mkdir(file()));
        const failed = yield* writePolicy(file(), "notify").pipe(
          Effect.provide(platformLayer),
          Effect.flip,
        );
        expect(failed.message).toContain("could not be written");
        expect(yield* Effect.promise(() => readdir(directory))).toEqual([
          "update-policy",
        ]);
        yield* Effect.promise(() => rm(file(), { recursive: true }));
        yield* writePolicy(file(), "notify").pipe(
          Effect.provide(platformLayer),
        );
        expect(yield* read()).toEqual({ policy: "notify" });
        expect(yield* Effect.promise(() => readdir(directory))).toEqual([
          "update-policy",
        ]);
      }),
  );

  it.effect("replaces a policy that is already there", () =>
    Effect.gen(function* () {
      yield* write("manual");
      yield* writePolicy(file(), "automatic").pipe(
        Effect.provide(platformLayer),
      );
      expect(yield* read()).toEqual({ policy: "automatic" });
    }),
  );

  it.effect("fails without naming a path when it cannot write", () =>
    Effect.gen(function* () {
      yield* write("blocks the folder");
      const error = yield* writePolicy(
        join(file(), "update-policy"),
        "manual",
      ).pipe(Effect.provide(platformLayer), Effect.flip);
      expect(error.code).toBe("step_failed");
      expect(error.message).toBe("The update policy could not be written.");
      expect(error.message).not.toContain(directory);
    }),
  );
});
