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
import { readMaiaConfig } from "./load.js";

const HOME = "/srv/maia";
const FILE = `${HOME}/config.toml`;

type Disk = {
  readonly files?: Readonly<Record<string, string>>;
  readonly unreadable?: boolean;
};

/** Reads the Maia home's config through a scripted file system and environment. */
const read = (disk: Disk) =>
  Effect.runPromiseExit(
    readMaiaConfig.pipe(
      Effect.provide(
        FileSystem.layerNoop({
          readFileString: (path) => {
            const text = disk.files?.[path];
            return text === undefined
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag:
                      disk.unreadable === true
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

void test("the config comes from config.toml in the Maia home, and no file means the defaults", async () => {
  const found = await read({ files: { [FILE]: '[log]\nlevel = "warn"\n' } });
  assert.ok(Exit.isSuccess(found));
  assert.equal(found.value.log.level, "warn");
  const missing = await read({});
  assert.ok(Exit.isSuccess(missing));
  assert.equal(missing.value.log.level, "info");
  assert.equal(missing.value.telemetry.enabled, false);
});

void test("an invalid file fails at start, naming the key and the line", async () => {
  const exit = await read({ files: { [FILE]: '[log]\nlevel = "loud"\n' } });
  assert.ok(Exit.isFailure(exit));
  const error = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
  assert.ok(error !== undefined && "error" in error);
  assert.ok(error.error instanceof MaiaConfigError);
  assert.equal(
    error.error.message,
    `${FILE}:2: log.level: Expected "error" | "warn" | "info" | "debug"`,
  );
});

void test("a file that cannot be read fails as a config error, not as defaults", async () => {
  const exit = await read({ unreadable: true });
  assert.ok(Exit.isFailure(exit));
  const error = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
  assert.ok(error !== undefined && "error" in error);
  assert.ok(error.error instanceof MaiaConfigError);
  assert.equal(error.error.message, `${FILE}: the file could not be read.`);
});
