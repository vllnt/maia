import { existsSync } from "node:fs";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Logger, type Scope } from "effect";
import { expect } from "vitest";

import { prepareWorkerMcp } from "./launch.js";

const credential = {
  ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:41999",
  ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
};

/** A Node-installed `bin/maia` beside a worker's worktree and temporary directory. */
const layout = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const root = yield* files.realPath(
    yield* files.makeTempDirectoryScoped({ prefix: "maia-mcp-launch-" }),
  );
  const bin = join(root, "bin");
  const worktree = join(root, "worktree");
  const temporaryDirectory = join(root, "tmp");
  yield* Effect.forEach([bin, worktree, temporaryDirectory], (path) =>
    files.makeDirectory(path),
  );
  yield* files.writeFileString(join(bin, "maia"), "#!/bin/sh\nexit 0\n", {
    mode: 0o700,
  });
  const launch = (path: string) =>
    prepareWorkerMcp({
      credential,
      environment: { ["PATH"]: path },
      temporaryDirectory,
      worktree,
    });
  const refusal = (path: string) =>
    Effect.map(Effect.flip(launch(path)), (error) => {
      expect(error.code).toBe("configuration_invalid");
      return error.message;
    });
  const commandOf = (path: string) =>
    Effect.map(launch(path), (resolved) => resolved.args[4]);
  return {
    bin,
    commandOf,
    files,
    launch,
    refusal,
    root,
    temporaryDirectory,
    worktree,
  };
});

const withFiles = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, FileSystem.FileSystem | Scope.Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer));

it.effect(
  "resolves only a Node-installed CLI and keeps Session secrets out of its arguments",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, launch, refusal, root, worktree } = yield* layout;
        expect(yield* launch(bin)).toEqual({
          args: [
            "-c",
            'cd / && PATH="$1" && export PATH && shift && exec "$@"',
            "maia-worker-mcp",
            bin,
            join(bin, "maia"),
            "mcp",
            "--worker",
          ],
          command: "/bin/sh",
        });
        expect(JSON.stringify(yield* launch(bin))).not.toContain(
          credential.MAIA_SESSION_CREDENTIAL,
        );
        yield* Effect.forEach(
          [
            {},
            { ["MAIA_NODE_ORIGIN"]: credential.MAIA_NODE_ORIGIN },
            { ...credential, ["MAIA_NODE_ORIGIN"]: "https://example.com" },
          ] as readonly Readonly<Record<string, string>>[],
          (bad) =>
            Effect.gen(function* () {
              const error = yield* prepareWorkerMcp({
                credential: bad,
                environment: { ["PATH"]: bin },
                temporaryDirectory: join(root, "tmp"),
                worktree,
              }).pipe(Effect.flip);
              expect(error.code).toBe("configuration_invalid");
              expect(error.message).toContain("Session credential");
            }),
        );
        yield* files.writeFileString(
          join(worktree, "maia"),
          "#!/bin/sh\nexit 0\n",
        );
        expect(yield* refusal(worktree)).toContain(worktree);
      }),
    ),
);

it.effect(
  "skips missing PATH entries and dangling links nobody else can redirect, and pins the checked PATH",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, launch, root } = yield* layout;
        const other = join(root, "other");
        yield* files.makeDirectory(other);
        // The owner's dangling links: their targets sit in a private directory.
        yield* files.symlink(join(root, "gone", "node"), join(other, "node"));
        yield* files.symlink(join(root, "gone", "maia"), join(other, "maia"));
        const relativeLinks = join(root, "relative");
        yield* files.makeDirectory(relativeLinks);
        yield* files.symlink("../gone/node", join(relativeLinks, "node"));
        // A directory named maia cannot run either.
        const shadow = join(root, "shadow");
        yield* files.makeDirectory(join(shadow, "maia"), { recursive: true });
        const resolved = yield* launch(
          [
            join(root, "missing", "bin"),
            // Stock macOS login PATH entries that often do not exist.
            "/var/run/com.apple.security.cryptexd/codex.system/bootstrap/usr/bin",
            "/pkg/env/global/bin",
            other,
            relativeLinks,
            shadow,
            join(bin, "maia"),
            // The worktree's parent: the worker cannot write it.
            root,
            bin,
          ].join(":"),
        );
        expect(resolved.args.slice(3, 5)).toEqual([
          [other, relativeLinks, shadow, root, bin].join(":"),
          join(bin, "maia"),
        ]);
      }),
    ),
);

