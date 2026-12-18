import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { connectNodeApi } from "@maiaos/sdk/node";
import {
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Metric,
  Schema,
} from "effect";
import { constVoid } from "effect/Function";
import { describe, expect, it } from "vitest";

import * as packageEntry from "../index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { call } from "../testing/restart-session.js";
import { isTestFile } from "../testing/source-tree.js";

import { runDesktopNode } from "./run-desktop-node.js";

/**
 * The process manager a test hands to `runDesktopNodeWithExecutors` is a
 * switch that test code alone can reach. The shipped entry, the package's
 * exports and the executable's own sources reach neither the test entry nor
 * its key.
 */

const SWITCH_NAME = "maia.node.test-process-resources";
const TEST_ENTRY = "runDesktopNodeWithExecutors";
const READY = '"maia.node-api.ready"';

const packageFile = (relative: string): string =>
  fileURLToPath(new URL(relative, import.meta.url));

const packageManifest = Schema.Struct({
  exports: Schema.optional(Schema.Unknown),
  files: Schema.Array(Schema.String),
  main: Schema.optional(Schema.String),
});

/** A package file's text. */
const textOf = (relative: string) =>
  Effect.flatMap(FileSystem.FileSystem, (filesystem) =>
    filesystem.readFileString(packageFile(relative)),
  );

/** The source files of a folder that a person ships: tests excluded. */
const shippedSources = (relative: string) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const directory = packageFile(relative);
    const names = yield* filesystem.readDirectory(directory, {
      recursive: true,
    });
    return yield* Effect.forEach(
      names.filter((name) => name.endsWith(".ts") && !isTestFile(name)),
      (name) =>
        Effect.map(
          filesystem.readFileString(`${directory}/${name}`),
          (text) => ({
            name,
            text,
          }),
        ),
    );
  });

const readsFiles = <TValue, TError>(
  program: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
) => Effect.runPromise(program.pipe(Effect.provide(NodeFileSystem.layer)));

/** Options that carry a failing layer under every look-alike of the switch's key. */
const lookalikeOptions = () => {
  const lookalike = Layer.effectDiscard(
    Effect.fail(
      makeNodeRuntimeError(
        "deadline_exceeded",
        "The look-alike layer was used.",
      ),
    ),
  );
  return {
    [SWITCH_NAME]: lookalike,
    [Symbol(SWITCH_NAME)]: lookalike,
    [Symbol.for(SWITCH_NAME)]: lookalike,
  };
};

describe("the test switch for a Node's process manager", () => {
  it("is exposed by neither the package entry nor the package's exports", async () => {
    const entrySource = await readsFiles(textOf("../index.ts"));
    const manifest = Schema.decodeUnknownSync(packageManifest)(
      JSON.parse(await readsFiles(textOf("../../package.json"))),
    );
    expect({
      entryNamesTheKey: entrySource.includes("test-process-resources"),
      entryNamesTheTestEntry: entrySource.includes(TEST_ENTRY),
      exportedKeys: Object.keys(packageEntry).filter((key) =>
        /test|WithExecutors/iu.test(key),
      ),
      exportsMap: manifest.exports,
      main: manifest.main,
      shippedFiles: manifest.files.filter((file) =>
        /src|testing|application/u.test(file),
      ),
    }).toEqual({
      entryNamesTheKey: false,
      entryNamesTheTestEntry: false,
      exportedKeys: [],
      exportsMap: undefined,
      main: undefined,
      shippedFiles: [],
    });
  });

  it("is imported by nothing the executable runs: no source under bin or command-line reaches the test entry or its helpers", async () => {
    const sources = await readsFiles(
      Effect.map(
        Effect.all([
          shippedSources("../bin"),
          shippedSources("../command-line"),
        ]),
        (groups) => groups.flat(),
      ),
    );
    expect(sources.length).toBeGreaterThan(0);
    expect(
      sources
        .filter(({ text }) =>
          [TEST_ENTRY, "test-process-resources", "/testing/"].some((needle) =>
            text.includes(needle),
          ),
        )
        .map(({ name }) => name),
    ).toEqual([]);
  });

  it("is not reached by options that carry a layer under a look-alike key: the shipped entry still starts on its own layer", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const filesystem = yield* FileSystem.FileSystem;
        const root = yield* filesystem.makeTempDirectoryScoped({
          prefix: "m-rt-",
        });
        const ready = yield* Deferred.make<true>();
        const output = { text: "" };
        const node = yield* Effect.acquireRelease(
          runDesktopNode({
            ...lookalikeOptions(),
            io: {
              stderr: constVoid,
              stdout: (text: string) => {
                output.text += text;
                if (output.text.includes(READY))
                  Deferred.doneUnsafe(ready, Effect.succeed(true));
              },
            },
            profile: "default",
            runtimeRootOverride: root,
            version: "0.0.0-reach-test",
          }).pipe(Effect.forkChild),
          Fiber.interrupt,
        );
        yield* Deferred.await(ready).pipe(
          Effect.raceFirst(
            Fiber.join(node).pipe(
              Effect.andThen(
                Effect.fail(
                  new Error(
                    "The Node ended before readiness: it used the look-alike layer.",
                  ),
                ),
              ),
            ),
          ),
        );
        const connection = yield* call((signal) =>
          connectNodeApi({ runtimeRootOverride: root, signal }),
        );
        expect(connection.status).toMatchObject({
          lifecycle: "ready",
          processResources: { capability: { mode: "unavailable" } },
        });
      }).pipe(
        Effect.timeout("12 seconds"),
        Effect.scoped,
        Effect.provide(NodeFileSystem.layer),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    );
  }, 15_000);
});
