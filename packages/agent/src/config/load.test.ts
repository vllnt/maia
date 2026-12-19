import assert from "node:assert/strict";
import test from "node:test";

import {
  ConfigProvider,
  Effect,
  Exit,
  FileSystem,
  PlatformError,
} from "effect";

import { MaiaConfigError } from "./config.js";
import { profileFallbackWarning, readProfileConfig } from "./load.js";

const HOME = "/srv/maia";
const FILE = `${HOME}/config.toml`;
const OWN = `${HOME}/profiles/b/config.toml`;

type Disk = {
  readonly files?: Readonly<Record<string, string>>;
  readonly unreadable?: readonly string[];
};

/** Reads a profile's config through a scripted file system and environment. */
const read = (disk: Disk, profile = "default") =>
  Effect.runPromiseExit(
    readProfileConfig(profile).pipe(
      Effect.provide(
        FileSystem.layerNoop({
          readFileString: (path) => {
            const text = disk.files?.[path];
            return text === undefined
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag:
                      disk.unreadable?.includes(path) === true
                        ? "PermissionDenied"
                        : "NotFound",
                    method: "readFileString",
                    module: "FileSystem",
                    pathOrDescriptor: path,
                  }),
                )
              : Effect.succeed(text);
          },
        }),
      ),
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { ["MAIA_HOME"]: HOME } }),
        ),
      ),
    ),
  );

/** The config error of a failed read. */
const failure = (exit: Exit.Exit<unknown, MaiaConfigError>) => {
  assert.ok(Exit.isFailure(exit));
  const reason = exit.cause.reasons[0];
  assert.ok(reason !== undefined && "error" in reason);
  assert.ok(reason.error instanceof MaiaConfigError);
  return reason.error;
};

void test("the config comes from config.toml in the Maia home, and no file means the defaults", async () => {
  const found = await read({ files: { [FILE]: '[log]\nlevel = "warn"\n' } });
  assert.ok(Exit.isSuccess(found));
  assert.equal(found.value.config.log.level, "warn");
  assert.equal(found.value.file, FILE);
  const missing = await read({});
  assert.ok(Exit.isSuccess(missing));
  assert.equal(missing.value.config.log.level, "info");
  assert.equal(missing.value.config.telemetry.enabled, false);
  assert.equal(profileFallbackWarning(missing.value), undefined);
});

void test("an invalid file fails at start, naming the key and the line", async () => {
  const exit = await read({ files: { [FILE]: '[log]\nlevel = "loud"\n' } });
  assert.equal(
    failure(exit).message,
    `${FILE}:2: log.level: Expected "error" | "warn" | "info" | "debug"`,
  );
});

void test("a file that cannot be read fails as a config error, not as defaults", async () => {
  const exit = await read({ unreadable: [FILE] });
  assert.equal(failure(exit).message, `${FILE}: the file could not be read.`);
});

void test("a named profile reads its own config.toml, whole, and the default profile keeps the home's", async () => {
  const files = {
    [FILE]: '[log]\nlevel = "warn"\n[runtime]\nroot = "/srv/shared"\n',
    [OWN]: '[log]\nlevel = "debug"\n',
  };
  const named = await read({ files }, "b");
  assert.ok(Exit.isSuccess(named));
  assert.equal(named.value.config.log.level, "debug");
  assert.equal(named.value.config.runtime.root, undefined, "never merged");
  assert.deepEqual([named.value.file, named.value.missing], [OWN, undefined]);
  assert.equal(profileFallbackWarning(named.value), undefined);
  const fallback = await read({ files });
  assert.ok(Exit.isSuccess(fallback));
  assert.equal(fallback.value.config.log.level, "warn");
});

void test("a named profile without its own file reads the home's and names the file to create", async () => {
  const exit = await read(
    { files: { [FILE]: '[log]\nlevel = "warn"\n' } },
    "b",
  );
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.config.log.level, "warn");
  assert.deepEqual([exit.value.file, exit.value.missing], [FILE, OWN]);
  assert.equal(
    profileFallbackWarning(exit.value),
    `${OWN} does not exist, so this profile reads ${FILE} for this canary only; create ${OWN} now, as a later canary stops a profile that has none.`,
  );
});

void test("a named profile's broken or unreadable file fails alone, never falling back", async () => {
  const files = { [FILE]: '[log]\nlevel = "warn"\n', [OWN]: "not toml [" };
  assert.match(
    failure(await read({ files }, "b")).message,
    /^\/srv\/maia\/profiles\/b\/config\.toml/u,
  );
  const unreadable = await read(
    { files: { [FILE]: files[FILE] }, unreadable: [OWN] },
    "b",
  );
  assert.equal(
    failure(unreadable).message,
    `${OWN}: the file could not be read.`,
  );
  const other = await read({ files }, "default");
  assert.ok(Exit.isSuccess(other), "the default profile keeps working");
});

void test("a profile name that is no single path segment fails before any read", async () => {
  const exits = await Promise.all(
    ["../b", "b/c", ".hidden", ""].map((name) => read({}, name)),
  );
  exits.forEach((exit) => {
    assert.match(failure(exit).message, /is not a valid profile name\.$/u);
  });
});