it.effect(
  "refuses a node the worker can plant now or through a dangling link",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, refusal, temporaryDirectory, worktree } =
          yield* layout;
        yield* files.writeFileString(join(worktree, "node"), "worker code");
        yield* files.symlink(join(worktree, "node"), join(bin, "node"));
        expect(yield* refusal(bin)).toContain(join(bin, "node"));
        // Dangling: the worker could create the target later.
        yield* files.remove(join(worktree, "node"));
        expect(yield* refusal(bin)).toContain(join(bin, "node"));
        yield* files.remove(join(bin, "node"));
        yield* files.symlink(
          join(temporaryDirectory, "future", "node"),
          join(bin, "node"),
        );
        expect(yield* refusal(bin)).toContain(join(bin, "node"));
        yield* files.remove(join(bin, "node"));
        yield* files.symlink("../worktree/node", join(bin, "node"));
        expect(yield* refusal(bin)).toContain(join(bin, "node"));
      }),
    ),
);

it.effect("refuses a node or maia another user can replace or plant", () =>
  withFiles(
    Effect.gen(function* () {
      const { bin, files, refusal, root } = yield* layout;
      const shared = join(root, "shared");
      yield* files.makeDirectory(shared);
      yield* files.chmod(shared, 0o777);
      yield* files.symlink(join(shared, "node"), join(bin, "node"));
      expect(yield* refusal(bin)).toContain(join(bin, "node"));
      yield* files.writeFileString(join(shared, "node"), "shared code");
      expect(yield* refusal(bin)).toContain(join(bin, "node"));
      yield* files.remove(join(bin, "node"));
      const linked = join(root, "linked-bin");
      yield* files.makeDirectory(linked);
      yield* files.writeFileString(join(shared, "maia"), "#!/bin/sh\n");
      yield* files.symlink(join(shared, "maia"), join(linked, "maia"));
      expect(yield* refusal(`${linked}:${bin}`)).toContain(
        join(shared, "maia"),
      );
    }),
  ),
);

it.effect(
  "refuses PATH entries the worker can write or create, naming the entry",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, refusal, root, temporaryDirectory, worktree } =
          yield* layout;
        const linked = join(root, "linked-worktree");
        yield* files.symlink(worktree, linked);
        yield* Effect.forEach(
          [
            [".", '"."'],
            [`${bin}:.`, '"."'],
            [`${bin}::${bin}`, '""'],
            [`${join(linked, "future", "bin")}:${bin}`, "future"],
            [worktree, worktree],
            [`${worktree}:${bin}`, worktree],
            [`${temporaryDirectory}:${bin}`, temporaryDirectory],
          ] as const,
          ([path, named]) =>
            Effect.gen(function* () {
              const message = yield* refusal(path);
              expect(message).toContain(named);
              expect(message).toContain("Node's PATH");
              expect(message).not.toContain("credential");
            }),
        );
      }),
    ),
);

it.effect(
  "refuses world-writable entries but keeps group-writable package directories",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, commandOf, files, refusal, root } = yield* layout;
        const shared = join(root, "shared");
        yield* files.makeDirectory(shared);
        yield* files.chmod(shared, 0o777);
        expect(yield* refusal(`${shared}:${bin}`)).toContain(shared);
        expect(yield* refusal(`${join(shared, "bin")}:${bin}`)).toContain(
          join(shared, "bin"),
        );
        // Package managers such as Homebrew install into group-writable directories.
        yield* files.chmod(shared, 0o775);
        expect(yield* commandOf(`${shared}:${bin}`)).toBe(join(bin, "maia"));
      }),
    ),
);

