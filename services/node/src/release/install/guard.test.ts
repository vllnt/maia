import { dirname, join, relative } from "node:path";

import { layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { describe, expect, it } from "vitest";

import { faultyFileSystem } from "../../testing/faulty-file-system.js";
import {
  CANARY_2,
  NIGHTLY_1,
  NIGHTLY_2,
  platformLayer,
} from "../../testing/release-fixture.js";
import { encodeSelection, layoutOf, PROGRAMS } from "../base/index.js";
import { INSTALL_RECORD_FILE } from "../store/index.js";
import {
  listUpdates,
  UPDATE_FORMAT,
  type UpdateRecord,
  writeUpdate,
} from "../store/index.js";

import {
  executorEnvironmentOf,
  guardManagedStart,
  managedInstallsOf,
  updatesSelectingThisNode,
} from "./guard.js";

const PROFILE = "default";

/** A home at `<temporary directory>/<parents>/home`, with `current` naming `selected` when given. */
const homeWith = (selected?: string, parents: readonly string[] = []) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = join(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "maia-guard-" }),
      ...parents,
      "home",
    );
    yield* fileSystem.makeDirectory(root, { mode: 0o700, recursive: true });
    const layout = layoutOf(root);
    if (selected !== undefined) {
      yield* fileSystem.writeFileString(
        layout.pointer,
        encodeSelection({
          current: selected,
          interpreter: process.execPath,
          profile: PROFILE,
        }),
      );
    }
    return layout;
  });

/** Where the Node's bundle sits in a version of the home, as a real install lays it out. */
const bundleOf = (root: string, version: string) =>
  join(root, "versions", version, PROGRAMS["maia-node"]);

/** The bundle and the install record of a version, on disk. */
const installTree = (root: string, version: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const bundle = bundleOf(root, version);
    yield* fileSystem.makeDirectory(dirname(bundle), { recursive: true });
    yield* fileSystem.writeFileString(bundle, "");
    yield* fileSystem.writeFileString(
      join(root, "versions", version, INSTALL_RECORD_FILE),
      "{}\n",
    );
    return bundle;
  });

describe("the installed trees a path sits in", () => {
  it("is the home and version of a managed install, whichever way pnpm lays the package out", () => {
    const linked = join(
      "/home/user/.maia/versions",
      NIGHTLY_2,
      "node_modules/.pnpm/@maiaos+node@file+tarballs+x/node_modules/@maiaos/node/dist/bin/maia-node.mjs",
    );
    expect(managedInstallsOf(linked)).toEqual([
      { root: "/home/user/.maia", version: NIGHTLY_2 },
    ]);
    expect(managedInstallsOf(bundleOf("/home/user/.maia", CANARY_2))).toEqual([
      { root: "/home/user/.maia", version: CANARY_2 },
    ]);
  });

  it("is the home and version for a bundle at any depth of the version directory", () => {
    expect(
      managedInstallsOf(`/home/user/.maia/versions/${CANARY_2}/dist/node.mjs`),
    ).toEqual([{ root: "/home/user/.maia", version: CANARY_2 }]);
  });

  it("lists every directory that looks like a version, innermost first", () => {
    expect(
      managedInstallsOf(
        `/work/versions/${NIGHTLY_1}/app/.maia/versions/${NIGHTLY_2}/dist/node.mjs`,
      ),
    ).toEqual([
      { root: `/work/versions/${NIGHTLY_1}/app/.maia`, version: NIGHTLY_2 },
      { root: "/work", version: NIGHTLY_1 },
    ]);
  });

  it("passes over an earlier directory called versions whose child is not a version", () => {
    expect(
      managedInstallsOf(
        `/work/versions/project/.maia/versions/${CANARY_2}/dist/node.mjs`,
      ),
    ).toEqual([{ root: "/work/versions/project/.maia", version: CANARY_2 }]);
  });

  [
    "/usr/lib/node_modules/@maiaos/node/dist/bin/maia-node.mjs",
    "/work/maia/services/node/dist/bin/maia-node.mjs",
    "/home/user/.maia/versions/1.0.0/node_modules/@maiaos/node/dist/bin/maia-node.mjs",
    "/home/user/.maia/versions/notes/node_modules/x/index.mjs",
    "/home/user/.maia/versions/.staging-1a2b/node_modules/x/index.mjs",
    `/home/user/.maia/versions/${NIGHTLY_1}`,
  ].forEach((path) => {
    it(`is nothing for ${path}`, () => {
      expect(managedInstallsOf(path)).toEqual([]);
    });
  });
});

