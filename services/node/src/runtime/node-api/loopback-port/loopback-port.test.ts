import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Logger, Option } from "effect";
import { describe, expect } from "vitest";

import { makeLoopbackPortStore, parseLoopbackPort } from "./loopback-port.js";

const OWNER_ONLY = 0o077;

/** A store over a real state folder that the test removes. */
const withStore = <TValue, TError>(
  use: (input: {
    readonly directory: string;
    readonly fileSystem: FileSystem.FileSystem;
    readonly store: Effect.Success<ReturnType<typeof makeLoopbackPortStore>>;
  }) => Effect.Effect<TValue, TError, FileSystem.FileSystem>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "maia-loopback-port-",
      });
      const store = yield* makeLoopbackPortStore(directory);
      return yield* use({ directory, fileSystem, store });
    }),
  ).pipe(Effect.provide(NodeFileSystem.layer));

describe("parseLoopbackPort", () => {
  it.each(["1024", "8080", "65535", " 4321\n"])("accepts %j", (text) => {
    expect(Option.isSome(parseLoopbackPort(text))).toBe(true);
  });

  it.each([
    "",
    "0",
    "80",
    "1023",
    "65536",
    "100000",
    "-4321",
    "43.21",
    "04321",
    "1e4",
    "0x1f90",
    "port",
    "4321 4322",
  ])("treats %j as no port", (text) => {
    expect(Option.isNone(parseLoopbackPort(text))).toBe(true);
  });
});

it.effect("has no port before the first write", () =>
  withStore(({ store }) =>
    Effect.gen(function* () {
      expect(Option.isNone(yield* store.read)).toBe(true);
    }),
  ),
);

it.effect("keeps the port of one state folder out of another's", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const first = yield* makeLoopbackPortStore(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "maia-port-a-" }),
      );
      const second = yield* makeLoopbackPortStore(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "maia-port-b-" }),
      );
      yield* first.write(43_210);
      expect(Option.isNone(yield* second.read)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("reads back the port it stored and replaces it by the next one", () =>
  withStore(({ directory, fileSystem, store }) =>
    Effect.gen(function* () {
      yield* store.write(43_210);
      expect(yield* store.read).toEqual(Option.some(43_210));
      yield* store.write(43_211);
      expect(yield* store.read).toEqual(Option.some(43_211));
      expect(yield* fileSystem.readDirectory(directory)).toEqual([
        "loopback-port",
      ]);
    }),
  ),
);

it.effect.skipIf(process.platform === "win32")(
  "stores the port in a file only its owner can use",
  () =>
    withStore(({ directory, fileSystem, store }) =>
      Effect.gen(function* () {
        yield* store.write(43_210);
        const info = yield* fileSystem.stat(join(directory, "loopback-port"));
        expect(info.mode & OWNER_ONLY).toBe(0);
        expect(info.mode & 0o600).toBe(0o600);
      }),
    ),
);

it.effect.skipIf(process.platform === "win32")(
  "does not read a file that group or others can read, and writes it owner-only over it",
  () =>
    withStore(({ directory, fileSystem, store }) =>
      Effect.gen(function* () {
        const path = join(directory, "loopback-port");
        yield* fileSystem.writeFileString(path, "43210\n");
        yield* fileSystem.chmod(path, 0o644);
        expect(Option.isNone(yield* store.read)).toBe(true);
        yield* store.write(43_210);
        expect(yield* store.read).toEqual(Option.some(43_210));
        expect((yield* fileSystem.stat(path)).mode & OWNER_ONLY).toBe(0);
      }),
    ),
);

it.effect.each(["not a port\n", "80\n", "70000\n", "", "43210 43211\n"])(
  "does not read %j and writes over it",
  (content) =>
    withStore(({ directory, fileSystem, store }) =>
      Effect.gen(function* () {
        yield* fileSystem.writeFileString(
          join(directory, "loopback-port"),
          content,
          { mode: 0o600 },
        );
        expect(Option.isNone(yield* store.read)).toBe(true);
        yield* store.write(43_210);
        expect(yield* store.read).toEqual(Option.some(43_210));
      }),
    ),
);

it.effect(
  "does not read a folder in the file's place and never fails the Node",
  () =>
    withStore(({ directory, fileSystem, store }) =>
      Effect.gen(function* () {
        yield* fileSystem.makeDirectory(join(directory, "loopback-port"));
        expect(Option.isNone(yield* store.read)).toBe(true);
        yield* store.write(43_210);
        expect(Option.isNone(yield* store.read)).toBe(true);
      }),
    ),
);

it.effect("writes one warning and no error when the folder is missing", () =>
  withStore(({ directory }) =>
    Effect.gen(function* () {
      const store = yield* makeLoopbackPortStore(join(directory, "missing"));
      const messages: string[] = [];
      const logger = Logger.make(({ message }) => {
        messages.push(String([message].flat()[0]));
      });
      yield* store.write(43_210).pipe(Effect.provide(Logger.layer([logger])));
      expect(messages).toEqual(["maia.node.loopback_port_not_stored"]);
      expect(Option.isNone(yield* store.read)).toBe(true);
    }),
  ),
);