it.effect("names PATH and the fix when no maia is installed", () =>
  withFiles(
    Effect.gen(function* () {
      const { files, refusal, root } = yield* layout;
      yield* files.makeDirectory(join(root, "empty"));
      const message = yield* refusal(
        `${join(root, "missing")}:${join(root, "empty")}`,
      );
      expect(message).toContain("no maia on the Node's PATH");
      expect(message).toContain("install the Maia CLI");
      expect(message).not.toContain("credential");
    }),
  ),
);

it.effect(
  "refuses a world-writable maia or node file in an owner-only directory",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, commandOf, files, refusal } = yield* layout;
        yield* files.chmod(join(bin, "maia"), 0o777);
        expect(yield* refusal(bin)).toContain(join(bin, "maia"));
        yield* files.chmod(join(bin, "maia"), 0o775);
        expect(yield* commandOf(bin)).toBe(join(bin, "maia"));
        yield* files.writeFileString(join(bin, "node"), "#!/bin/sh\n");
        yield* files.chmod(join(bin, "node"), 0o666);
        expect(yield* refusal(bin)).toContain(join(bin, "node"));
        yield* files.chmod(join(bin, "node"), 0o664);
        expect(yield* commandOf(bin)).toBe(join(bin, "maia"));
      }),
    ),
);

it.effect(
  "refuses a maia or node whose link hops or ancestors someone else can replace",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, refusal, root, worktree } = yield* layout;
        const owned = join(root, "owned");
        const shared = join(root, "shared");
        yield* Effect.forEach([owned, join(shared, "pkg")], (path) =>
          files.makeDirectory(path, { recursive: true }),
        );
        yield* files.chmod(shared, 0o777);
        yield* files.writeFileString(join(owned, "node"), "#!/bin/sh\n");
        // A middle hop in a world-writable directory, then one the worker owns.
        yield* files.symlink(join(owned, "node"), join(shared, "hop"));
        yield* files.symlink(join(shared, "hop"), join(bin, "node"));
        expect(yield* refusal(bin)).toContain(join(bin, "node"));
        yield* files.remove(join(bin, "node"));
        yield* files.symlink(join(owned, "node"), join(worktree, "hop"));
        yield* files.symlink(join(worktree, "hop"), join(bin, "node"));
        expect(yield* refusal(bin)).toContain(join(bin, "node"));
        yield* files.remove(join(bin, "node"));
        // The file's own directory is private; its parent is world-writable.
        const linked = join(root, "linked-bin");
        yield* files.makeDirectory(linked);
        yield* files.writeFileString(
          join(shared, "pkg", "maia"),
          "#!/bin/sh\n",
        );
        yield* files.symlink(join(shared, "pkg", "maia"), join(linked, "maia"));
        expect(yield* refusal(`${linked}:${bin}`)).toContain(
          join(shared, "pkg", "maia"),
        );
      }),
    ),
);

/** Runs `effect`, collecting the messages it logs. */
const logged = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
) => {
  const messages: unknown[] = [];
  const logger = Logger.make(({ message }) => {
    messages.push(message);
  });
  return effect.pipe(
    Effect.map((value) => ({ messages, value })),
    Effect.provide(Logger.layer([logger])),
  );
};

