import { describe, expect, it } from "@effect/vitest";
import { ByteSize, Effect, FileSystem, Option } from "effect";

import { trustedProxyEntry } from "./proxy.js";

const SELF = process.geteuid?.() ?? 1000;
const OTHER = SELF + 1;
const ENTRY = "/opt/maia/bin/maia-model-proxy.mjs";

type Entry = {
  readonly mode: number;
  /** Absent when the platform reports no owner. */
  readonly owner?: number;
  readonly type: FileSystem.File.Type;
};

const infoOf = ({ mode, owner, type }: Entry): FileSystem.File.Info => ({
  atime: Option.none(),
  birthtime: Option.none(),
  blksize: Option.none(),
  blocks: Option.none(),
  dev: 1n,
  gid: Option.none(),
  ino: Option.none(),
  mode,
  mtime: Option.none(),
  nlink: Option.none(),
  rdev: Option.none(),
  size: ByteSize.bytes(0),
  type,
  uid: owner === undefined ? Option.none() : Option.some(owner),
});

/** Root's folder that no one else can change: every path the host does not name. */
const ROOT_FOLDER: Entry = { mode: 0o755, owner: 0, type: "Directory" };
const OWN_FILE: Entry = { mode: 0o644, owner: SELF, type: "File" };

type Host = {
  /** The canonical path of `entry`; the entry itself when absent. */
  readonly canonical?: string;
  /** What each path the check reads holds; any other path is `ROOT_FOLDER`. */
  readonly entries: Readonly<Record<string, Entry>>;
  readonly entry?: string;
};

/** Checks the proxy file on a host that holds `entries`, answering "trusted" or the refusal's code. */
const check = ({ canonical, entries, entry = ENTRY }: Host) => {
  const look = (path: string) =>
    Effect.succeed(infoOf(entries[path] ?? ROOT_FOLDER));
  return trustedProxyEntry(entry).pipe(
    Effect.provide(
      FileSystem.layerNoop({
        lstat: look,
        realPath: (path) => Effect.succeed(canonical ?? path),
        stat: (path) =>
          look(path === entry && canonical !== undefined ? canonical : path),
      }),
    ),
    Effect.match({
      onFailure: ({ code }) => code,
      onSuccess: () => "trusted",
    }),
  );
};

describe.skipIf(process.platform === "win32")(
  "the model proxy's trust check",
  () => {
    it.effect("trusts its owner's file below root's sticky folder", () =>
      Effect.gen(function* () {
        expect(
          yield* check({
            entries: {
              "/opt": { mode: 0o1777, owner: 0, type: "Directory" },
              [ENTRY]: OWN_FILE,
            },
          }),
        ).toBe("trusted");
      }),
    );

    it.effect("refuses a file others can write, sticky bit or not", () =>
      Effect.gen(function* () {
        const sticky: Entry = { mode: 0o1666, owner: 0, type: "File" };
        expect(yield* check({ entries: { [ENTRY]: sticky } })).toBe(
          "configuration_invalid",
        );
      }),
    );

    it.effect("refuses a file or folder whose owner it cannot read", () =>
      Effect.gen(function* () {
        const results = [
          yield* check({ entries: { [ENTRY]: { mode: 0o644, type: "File" } } }),
          yield* check({
            entries: {
              "/opt/maia": { mode: 0o755, type: "Directory" },
              [ENTRY]: OWN_FILE,
            },
          }),
        ];
        expect(results).toEqual([
          "configuration_invalid",
          "configuration_invalid",
        ]);
      }),
    );

    it.effect("refuses a sticky folder root does not own", () =>
      Effect.gen(function* () {
        const folder: Entry = { mode: 0o1777, owner: SELF, type: "Directory" };
        expect(
          yield* check({ entries: { "/opt": folder, [ENTRY]: OWN_FILE } }),
        ).toBe("configuration_invalid");
      }),
    );

    it.effect(
      "refuses a path through another user's link to a trusted folder",
      () =>
        Effect.gen(function* () {
          const entry = "/tmp/linked/maia-model-proxy.mjs";
          expect(
            yield* check({
              canonical: ENTRY,
              entries: {
                "/tmp": { mode: 0o1777, owner: 0, type: "Directory" },
                "/tmp/linked": {
                  mode: 0o777,
                  owner: OTHER,
                  type: "SymbolicLink",
                },
                [ENTRY]: OWN_FILE,
                [entry]: OWN_FILE,
              },
              entry,
            }),
          ).toBe("configuration_invalid");
        }),
    );
  },
);
