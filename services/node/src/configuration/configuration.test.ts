import { dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import {
  MAIA_CONFIG_SCHEMA_ID,
  type MaiaConfigDocument,
} from "@maiaos/protocol";
import { Effect, FileSystem, Layer } from "effect";
import { describe, expect } from "vitest";

import type { ResolvedConfiguration } from "./model.js";
import { NodeConfiguration } from "./resolver.js";

const testLayer = Layer.mergeAll(NodeFileSystem.layer, NodeConfiguration.layer);
const profile = "shared-profile";

const writeDocument = (
  path: string,
  contents: Omit<MaiaConfigDocument, "$schema">,
) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    yield* filesystem.makeDirectory(dirname(path), {
      mode: 0o700,
      recursive: true,
    });
    yield* filesystem.writeFileString(
      path,
      JSON.stringify({ $schema: MAIA_CONFIG_SCHEMA_ID, ...contents }),
      { mode: 0o600 },
    );
  });

const makeUserRoot = (root: string, name: string) =>
  Effect.gen(function* () {
    const path = join(root, name);
    yield* writeDocument(join(path, "includes", "base.jsonc"), {
      requests: { tools: [`${name}-tool`] },
    });
    yield* writeDocument(join(path, "config.jsonc"), {
      activeProfile: profile,
      include: ["includes/base.jsonc"],
      runtimes: { pi: { model: `${name}-base` } },
    });
    yield* writeDocument(join(path, "profiles", `${profile}.jsonc`), {
      runtimes: { pi: { model: `${name}-profile` } },
    });
    return { name, path };
  });

const makeFixture = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const root = yield* filesystem.makeTempDirectoryScoped({
    prefix: "maia-config-isolation-",
  });
  const canonicalRoot = yield* filesystem.realPath(root);
  const users = yield* Effect.all(
    [makeUserRoot(canonicalRoot, "alpha"), makeUserRoot(canonicalRoot, "beta")],
    { concurrency: 2 },
  );
  return { filesystem, root: canonicalRoot, users };
});

type UserRoot = Effect.Success<ReturnType<typeof makeUserRoot>>;

const expectIsolated = (resolved: ResolvedConfiguration, user: UserRoot) => {
  expect(resolved.activeProfile).toBe(profile);
  expect(resolved.value.runtimes?.pi?.model).toBe(`${user.name}-profile`);
  expect(resolved.value.requests?.tools).toEqual([`${user.name}-tool`]);
  expect(resolved.sources.map((source) => source.path)).toEqual([
    join(user.path, "includes", "base.jsonc"),
    join(user.path, "config.jsonc"),
    join(user.path, "profiles", `${profile}.jsonc`),
  ]);
  expect(
    resolved.provenance["/runtimes/pi/model"]?.map((source) => ({
      path: source.sourcePath,
      trust: source.trust,
    })),
  ).toEqual([
    { path: join(user.path, "config.jsonc"), trust: "user" },
    { path: join(user.path, "profiles", `${profile}.jsonc`), trust: "user" },
  ]);
};

const resolveUser = (user: UserRoot, operationOverrides?: MaiaConfigDocument) =>
  Effect.gen(function* () {
    const configuration = yield* NodeConfiguration;
    return yield* configuration.resolve({
      canonicalUserRoot: user.path,
      ...(operationOverrides === undefined ? {} : { operationOverrides }),
    });
  });

const checkConcurrentResolution = Effect.gen(function* () {
  const {
    users: [alpha, beta],
  } = yield* makeFixture;
  const [first, second] = yield* Effect.all(
    [resolveUser(alpha), resolveUser(beta)],
    { concurrency: 2 },
  );
  expectIsolated(first, alpha);
  expectIsolated(second, beta);
  expect(first.digest).not.toBe(second.digest);
  const [override, unchanged] = yield* Effect.all(
    [
      resolveUser(alpha, {
        $schema: MAIA_CONFIG_SCHEMA_ID,
        requests: { tools: [] },
        runtimes: { pi: { model: "operation-model" } },
      }),
      resolveUser(beta),
    ],
    { concurrency: 2 },
  );
  expect(override.value.runtimes?.pi?.model).toBe("operation-model");
  expect(override.value.requests?.tools).toEqual([]);
  expect(override.provenance["/runtimes/pi/model"]?.at(-1)?.trust).toBe(
    "operation",
  );
  expect(override.digest).not.toBe(first.digest);
  expect(unchanged).toEqual(second);
  expect(yield* resolveUser(alpha)).toEqual(first);
});

const checkCanonicalSelection = Effect.gen(function* () {
  const {
    users: [alpha, beta],
  } = yield* makeFixture;
  const configuration = yield* NodeConfiguration;
  const baseline = yield* resolveUser(alpha);
  const withAlias = yield* configuration.resolve({
    canonicalUserRoot: alpha.path,
    userAliases: [beta.path],
  });
  expect(withAlias).toEqual(baseline);
  const explicit = yield* configuration.resolve({
    canonicalUserRoot: alpha.path,
    explicitProfile: "other",
  });
  expect(explicit.activeProfile).toBe("other");
  expect(explicit.value.runtimes?.pi?.model).toBe("alpha-base");
  expect(explicit.sources.map((source) => source.path)).toEqual(
    baseline.sources.slice(0, 2).map((source) => source.path),
  );
  expect(yield* resolveUser(alpha)).toEqual(baseline);
});

const checkEscapingInclude = Effect.gen(function* () {
  const {
    users: [alpha, beta],
  } = yield* makeFixture;
  const baseline = yield* resolveUser(beta);
  yield* writeDocument(join(alpha.path, "config.jsonc"), {
    include: ["../beta/config.jsonc"],
  });
  const error = yield* resolveUser(alpha).pipe(Effect.flip);
  expect(error.code).toBe("configuration_invalid");
  expect(error.message).not.toContain(beta.path);
  expect(yield* resolveUser(beta)).toEqual(baseline);
});

const checkProjectSymlink = Effect.gen(function* () {
  const {
    filesystem,
    root,
    users: [alpha, beta],
  } = yield* makeFixture;
  const configuration = yield* NodeConfiguration;
  const baseline = yield* resolveUser(alpha);
  const projectRoot = join(root, "project");
  yield* writeDocument(join(projectRoot, ".maia", "config.jsonc"), {
    include: ["borrowed.jsonc"],
  });
  yield* filesystem.symlink(
    join(beta.path, "config.jsonc"),
    join(projectRoot, ".maia", "borrowed.jsonc"),
  );
  const error = yield* configuration
    .resolve({ canonicalUserRoot: alpha.path, projectRoot })
    .pipe(Effect.flip);
  expect(error.code).toBe("configuration_invalid");
  expect(error.message).not.toContain(beta.path);
  expect(yield* resolveUser(alpha)).toEqual(baseline);
});

describe("explicit Node configuration isolation", () => {
  effectIt.effect(
    "concurrent roots and operation overrides preserve independent values and provenance",
    () =>
      checkConcurrentResolution.pipe(Effect.scoped, Effect.provide(testLayer)),
  );
  effectIt.effect(
    "canonical selection and explicit profiles do not persist into later resolutions",
    () =>
      checkCanonicalSelection.pipe(Effect.scoped, Effect.provide(testLayer)),
  );
  effectIt.effect(
    "an escaping include fails without changing another selected root",
    () => checkEscapingInclude.pipe(Effect.scoped, Effect.provide(testLayer)),
  );
  effectIt.effect.runIf(process.platform !== "win32")(
    "a project include cannot follow a symbolic link into another user root",
    () => checkProjectSymlink.pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