it.effect(
  "skips PATH entries another user could redirect, logs them, and refuses ones the worker could",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, launch, refusal, root, worktree } = yield* layout;
        const shared = join(root, "shared");
        const packaged = join(shared, "pkg", "bin");
        yield* files.makeDirectory(packaged, { recursive: true });
        yield* files.writeFileString(join(packaged, "maia"), "#!/bin/sh\n", {
          mode: 0o700,
        });
        yield* files.symlink(bin, join(shared, "link"));
        yield* files.chmod(shared, 0o777);
        const { messages, value } = yield* logged(
          launch(`${packaged}:${join(shared, "link")}:${bin}`),
        );
        expect(value.args.slice(3, 5)).toEqual([bin, join(bin, "maia")]);
        expect(messages).toEqual([
          [
            "maia.node.worker_mcp_path_entries_skipped",
            new Map<string, unknown>([
              ["command", join(bin, "maia")],
              ["skipped", [packaged, join(shared, "link")]],
            ]),
          ],
        ]);
        // A redirectable entry is not an error to name: the hint leads.
        const message = yield* refusal(join(shared, "link"));
        expect(message).toContain("install the Maia CLI");
        expect(message).not.toContain(join(shared, "link"));
        // In a sticky directory such as /tmp, the owner's own entries hold.
        yield* files.chmod(shared, 0o1777);
        expect((yield* launch(`${packaged}:${bin}`)).args.slice(3, 5)).toEqual([
          `${packaged}:${bin}`,
          join(packaged, "maia"),
        ]);
        // A link's owner is unknown, so a link there still does not.
        expect((yield* launch(`${join(shared, "link")}:${bin}`)).args[3]).toBe(
          bin,
        );
        // The worker could repoint a middle hop: refused, not skipped.
        const via = join(root, "via");
        yield* files.symlink(bin, join(worktree, "hop"));
        yield* files.symlink(join(worktree, "hop"), via);
        const redirect = yield* refusal(`${via}:${bin}`);
        expect(redirect).toContain(via);
        expect(redirect).toContain("Node's PATH");
      }),
    ),
);

const CRYPTEX_BIN = "/System/Cryptexes/App/usr/bin";

it.effect.skipIf(process.platform !== "darwin" || !existsSync(CRYPTEX_BIN))(
  "skips the stock macOS system entry ahead of maia without a warning",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, launch } = yield* layout;
        const { messages, value } = yield* logged(
          launch(`${CRYPTEX_BIN}:${bin}`),
        );
        expect(value.args[3]).toBe(bin);
        expect(messages).toEqual([]);
      }),
    ),
);

it.effect.skipIf(process.platform !== "darwin")(
  "still warns about a redirectable entry that only starts with /System/ before a .. leaves it",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, launch, root } = yield* layout;
        const shared = join(root, "shared");
        yield* files.makeDirectory(shared);
        yield* files.symlink(bin, join(shared, "link"));
        yield* files.chmod(shared, 0o777);
        const entry = `/System/..${join(shared, "link")}`;
        const { messages, value } = yield* logged(launch(`${entry}:${bin}`));
        expect(value.args[3]).toBe(bin);
        expect(messages).toEqual([
          [
            "maia.node.worker_mcp_path_entries_skipped",
            new Map<string, unknown>([
              ["command", join(bin, "maia")],
              ["skipped", [entry]],
            ]),
          ],
        ]);
      }),
    ),
);

it.effect(
  "trusts the owner's entries in a root-owned sticky directory and refuses a node linked there",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, commandOf, files, refusal, root } = yield* layout;
        // The system's own /tmp: sticky, world-writable and owned by root.
        const owned = yield* files.makeTempDirectoryScoped({
          directory: "/tmp",
          prefix: "maia-mcp-sticky-",
        });
        yield* files.writeFileString(join(owned, "maia"), "#!/bin/sh\n", {
          mode: 0o700,
        });
        yield* files.writeFileString(join(owned, "node"), "#!/bin/sh\n", {
          mode: 0o700,
        });
        expect(yield* commandOf(owned)).toMatch(/\/maia$/u);
        const shared = join(root, "shared");
        yield* files.makeDirectory(shared);
        yield* files.chmod(shared, 0o1777);
        yield* files.symlink(join(owned, "node"), join(shared, "node"));
        yield* files.symlink(join(shared, "node"), join(bin, "node"));
        expect(yield* refusal(bin)).toContain(join(bin, "node"));
      }),
    ),
);

it.effect(
  "follows .. after an absolute or relative link from the link's target",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, launch, refusal, root, worktree } = yield* layout;
        yield* files.makeDirectory(join(worktree, "sub"));
        yield* files.symlink(join(worktree, "sub"), join(root, "absolute"));
        yield* files.symlink("worktree/sub", join(root, "relative"));
        // Lexically these are the root; exec lands in the worktree.
        yield* Effect.forEach(["absolute", "relative"], (name) =>
          Effect.gen(function* () {
            const entry = `${join(root, name)}/..`;
            expect(yield* refusal(`${entry}:${bin}`)).toContain(entry);
          }),
        );
        yield* files.makeDirectory(join(bin, "sub"));
        yield* files.symlink(join(bin, "sub"), join(root, "into-bin"));
        const resolved = yield* launch(`${join(root, "into-bin")}/..`);
        expect(resolved.args.slice(3, 5)).toEqual([bin, join(bin, "maia")]);
      }),
    ),
);