const guarded = (
  modulePath: string,
  overrides: { readonly profile?: string; readonly running: string },
) =>
  guardManagedStart({
    modulePath,
    profile: overrides.profile ?? PROFILE,
    running: overrides.running,
  });

const start = (
  layout: { readonly root: string },
  version: string,
  overrides: { readonly profile?: string; readonly running?: string } = {},
) =>
  installTree(layout.root, version).pipe(
    Effect.flatMap((modulePath) =>
      guarded(modulePath, {
        running: overrides.running ?? version,
        ...(overrides.profile === undefined
          ? {}
          : { profile: overrides.profile }),
      }),
    ),
  );

layer(platformLayer)("the start-up guard", (it) => {
  it.effect(
    "lets the selected version start for the profile it is bound to",
    () =>
      Effect.gen(function* () {
        const layout = yield* homeWith(NIGHTLY_2);
        yield* start(layout, NIGHTLY_2);
      }),
  );

  it.effect(
    "stops a Node of an installed tree that is not the selected one, whatever the environment says",
    () =>
      Effect.gen(function* () {
        const layout = yield* homeWith(NIGHTLY_2);
        const error = yield* Effect.flip(start(layout, NIGHTLY_1));
        expect(error).toMatchObject({
          code: "release_refused",
          retryable: true,
        });
        expect(error.message).toContain(NIGHTLY_2);
        expect(error.message).toContain("launcher");
      }),
  );

  it.effect("stops a Node whose build is not the tree it runs from", () =>
    Effect.gen(function* () {
      const layout = yield* homeWith(NIGHTLY_2);
      const error = yield* Effect.flip(
        start(layout, NIGHTLY_2, { running: CANARY_2 }),
      );
      expect(error).toMatchObject({ code: "release_refused" });
    }),
  );

  it.effect("stops a Node when nothing is selected", () =>
    Effect.gen(function* () {
      const layout = yield* homeWith();
      const error = yield* Effect.flip(start(layout, NIGHTLY_1));
      expect(error.message).toContain("no version");
    }),
  );

  it.effect("stops on a selection file of an unknown format", () =>
    Effect.gen(function* () {
      const layout = yield* homeWith();
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.writeFileString(
        layout.pointer,
        "maia.release-current/v9\n",
      );
      const error = yield* Effect.flip(start(layout, NIGHTLY_1));
      expect(error.message).toContain("maia.release-current/v9");
    }),
  );

  it.effect("stops a start for a profile the home is not bound to", () =>
    Effect.gen(function* () {
      const layout = yield* homeWith(NIGHTLY_2);
      const error = yield* Effect.flip(
        start(layout, NIGHTLY_2, { profile: "other" }),
      );
      expect(error).toMatchObject({
        code: "release_refused",
        retryable: false,
      });
      expect(error.message).toContain(PROFILE);
      expect(error.message).toContain("other");
    }),
  );

  it.effect(
    "finds its home below an earlier directory named versions, and stops a Node that is not selected",
    () =>
      Effect.gen(function* () {
        const layout = yield* homeWith(NIGHTLY_2, [
          "versions",
          "project",
          ".maia",
        ]);
        const error = yield* Effect.flip(start(layout, NIGHTLY_1));
        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain(NIGHTLY_2);
        yield* start(layout, NIGHTLY_2);
      }),
  );

  it.effect(
    "takes the home that holds the install record when an outer directory also looks like a version",
    () =>
      Effect.gen(function* () {
        const layout = yield* homeWith(NIGHTLY_2, [
          "versions",
          NIGHTLY_1,
          "work",
        ]);
        yield* start(layout, NIGHTLY_2);
        const error = yield* Effect.flip(start(layout, NIGHTLY_1));
        expect(error.message).toContain(NIGHTLY_2);
      }),
  );

  const selections: readonly (readonly [
    string,
    (pointer: string) => Effect.Effect<void, unknown, FileSystem.FileSystem>,
  ])[] = [
    [
      "a selection file",
      (pointer) =>
        FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.writeFileString(
            pointer,
            encodeSelection({
              current: NIGHTLY_1,
              interpreter: process.execPath,
              profile: PROFILE,
            }),
          ),
        ),
    ],
    [
      "a link to nothing",
      (pointer) =>
        FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.symlink(join(dirname(pointer), "nowhere"), pointer),
        ),
    ],
  ];
  selections.forEach(([name, plant]) => {
    it.effect(
      `refuses when a nearer home has ${name} but no install record, and an outer record would take over`,
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const outer = yield* homeWith(NIGHTLY_2);
          yield* installTree(outer.root, NIGHTLY_2);
          const innerRoot = join(outer.root, "versions", NIGHTLY_2, "home");
          yield* fileSystem.makeDirectory(innerRoot, { recursive: true });
          yield* plant(layoutOf(innerRoot).pointer);
          const bundle = bundleOf(innerRoot, NIGHTLY_2);
          yield* fileSystem.makeDirectory(dirname(bundle), { recursive: true });
          yield* fileSystem.writeFileString(bundle, "");

          const error = yield* Effect.flip(
            guarded(bundle, { running: NIGHTLY_2 }),
          );

          expect(error).toMatchObject({ code: "release_refused" });
          expect(error.message).toContain("install record");
        }),
    );
  });

  it.effect(
    "fails when it cannot read a nearer home's selection entry, so an outer record never takes over",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const outer = yield* homeWith(NIGHTLY_2);
        yield* installTree(outer.root, NIGHTLY_2);
        const innerRoot = join(outer.root, "versions", NIGHTLY_2, "home");
        yield* fileSystem.makeDirectory(innerRoot, { recursive: true });
        const pointer = layoutOf(innerRoot).pointer;
        yield* fileSystem.symlink(join(innerRoot, "nowhere"), pointer);
        const bundle = bundleOf(innerRoot, NIGHTLY_2);
        yield* fileSystem.makeDirectory(dirname(bundle), { recursive: true });
        yield* fileSystem.writeFileString(bundle, "");

        const error = yield* Effect.flip(
          guarded(bundle, { running: NIGHTLY_2 }).pipe(
            Effect.provide(
              faultyFileSystem({
                method: "readLink",
                path: /\/versions\/[^/]+\/home\/current$/u,
              }),
            ),
          ),
        );

        expect(error).toMatchObject({ code: "release_failed" });
        expect(error.message).toContain("is a link");
      }),
  );

  it.effect(
    "keeps the installed tree when a package inside it has a directory that looks like a version",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const layout = yield* homeWith(NIGHTLY_2);
        const tree = join(layout.root, "versions", NIGHTLY_2);
        yield* installTree(layout.root, NIGHTLY_2);
        const inner = join(tree, "node_modules", "pkg", "versions", NIGHTLY_1);
        yield* fileSystem.makeDirectory(inner, { recursive: true });
        yield* fileSystem.writeFileString(join(inner, "index.mjs"), "");
        yield* guarded(join(inner, "index.mjs"), { running: NIGHTLY_2 });
      }),
  );

  it.effect(
    "resolves a relative path that climbs out of one version into another",
    () =>
      Effect.gen(function* () {
        const layout = yield* homeWith(NIGHTLY_2);
        yield* installTree(layout.root, NIGHTLY_2);
        yield* installTree(layout.root, NIGHTLY_1);
        const versions = relative(process.cwd(), join(layout.root, "versions"));
        const error = yield* Effect.flip(
          guarded(
            `${versions}/${NIGHTLY_2}/../${NIGHTLY_1}/${PROGRAMS["maia-node"]}`,
            { running: NIGHTLY_2 },
          ),
        );
        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain(`installed as ${NIGHTLY_1}`);
      }),
  );

  it.effect(
    "follows a link that keeps the path out of the home, and stops a Node that is not selected",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const layout = yield* homeWith(NIGHTLY_2);
        yield* installTree(layout.root, NIGHTLY_1);
        const alias = join(dirname(layout.root), "alias");
        yield* fileSystem.symlink(
          join(layout.root, "versions", NIGHTLY_1),
          alias,
        );
        const error = yield* Effect.flip(
          guarded(join(alias, PROGRAMS["maia-node"]), { running: NIGHTLY_1 }),
        );
        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain(NIGHTLY_2);
      }),
  );

  it.effect("checks nothing for a Node outside a managed home", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const checkout = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "maia-checkout-",
      });
      const bundle = join(checkout, "dist", "maia-node.mjs");
      yield* fileSystem.makeDirectory(dirname(bundle), { recursive: true });
      yield* fileSystem.writeFileString(bundle, "");
      yield* guarded(bundle, { profile: "other", running: NIGHTLY_1 });
    }),
  );

  it.effect("stops a Node whose location cannot be resolved", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        guarded("/no/such/versions/" + NIGHTLY_1 + "/maia-node.mjs", {
          running: NIGHTLY_1,
        }),
      );
      expect(error).toMatchObject({ code: "release_failed" });
    }),
  );
});

