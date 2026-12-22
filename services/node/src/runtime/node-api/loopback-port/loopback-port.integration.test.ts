import { createServer } from "node:net";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Logger, Option, type Scope } from "effect";
import { expect } from "vitest";

import { input, withServer } from "../testing/server-fixture.js";

import { makeLoopbackPortStore } from "./loopback-port.js";

const OWNER_ONLY = 0o077;
const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1:(\d+)$/u;

type LoggedLine = { readonly level: string; readonly name: string };

const portOf = (origin: string): number =>
  Number(LOOPBACK_ORIGIN.exec(origin)?.[1]);

/** A real state folder, its store and the file the store keeps, removed with the test. */
const withState = <TValue, TError>(
  use: (state: {
    readonly directory: string;
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: string;
    readonly store: Effect.Success<ReturnType<typeof makeLoopbackPortStore>>;
  }) => Effect.Effect<TValue, TError, Scope.Scope>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "maia-loopback-origin-",
      });
      const store = yield* makeLoopbackPortStore(directory);
      return yield* use({
        directory,
        fileSystem,
        path: join(directory, "loopback-port"),
        store,
      });
    }),
  ).pipe(Effect.provide(NodeFileSystem.layer));

/** Starts a Node API server on the store, stops it and gives the origin it served on and the lines it logged. */
const startOnce = (
  store: Effect.Success<ReturnType<typeof makeLoopbackPortStore>>,
) => {
  const lines: LoggedLine[] = [];
  const logger = Logger.make(({ logLevel, message }) => {
    lines.push({
      level: logLevel,
      name: String([message].flat()[0]),
    });
  });
  return withServer((origin) => Effect.succeed(origin), {
    ...input(),
    loopbackPort: store,
  }).pipe(
    Effect.provide(Logger.layer([logger])),
    Effect.map((origin) => ({ lines, origin })),
  );
};

const warnings = (lines: readonly LoggedLine[]): readonly string[] =>
  lines.filter(({ level }) => level === "Warn").map(({ name }) => name);

/** A listener on the loopback host that holds one port until the test ends. */
const holdPort = Effect.acquireRelease(
  Effect.callback<{ readonly close: () => void; readonly port: number }, Error>(
    (resume) => {
      const server = createServer();
      server.once("error", (error) => {
        resume(Effect.fail(error));
      });
      server.listen({ host: "127.0.0.1", port: 0 }, () => {
        const address = server.address();
        resume(
          typeof address === "object" && address !== null
            ? Effect.succeed({
                close: () => {
                  server.close();
                },
                port: address.port,
              })
            : Effect.fail(new Error("The held listener has no TCP port.")),
        );
      });
    },
  ),
  ({ close }) =>
    Effect.sync(() => {
      close();
    }),
);

it.live(
  "serves on the same loopback port when it starts again on the same state",
  () =>
    withState(({ store }) =>
      Effect.gen(function* () {
        const first = yield* startOnce(store);
        const second = yield* startOnce(store);
        expect(first.origin).toMatch(LOOPBACK_ORIGIN);
        expect(second.origin).toBe(first.origin);
        expect(warnings(first.lines)).toEqual([]);
        expect(warnings(second.lines)).toEqual([]);
        expect(yield* store.read).toEqual(Option.some(portOf(first.origin)));
      }),
    ),
);

it.live(
  "starts on another port, warns once and stores the new port when the stored port is held",
  () =>
    withState(({ store }) =>
      Effect.gen(function* () {
        const held = yield* holdPort;
        yield* store.write(held.port);
        const started = yield* startOnce(store);
        const port = portOf(started.origin);
        expect(started.origin).toMatch(LOOPBACK_ORIGIN);
        expect(port).not.toBe(held.port);
        expect(warnings(started.lines)).toEqual(["maia.node.origin_changed"]);
        expect(yield* store.read).toEqual(Option.some(port));
        const next = yield* startOnce(store);
        expect(next.origin).toBe(started.origin);
        expect(warnings(next.lines)).toEqual([]);
      }),
    ),
);

it.live("takes a free port and stores it on a first start", () =>
  withState(({ store }) =>
    Effect.gen(function* () {
      expect(Option.isNone(yield* store.read)).toBe(true);
      const started = yield* startOnce(store);
      expect(started.origin).toMatch(LOOPBACK_ORIGIN);
      expect(warnings(started.lines)).toEqual([]);
      expect(yield* store.read).toEqual(Option.some(portOf(started.origin)));
    }),
  ),
);

it.live.each(["not a port\n", "80\n", "1023\n", "70000\n", "-4321\n", ""])(
  "takes a free port and stores it over the stored value %j",
  (content) =>
    withState(({ fileSystem, path, store }) =>
      Effect.gen(function* () {
        yield* fileSystem.writeFileString(path, content, { mode: 0o600 });
        const started = yield* startOnce(store);
        expect(started.origin).toMatch(LOOPBACK_ORIGIN);
        expect(warnings(started.lines)).toEqual([]);
        expect(yield* store.read).toEqual(Option.some(portOf(started.origin)));
      }),
    ),
);

it.live.skipIf(process.platform === "win32")(
  "keeps the port in a file only its owner can use",
  () =>
    withState(({ fileSystem, path, store }) =>
      Effect.gen(function* () {
        yield* startOnce(store);
        const info = yield* fileSystem.stat(path);
        expect(info.mode & OWNER_ONLY).toBe(0);
        expect(info.mode & 0o600).toBe(0o600);
      }),
    ),
);
