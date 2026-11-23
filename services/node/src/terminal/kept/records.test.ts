import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Option } from "effect";
import { expect } from "vitest";

import { keptTerminalAdoption } from "../../testing/kept-terminal.js";

import { type KeptTerminalRecord, makeKeptTerminalRecords } from "./records.js";

const OWNER_ONLY = 0o077;

const recordFor = (terminalId: string): KeptTerminalRecord => ({
  adoption: keptTerminalAdoption,
  request: {
    arguments_: ["-l"],
    environment: { ["HOME"]: "/home/maia", ["TERM"]: "xterm-256color" },
    executable: "/bin/bash",
    interactiveTerminal: {
      columns: 80,
      generation: 1,
      nativeOperationSequence: 1,
      rows: 24,
      terminalId,
    },
    limits: {
      maximumCpuTimeMilliseconds: 60_000,
      maximumMemoryBytes: 512 * 1024 * 1024,
      maximumProcessCount: 8,
      maximumWallTimeMilliseconds: 120_000,
    },
    owner: {
      commandId: "command_kept",
      kind: "interactive-terminal",
      terminalId,
      workspaceId: "workspace_kept",
    },
    repositoryAuthority: {
      gitCommonDevice: "1",
      gitCommonDirectory: "/work/.git",
      gitCommonInode: "2",
      rootDevice: "1",
      rootInode: "3",
      rootPath: "/work",
    },
    standardInput: "pipe",
    streamLimits: {
      maximumDataChunkBytes: 16 * 1024,
      maximumPendingInputBytes: 64 * 1024,
      maximumPendingOutputBytes: 256 * 1024,
    },
    workingDirectory: "/work",
  },
});

/** A records store over a real private folder that the test removes. */
const withRecords = <TValue, TError>(
  use: (input: {
    readonly directory: string;
    readonly fileSystem: FileSystem.FileSystem;
    readonly records: Effect.Success<
      ReturnType<typeof makeKeptTerminalRecords>
    >;
  }) => Effect.Effect<TValue, TError>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "maia-kept-terminals-",
      });
      const directory = join(root, "kept-terminals");
      const records = yield* makeKeptTerminalRecords(directory);
      return yield* use({ directory, fileSystem, records });
    }),
  ).pipe(Effect.provide(NodeFileSystem.layer));

it.effect("stores a record owner-private and reads it back whole", () =>
  withRecords(({ directory, fileSystem, records }) =>
    Effect.gen(function* () {
      const record = recordFor("terminal_kept");
      yield* records.write("terminal_kept", record);
      const file = yield* fileSystem.stat(
        join(directory, "terminal_kept.json"),
      );
      const folder = yield* fileSystem.stat(directory);
      expect({
        file: file.mode & OWNER_ONLY,
        folder: folder.mode & OWNER_ONLY,
        ids: yield* records.ids,
        read: yield* records.read("terminal_kept"),
      }).toEqual({
        file: 0,
        folder: 0,
        ids: ["terminal_kept"],
        read: Option.some(record),
      });
    }),
  ),
);

it.effect("removes a record, and removing none is no error", () =>
  withRecords(({ records }) =>
    Effect.gen(function* () {
      yield* records.write("terminal_kept", recordFor("terminal_kept"));
      yield* records.remove("terminal_kept");
      yield* records.remove("terminal_kept");
      expect({
        ids: yield* records.ids,
        read: yield* records.read("terminal_kept"),
      }).toEqual({ ids: [], read: Option.none() });
    }),
  ),
);

it.effect(
  "never stores over a record, and refuses an id that is no file name",
  () =>
    withRecords(({ records }) =>
      Effect.gen(function* () {
        yield* records.write("terminal_kept", recordFor("terminal_kept"));
        const failures = yield* Effect.all([
          Effect.flip(
            records.write("terminal_kept", recordFor("terminal_kept")),
          ).pipe(Effect.map((error) => error.code)),
          Effect.flip(records.write("../escape", recordFor("../escape"))).pipe(
            Effect.map((error) => error.code),
          ),
        ]);
        expect({
          failures,
          ids: yield* records.ids,
          read: yield* records.read("../escape"),
        }).toEqual({
          failures: ["storage_failed", "storage_failed"],
          ids: ["terminal_kept"],
          read: Option.none(),
        });
      }),
    ),
);

it.effect(
  "reads no record that is shared, malformed or another Terminal's",
  () =>
    withRecords(({ directory, fileSystem, records }) =>
      Effect.gen(function* () {
        yield* records.write("terminal_shared", recordFor("terminal_shared"));
        yield* fileSystem.chmod(join(directory, "terminal_shared.json"), 0o644);
        yield* fileSystem.writeFileString(
          join(directory, "terminal_broken.json"),
          "{",
          { mode: 0o600 },
        );
        yield* records.write("terminal_first", recordFor("terminal_first"));
        yield* fileSystem.copyFile(
          join(directory, "terminal_first.json"),
          join(directory, "terminal_second.json"),
        );
        yield* fileSystem.chmod(join(directory, "terminal_second.json"), 0o600);
        expect({
          broken: yield* records.read("terminal_broken"),
          first: Option.isSome(yield* records.read("terminal_first")),
          second: yield* records.read("terminal_second"),
          shared: yield* records.read("terminal_shared"),
        }).toEqual({
          broken: Option.none(),
          first: true,
          second: Option.none(),
          shared: Option.none(),
        });
      }),
    ),
);

it.effect("lists no Terminal when the folder is absent", () =>
  withRecords(({ records }) =>
    Effect.gen(function* () {
      expect(yield* records.ids).toEqual([]);
    }),
  ),
);