const updateRecord = (
  layout: { readonly root: string },
  phase: UpdateRecord["phase"],
): UpdateRecord => ({
  actor: { name: "operator", uid: 1000 },
  database: "db",
  digest: "0".repeat(64),
  expiresAt: "2026-11-04T00:00:00.000Z",
  format: UPDATE_FORMAT,
  home: layout.root,
  id: "a".repeat(32),
  phase,
  profile: PROFILE,
  request: "r",
  selectionAfter: {
    current: NIGHTLY_2,
    interpreter: process.execPath,
    profile: PROFILE,
  },
  to: NIGHTLY_2,
});

layer(platformLayer)("the updates that selected this Node", (it) => {
  ["selected", "applying"].forEach((phase) => {
    it.effect(`names a ${phase} update whose version is the running one`, () =>
      Effect.gen(function* () {
        const layout = yield* homeWith(NIGHTLY_2);
        const modulePath = yield* installTree(layout.root, NIGHTLY_2);
        yield* writeUpdate(
          layout,
          updateRecord(layout, phase as UpdateRecord["phase"]),
        );
        const found = yield* updatesSelectingThisNode({
          list: listUpdates,
          modulePath,
          profile: PROFILE,
        });
        expect(found).toEqual([{ id: "a".repeat(32), to: NIGHTLY_2 }]);
      }),
    );
  });

  it.effect("ignores a planned update", () =>
    Effect.gen(function* () {
      const layout = yield* homeWith(NIGHTLY_2);
      const modulePath = yield* installTree(layout.root, NIGHTLY_2);
      yield* writeUpdate(layout, updateRecord(layout, "planned"));
      expect(
        yield* updatesSelectingThisNode({
          list: listUpdates,
          modulePath,
          profile: PROFILE,
        }),
      ).toEqual([]);
    }),
  );
});

