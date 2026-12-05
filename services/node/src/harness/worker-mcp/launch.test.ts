import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem, type Scope } from "effect";
import { expect } from "vitest";

import { ownWorkerCli, prepareWorkerMcp, type WorkerCli } from "./launch.js";

const credential = {
  credentialFile: "/state/session-credentials/session_worker/credential",
  origin: "http://127.0.0.1:41999",
};

/** A Node's own runtime and CLI bundle beside a worker's worktree and temporary directory. */
const layout = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const root = yield* files.realPath(
    yield* files.makeTempDirectoryScoped({ prefix: "maia-mcp-launch-" }),
  );
  const install = join(root, "install");
  const worktree = join(root, "worktree");
  const temporaryDirectory = join(root, "tmp");
  yield* Effect.forEach([install, worktree, temporaryDirectory], (path) =>
    files.makeDirectory(path),
  );
  const entry = join(install, "maia.mjs");
  const cli: WorkerCli = { entries: [entry], node: join(install, "node") };
  yield* files.writeFileString(entry, "export {};\n", { mode: 0o600 });
  yield* files.writeFileString(cli.node, "#!/bin/sh\nexit 0\n", {
    mode: 0o700,
  });
  const launch = (own: undefined | WorkerCli = cli) =>
    prepareWorkerMcp({ cli: own, credential, temporaryDirectory, worktree });
  const refusal = (own?: WorkerCli) =>
    Effect.map(
      Effect.flip(
        prepareWorkerMcp({
          cli: own,
          credential,
          temporaryDirectory,
          worktree,
        }),
      ),
      (error) => {
        expect(error.code).toBe("configuration_invalid");
        return error.message;
      },
    );
  return {
    cli,
    entry,
    files,
    install,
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
  "runs the Node's own runtime and CLI bundle by absolute path, with no PATH, and names the Session's credential file, never the credential (G1)",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { cli, entry, launch, temporaryDirectory, worktree } =
          yield* layout;
        const resolved = yield* launch();
        expect(resolved).toEqual({
          args: [
            "-c",
            'cd / && exec "$@"',
            "maia-worker-mcp",
            cli.node,
            entry,
            "mcp",
            "--worker",
            "--credential-file",
            credential.credentialFile,
            "--origin",
            credential.origin,
          ],
          command: "/bin/sh",
        });
        expect(JSON.stringify(resolved)).not.toContain("PATH");
        yield* Effect.forEach(
          [
            undefined,
            { ...credential, credentialFile: "session-credentials/credential" },
            { ...credential, origin: "https://example.com" },
          ],
          (bad) =>
            Effect.gen(function* () {
              const error = yield* prepareWorkerMcp({
                cli,
                credential: bad,
                temporaryDirectory,
                worktree,
              }).pipe(Effect.flip);
              expect(error.code).toBe("configuration_invalid");
              expect(error.message).toContain("Session credential");
            }),
        );
      }),
    ),
);

it.effect(
  "runs the first CLI location that holds a file, and names the reason when none does",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { cli, entry, files, install, launch, refusal } = yield* layout;
        const staged = join(install, "staged", "maia.mjs");
        const both = { ...cli, entries: [staged, entry] };
        expect((yield* launch(both)).args[4]).toBe(entry);
        yield* files.makeDirectory(join(install, "staged"));
        yield* files.writeFileString(staged, "export {};\n", { mode: 0o600 });
        expect((yield* launch(both)).args[4]).toBe(staged);
        const none =
          "Worker MCP cannot find this Node's own Maia CLI (maia.mjs beside its bundle, or the @maiaos/cli package it depends on); reinstall Maia and restart the Node.";
        expect(yield* refusal()).toBe(none);
        yield* Effect.forEach([staged, entry], (path) => files.remove(path));
        expect(yield* refusal(both)).toBe(none);
        yield* files.writeFileString(entry, "export {};\n", { mode: 0o600 });
        const message = yield* refusal({ ...cli, node: join(install, "gone") });
        expect(message).toContain(join(install, "gone"));
        expect(message).toContain("reinstall Maia");
      }),
    ),
);

it.effect(
  "refuses a runtime or CLI bundle the coding Session or another user can write",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { cli, entry, files, refusal, temporaryDirectory, worktree } =
          yield* layout;
        const planted = join(worktree, "maia.mjs");
        yield* files.writeFileString(planted, "export {};\n");
        expect(yield* refusal({ ...cli, entries: [planted] })).toContain(
          planted,
        );
        const node = join(temporaryDirectory, "node");
        yield* files.writeFileString(node, "#!/bin/sh\n", { mode: 0o700 });
        expect(yield* refusal({ ...cli, node })).toContain(node);
        yield* files.chmod(entry, 0o666);
        expect(yield* refusal(cli)).toContain(entry);
      }),
    ),
);