it.effect(
  "pins a linked PATH entry as its target and keeps a directory both name, as a merged-usr /bin does",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, launch, root } = yield* layout;
        const alias = join(root, "alias");
        yield* files.symlink(bin, alias);
        const resolved = yield* launch(`${alias}:${bin}`);
        expect(resolved.args.slice(3, 5)).toEqual([
          `${bin}:${bin}`,
          join(bin, "maia"),
        ]);
      }),
    ),
);

it.effect.skipIf(process.platform !== "darwin")(
  "refuses a worktree path spelled in another case on a case-insensitive volume",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, refusal, root, worktree } = yield* layout;
        yield* files.makeDirectory(join(worktree, "bin"));
        yield* files.writeFileString(
          join(worktree, "bin", "maia"),
          "#!/bin/sh\n",
          { mode: 0o700 },
        );
        const changed = join(root, "WORKTREE", "bin");
        expect(yield* files.exists(changed)).toBe(true);
        expect(yield* refusal(`${changed}:${bin}`)).toContain(changed);
      }),
    ),
);

it.effect.skipIf(process.getuid?.() === 0)(
  "skips unsearchable and looping PATH entries unless someone else could replace them",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { bin, files, launch, refusal, root, temporaryDirectory } =
          yield* layout;
        const locked = join(root, "locked");
        const loop = join(root, "loop-a");
        const loopy = join(root, "loopy");
        const unsearchable = join(root, "unsearchable");
        const workerLocked = join(temporaryDirectory, "locked");
        yield* Effect.forEach(
          [join(locked, "bin"), loopy, unsearchable, join(workerLocked, "bin")],
          (path) => files.makeDirectory(path, { recursive: true }),
        );
        yield* files.symlink(join(root, "loop-b"), loop);
        yield* files.symlink(loop, join(root, "loop-b"));
        yield* files.symlink(join(loopy, "maia"), join(loopy, "maia"));
        yield* Effect.forEach([locked, workerLocked], (path) =>
          files.chmod(path, 0o000),
        );
        // World-writable, yet even its owner cannot search it.
        yield* files.chmod(unsearchable, 0o676);
        yield* Effect.addFinalizer(() =>
          Effect.forEach([locked, workerLocked, unsearchable], (path) =>
            files.chmod(path, 0o700),
          ).pipe(Effect.ignore),
        );
        const resolved = yield* launch(
          [
            join(locked, "bin"),
            locked,
            loop,
            join(loop, "bin"),
            loopy,
            bin,
          ].join(":"),
        );
        expect(resolved.args.slice(3, 5)).toEqual([
          `${locked}:${loopy}:${bin}`,
          join(bin, "maia"),
        ]);
        // The install hint leads; the first entry Maia could not search follows.
        yield* Effect.forEach(
          [
            [join(locked, "bin"), join(locked, "bin")],
            [locked, join(locked, "maia")],
            [loop, loop],
            [loopy, join(loopy, "maia")],
          ] as const,
          ([path, named]) =>
            Effect.gen(function* () {
              const message = yield* refusal(path);
              expect(message).toMatch(/^Worker MCP found no maia/u);
              expect(message).toContain(`It cannot search ${named}.`);
            }),
        );
        expect(yield* refusal(`${join(workerLocked, "bin")}:${bin}`)).toContain(
          join(workerLocked, "bin"),
        );
        const replaceable = yield* refusal(
          `${join(unsearchable, "bin")}:${bin}`,
        );
        expect(replaceable).toContain(join(unsearchable, "bin"));
        expect(replaceable).toContain("could replace");
      }),
    ),
);