layer(platformLayer)("the environment a Node gives its executors", (it) => {
  it.effect(
    "leads PATH with a managed home's bin, once, so a broken maia earlier on the caller's PATH loses",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const layout = yield* homeWith(CANARY_2);
        const modulePath = yield* installTree(layout.root, CANARY_2);
        const bin = join(yield* fileSystem.realPath(layout.root), "bin");
        const environment = {
          ["HOME"]: "/home/user",
          ["PATH"]: "/broken:/usr/bin",
        };
        expect(yield* executorEnvironmentOf(modulePath, environment)).toEqual({
          ["HOME"]: "/home/user",
          ["PATH"]: `${bin}:/broken:/usr/bin`,
        });
        expect(
          yield* executorEnvironmentOf(modulePath, {
            ["PATH"]: `/broken:${bin}:/usr/bin`,
          }),
        ).toEqual({ ["PATH"]: `${bin}:/broken:/usr/bin` });
        expect(yield* executorEnvironmentOf(modulePath, {})).toEqual({
          ["PATH"]: bin,
        });
      }),
  );

  it.effect("leaves a Node outside a managed home as it was started", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "maia-source-",
      });
      const modulePath = join(root, "maia-node.mjs");
      yield* fileSystem.writeFileString(modulePath, "");
      const environment = { ["PATH"]: "/broken:/usr/bin" };
      expect(yield* executorEnvironmentOf(modulePath, environment)).toBe(
        environment,
      );
      expect(yield* executorEnvironmentOf(undefined, environment)).toBe(
        environment,
      );
    }),
  );
});