it.effect(
  "runs a Node.js runtime another user could replace, as the Node itself does, but refuses a CLI bundle there or a runtime the Session can reach",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { cli, entry, files, launch, refusal, root, worktree } =
          yield* layout;
        // A shared tool cache, as on a CI runner: writable by all, not sticky.
        const cache = join(root, "toolcache");
        yield* files.makeDirectory(join(cache, "bin"), { recursive: true });
        yield* files.chmod(cache, 0o777);
        const node = join(cache, "bin", "node");
        yield* files.writeFileString(node, "#!/bin/sh\n", { mode: 0o755 });
        expect((yield* launch({ ...cli, node })).args.slice(3, 5)).toEqual([
          node,
          entry,
        ]);
        const shared = join(cache, "maia.mjs");
        yield* files.writeFileString(shared, "export {};\n", { mode: 0o600 });
        expect(yield* refusal({ ...cli, entries: [shared] })).toContain(shared);
        const linked = join(worktree, "node");
        yield* files.symlink(cli.node, linked);
        expect(yield* refusal({ ...cli, node: linked })).toContain(linked);
      }),
    ),
);

it.effect(
  "refuses a CLI bundle whose link hops someone else can replace, and runs a linked one's target",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { cli, entry, files, install, launch, refusal, root } =
          yield* layout;
        const shared = join(root, "shared");
        yield* files.makeDirectory(shared);
        yield* files.chmod(shared, 0o777);
        yield* files.symlink(entry, join(shared, "hop"));
        const viaShared = join(install, "via-shared.mjs");
        yield* files.symlink(join(shared, "hop"), viaShared);
        expect(yield* refusal({ ...cli, entries: [viaShared] })).toContain(
          viaShared,
        );
        const linked = join(install, "linked.mjs");
        yield* files.symlink(entry, linked);
        expect((yield* launch({ ...cli, entries: [linked] })).args[4]).toBe(
          entry,
        );
      }),
    ),
);

it.effect(
  "finds this Node's own CLI beside its bundle, then beside its package",
  () =>
    Effect.gen(function* () {
      const own = ownWorkerCli("/opt/runtime/bin/node");
      expect(own.node).toBe("/opt/runtime/bin/node");
      expect(own.entries).toHaveLength(2);
      expect(own.entries[0]).toMatch(/[/\\]worker-mcp[/\\]maia\.mjs$/u);
      const packaged = own.entries[1] ?? "";
      expect(packaged).toMatch(/[/\\]dist[/\\]bin[/\\]maia\.mjs$/u);
      const files = yield* FileSystem.FileSystem;
      expect(yield* files.exists(packaged)).toBe(true);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

/** A package with an ES module entry and a `dist/bin/maia.mjs` bundle. */
const writePackage = (
  files: FileSystem.FileSystem,
  directory: string,
  name: string,
) =>
  Effect.gen(function* () {
    yield* files.makeDirectory(join(directory, "dist", "bin"), {
      recursive: true,
    });
    yield* files.writeFileString(
      join(directory, "package.json"),
      JSON.stringify({
        exports: { ".": "./dist/index.js" },
        name,
        type: "module",
      }),
    );
    yield* files.writeFileString(
      join(directory, "dist", "index.js"),
      "export {};\n",
    );
    yield* files.writeFileString(
      join(directory, "dist", "bin", "maia.mjs"),
      "export {};\n",
    );
  });

it.effect(
  "launches the CLI the Node depends on when each global package has its own tree, as pnpm 11 installs them",
  () =>
    withFiles(
      Effect.gen(function* () {
        const { cli, launch, root } = yield* layout;
        const files = yield* FileSystem.FileSystem;
        const manifest: unknown = JSON.parse(
          yield* files.readFileString(
            fileURLToPath(new URL("../../../package.json", import.meta.url)),
          ),
        );
        const declared =
          typeof manifest === "object" &&
          manifest !== null &&
          "dependencies" in manifest &&
          typeof manifest.dependencies === "object" &&
          manifest.dependencies !== null
            ? Object.keys(manifest.dependencies)
            : [];
        const nodeTree = join(root, "store", "node", "node_modules");
        const nodePackage = join(nodeTree, "@maiaos", "node");
        const bundle = join(nodePackage, "dist", "bin", "maia-node.mjs");
        yield* files.makeDirectory(dirname(bundle), { recursive: true });
        yield* files.writeFileString(bundle, "export {};\n");
        yield* Effect.forEach(
          declared.filter((name) => name.startsWith("@maiaos/")),
          (name) => writePackage(files, join(nodeTree, name), name),
        );
        yield* writePackage(
          files,
          join(root, "global", "cli", "node_modules", "@maiaos", "cli"),
          "@maiaos/cli",
        );
        const own = ownWorkerCli(cli.node, pathToFileURL(bundle).href);
        const packaged = join(
          nodeTree,
          "@maiaos",
          "cli",
          "dist",
          "bin",
          "maia.mjs",
        );
        expect(own.entries).toEqual([
          join(nodePackage, "dist", "bin", "maia.mjs"),
          packaged,
        ]);
        expect((yield* launch(own)).args[4]).toBe(packaged);
      }),
    ),
);
